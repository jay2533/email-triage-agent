/**
 * geminiAgent.ts — Gemini-powered triage agent.
 *
 * Responsibilities:
 *   - Declare the six triage tools as Gemini FunctionDeclarations.
 *   - Lazily construct a GenerativeModel bound to those tools, configured
 *     with FunctionCallingMode.ANY so the model is forced to pick at least
 *     one tool per email.
 *   - Build a focused prompt from the email's headers and (truncated) body,
 *     call the model, and translate its function calls into the route layer's
 *     AgentToolCall shape — with deterministic mock_results from
 *     ./mockResults so the demo UI has rich data to render.
 *
 * Error policy: a single HTTP 429 from the Gemini API is retried once,
 * honoring the server's `retryDelay` hint when present. Anything else
 * (auth, network, bad JSON, model timeout, or a second consecutive 429)
 * is caught and converted to a single archive_no_action fallback tool
 * call. This keeps the route handler simple — every email ALWAYS gets at
 * least one tool call back.
 */

import {
  FunctionCallingMode,
  GoogleGenerativeAI,
  SchemaType,
  type FunctionDeclaration,
  type GenerateContentResult,
  type GenerativeModel,
} from "@google/generative-ai";
import type { EmailRow } from "../db/database";
import { generateMockResult } from "./mockResults";

// =============================================================================
// Public types
// =============================================================================

/**
 * The shape a single agent decision takes when handed to the route layer.
 *
 * Mirrors the AgentToolCall interface in routes/agent.ts on purpose: this
 * module is the upstream source of truth and the route layer just persists
 * what it produces. Keeping the shape narrow (no DB columns, no timestamps)
 * means the route can decorate it freely.
 *
 * @property tool_name    Identifier the agent picked (one of MOCK_TOOL_NAMES).
 * @property arguments    Plain-object arguments the model passed to the tool.
 * @property rationale    Short human-readable explanation for the UI.
 * @property mock_result  Deterministic mock response built by ./mockResults.
 */
export interface AgentToolCall {
  tool_name: string;
  arguments: Record<string, unknown>;
  rationale: string;
  mock_result: Record<string, unknown>;
}

// =============================================================================
// Configuration constants
// =============================================================================

// Gemini model id. 1.5-flash is GA, supports function calling, and is fast
// enough to run through 150 emails in under a minute on the free tier.
const GEMINI_MODEL = "gemini-2.5-flash-lite";

// Hard cap on body length sent to the model. Bigger inputs cost more tokens
// without buying meaningfully better triage decisions for this domain.
const BODY_MAX_CHARS = 4000;

// Fallback wait time when a 429 error doesn't include a parsable retryDelay
// hint. 15s is a conservative middle ground that respects most quota windows
// without holding the request open indefinitely.
const DEFAULT_RETRY_DELAY_MS = 15000;

// =============================================================================
// Tool declarations
// =============================================================================
//
// Each declaration is presented to Gemini so it can pick the right tool for
// the email. Descriptions are deliberately verbose — the model's tool choice
// is heavily influenced by how each tool is described, so we spell out the
// *trigger condition* ("use when …") alongside the *purpose*.

/**
 * `schedule_meeting` — call when the email proposes, confirms, or needs to
 * arrange a meeting between people.
 */
const SCHEDULE_MEETING: FunctionDeclaration = {
  name: "schedule_meeting",
  description:
    "Schedule a meeting on the user's calendar. " +
    "Use when the email proposes, requests, or confirms a meeting with one " +
    "or more people, and a time and duration can be inferred or proposed.",
  parameters: {
    type: SchemaType.OBJECT,
    properties: {
      attendees: {
        type: SchemaType.ARRAY,
        description: "Email addresses (or names) of everyone who should attend.",
        items: { type: SchemaType.STRING },
      },
      proposed_time: {
        type: SchemaType.STRING,
        description:
          "ISO-8601 timestamp (or human-readable description) of the proposed start time.",
      },
      duration_minutes: {
        type: SchemaType.NUMBER,
        description: "Meeting length in minutes. Default to 30 if unclear.",
      },
      subject: {
        type: SchemaType.STRING,
        description: "Concise meeting title summarizing the purpose.",
      },
    },
    required: ["attendees", "proposed_time", "duration_minutes", "subject"],
  },
};

/**
 * `draft_response` — call when the email warrants a written reply that the
 * user will review before sending.
 */
const DRAFT_RESPONSE: FunctionDeclaration = {
  name: "draft_response",
  description:
    "Draft a reply to the sender for the user to review. " +
    "Use when the email contains a direct question, an explicit request " +
    "for input, or otherwise plainly expects a written response.",
  parameters: {
    type: SchemaType.OBJECT,
    properties: {
      to: {
        type: SchemaType.STRING,
        description: "Recipient email address — typically the original sender.",
      },
      subject: {
        type: SchemaType.STRING,
        description: "Subject line for the reply (commonly prefixed with 'Re:').",
      },
      body: {
        type: SchemaType.STRING,
        description: "Full draft body text addressing the sender's request.",
      },
      tone: {
        type: SchemaType.STRING,
        description:
          "Desired tone: 'professional', 'friendly', 'apologetic', or similar.",
      },
    },
    required: ["to", "subject", "body", "tone"],
  },
};

/**
 * `escalate_to_manager` — call when the issue exceeds the user's authority,
 * is high-impact, or names someone more senior as the right owner.
 */
const ESCALATE_TO_MANAGER: FunctionDeclaration = {
  name: "escalate_to_manager",
  description:
    "Escalate the email to a manager or senior owner. " +
    "Use when the issue is high-impact, time-sensitive beyond the user's " +
    "authority, or explicitly requires approval/decision from someone senior.",
  parameters: {
    type: SchemaType.OBJECT,
    properties: {
      reason: {
        type: SchemaType.STRING,
        description: "One-sentence reason this email needs escalation.",
      },
      priority: {
        type: SchemaType.STRING,
        description: "Priority label: 'low', 'normal', 'high', or 'critical'.",
      },
      original_email_id: {
        type: SchemaType.STRING,
        description: "ID of the source email being escalated.",
      },
      suggested_owner: {
        type: SchemaType.STRING,
        description: "Email address of the person best suited to handle this.",
      },
    },
    required: ["reason", "priority", "original_email_id", "suggested_owner"],
  },
};

/**
 * `create_task` — call when the email contains a follow-up the user (or
 * someone else) needs to do later, but no reply is required right now.
 */
const CREATE_TASK: FunctionDeclaration = {
  name: "create_task",
  description:
    "Create a task in the user's tracker for follow-up. " +
    "Use when the email implies a discrete to-do item that should be tracked " +
    "and completed later, but does not need an immediate reply.",
  parameters: {
    type: SchemaType.OBJECT,
    properties: {
      title: {
        type: SchemaType.STRING,
        description: "Short, action-oriented task title.",
      },
      due_date: {
        type: SchemaType.STRING,
        description: "ISO date (YYYY-MM-DD) when the task should be completed.",
      },
      assignee: {
        type: SchemaType.STRING,
        description: "Email or name of the person responsible.",
      },
      notes: {
        type: SchemaType.STRING,
        description: "Free-text context about the task.",
      },
    },
    required: ["title", "due_date", "assignee", "notes"],
  },
};

/**
 * `flag_urgent` — call when the email is time-sensitive and the user should
 * be alerted immediately, regardless of what other action is also taken.
 */
const FLAG_URGENT: FunctionDeclaration = {
  name: "flag_urgent",
  description:
    "Flag the email as urgent so the user sees it immediately. " +
    "Use when the email contains explicit urgency markers (e.g. 'urgent', " +
    "'ASAP', 'deadline today') or implies a hard time constraint.",
  parameters: {
    type: SchemaType.OBJECT,
    properties: {
      reason: {
        type: SchemaType.STRING,
        description: "Why this email is urgent.",
      },
      deadline: {
        type: SchemaType.STRING,
        description: "ISO-8601 timestamp of the hard deadline, if known.",
      },
    },
    required: ["reason", "deadline"],
  },
};

/**
 * `archive_no_action` — call when no action is needed and the email is safe
 * to file away (newsletters, FYIs, automated notifications).
 */
const ARCHIVE_NO_ACTION: FunctionDeclaration = {
  name: "archive_no_action",
  description:
    "Archive the email; no follow-up required. " +
    "Use when the email is informational only — newsletters, FYIs, " +
    "automated notifications, or anything that does not require a reply " +
    "or task. This is the correct default when no other tool fits.",
  parameters: {
    type: SchemaType.OBJECT,
    properties: {
      category: {
        type: SchemaType.STRING,
        description:
          "Category label for the archive folder: 'newsletter', 'fyi', 'notification', etc.",
      },
      reason: {
        type: SchemaType.STRING,
        description: "One-sentence justification for skipping further action.",
      },
    },
    required: ["category", "reason"],
  },
};

const ALL_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  SCHEDULE_MEETING,
  DRAFT_RESPONSE,
  ESCALATE_TO_MANAGER,
  CREATE_TASK,
  FLAG_URGENT,
  ARCHIVE_NO_ACTION,
];

// =============================================================================
// Model bootstrap
// =============================================================================

/**
 * Cached GenerativeModel instance.
 *
 * Building the model is cheap but reading the API key from env, constructing
 * the client, and binding the tool schema is wasteful to do on every email.
 * Cached the first time {@link getModel} is called.
 */
let cachedModel: GenerativeModel | null = null;

/**
 * Lazily build the Gemini model bound to our six tools.
 *
 * Reading the API key at call time (rather than module top-level) ensures
 * dotenv has had a chance to populate process.env before we touch it. If
 * the key is missing we throw — the caller (analyzeEmail) catches it and
 * falls back to archive_no_action.
 *
 * @returns Configured GenerativeModel ready for generateContent().
 * @throws  Error when GEMINI_API_KEY is unset.
 */
function getModel(): GenerativeModel {
  if (cachedModel) return cachedModel;

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "your_key_here") {
    // Surfacing a real error message in the logs is more useful than
    // silently degrading — the route layer's fallback still keeps the
    // request alive, but the operator needs to know why every email is
    // being archived.
    throw new Error(
      "GEMINI_API_KEY is missing or still set to the placeholder; " +
        "set a real key in backend/.env",
    );
  }

  const client = new GoogleGenerativeAI(apiKey);
  cachedModel = client.getGenerativeModel({
    model: GEMINI_MODEL,
    tools: [{ functionDeclarations: ALL_TOOL_DECLARATIONS }],
    toolConfig: {
      functionCallingConfig: {
        // ANY forces the model to call at least one tool per request, which
        // is exactly the contract this agent needs.
        mode: FunctionCallingMode.ANY,
      },
    },
  });

  return cachedModel;
}

// =============================================================================
// Public API
// =============================================================================

/**
 * Run the triage agent against a single email.
 *
 * Steps:
 *   1. Build a prompt from the email's headers and (truncated) body.
 *   2. Send to Gemini with tools attached and forced tool-calling.
 *      A 429 from the API triggers a one-shot retry honoring the server's
 *      `retryDelay` hint (or {@link DEFAULT_RETRY_DELAY_MS} when absent).
 *   3. For every function call in the response, translate to an
 *      {@link AgentToolCall} with a deterministic mock_result.
 *   4. On any other error (or an empty response, or a second 429), return
 *      the safe archive_no_action fallback.
 *
 * @param email Email record straight from SQLite.
 * @returns Non-empty array of agent decisions. The array always contains
 *           at least one item — fallback or otherwise — so callers can
 *           rely on `result.length > 0`.
 */
export async function analyzeEmail(email: EmailRow): Promise<AgentToolCall[]> {
  try {
    const model = getModel();
    const prompt = buildPrompt(email);

    // generateContent is a single-shot request (no chat history); fine for
    // per-email triage where each email is independent. The retry wrapper
    // transparently handles a single 429 before propagating to the outer
    // catch (which falls back to archive_no_action).
    const result = await callModelWithRateLimitRetry(model, prompt);
    const functionCalls = result.response.functionCalls() ?? [];

    // FunctionCallingMode.ANY *should* guarantee at least one call, but if
    // the model produces text-only output (rare, but possible if every tool
    // is rejected by safety filters) we degrade to the fallback.
    if (functionCalls.length === 0) {
      return [buildFallbackToolCall(email, "Model returned no tool calls.")];
    }

    return functionCalls.map((call) => translateFunctionCall(call, email));
  } catch (err) {
    // Log here rather than only at the route layer so failures attributable
    // to *this* email show up alongside the call stack.
    const details = err instanceof Error ? err.message : String(err);
    console.warn(`[geminiAgent] Falling back for email ${email.id}: ${details}`);
    return [buildFallbackToolCall(email, details)];
  }
}

// =============================================================================
// Internal helpers
// =============================================================================

/**
 * Translate one Gemini function call into our internal AgentToolCall shape.
 *
 * The SDK gives us `{ name: string, args: object }`; we cast args to a
 * Record so the rest of the pipeline can treat fields as `unknown` safely.
 *
 * @param call  A FunctionCall as returned by `response.functionCalls()`.
 * @param email The email being triaged — used to enrich the rationale.
 * @returns AgentToolCall ready for persistence by the route layer.
 */
function translateFunctionCall(
  call: { name: string; args: object },
  email: EmailRow,
): AgentToolCall {
  // The Gemini SDK types `args` as a bare `object` (no index signature), so
  // we widen it to a record before handing it off. This is safe because
  // every field is treated as `unknown` downstream.
  const args = call.args as Record<string, unknown>;

  return {
    tool_name: call.name,
    arguments: args,
    rationale: buildRationale(call.name, args, email),
    // MockResult is a discriminated union without an index signature, so TS
    // requires the explicit `as unknown` step before widening to Record.
    mock_result: generateMockResult(call.name, args) as unknown as Record<string, unknown>,
  };
}

/**
 * Call `model.generateContent` with one-shot retry on HTTP 429.
 *
 * Gemini's free-tier quota errors include a `retryDelay` hint in the error
 * response (e.g. `"retryDelay": "47s"`). When we see a 429, we parse that
 * hint, sleep, and try exactly one more time. Any other error (network,
 * auth, safety, …) propagates immediately so the outer caller's fallback
 * still fires. A second consecutive 429 also propagates — we don't want to
 * spin forever and starve the rest of the batch.
 *
 * @param model  Configured GenerativeModel from {@link getModel}.
 * @param prompt Full prompt string built by {@link buildPrompt}.
 * @returns The successful GenerateContentResult.
 * @throws  The original error when it's not a 429, or the retry's error
 *          when the second attempt also fails.
 */
async function callModelWithRateLimitRetry(
  model: GenerativeModel,
  prompt: string,
): Promise<GenerateContentResult> {
  try {
    return await model.generateContent(prompt);
  } catch (err) {
    // Only the 429 path is retryable; anything else (e.g. a malformed
    // prompt or an auth failure) would just fail the same way on retry.
    if (!isRateLimitError(err)) throw err;

    const retryDelayMs = parseRetryDelayMs(err) ?? DEFAULT_RETRY_DELAY_MS;
    // Round to whole seconds in the log so operators see a tidy value
    // ("retrying after 47s") rather than millisecond noise.
    console.warn(
      `[geminiAgent] Rate limited, retrying after ${Math.round(retryDelayMs / 1000)}s...`,
    );
    await sleep(retryDelayMs);

    // Single retry only — if this also throws, the caller's catch falls
    // back to archive_no_action for this email.
    return model.generateContent(prompt);
  }
}

/**
 * Heuristically detect whether an error is an HTTP 429 from the Gemini API.
 *
 * The SDK doesn't expose a typed `.status` field on its thrown errors, so we
 * inspect the message text. Both "429" and the word "Too Many Requests"
 * appear in the message; checking for either keeps us robust against the
 * SDK changing one but not the other.
 *
 * @param err Anything thrown by `model.generateContent`.
 * @returns true when the error is recognizably a 429, false otherwise.
 */
function isRateLimitError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const message = err.message;
  return message.includes("429") || message.includes("Too Many Requests");
}

/**
 * Parse the server-suggested retry delay (in milliseconds) from a 429 error.
 *
 * Google's quota errors embed a `RetryInfo` payload in the message that
 * looks like `"retryDelay": "47s"`. We extract that, multiply to ms, and
 * round up so we always wait at least the suggested time.
 *
 * @param err The caught 429 error.
 * @returns Suggested delay in ms, or null when the hint isn't present or
 *           the message isn't a string we can pattern-match on.
 */
function parseRetryDelayMs(err: unknown): number | null {
  if (!(err instanceof Error)) return null;
  // The hint format the API emits is `"retryDelay": "<n>s"` (sometimes a
  // decimal, e.g. "1.5s"). The capture group grabs the numeric portion.
  const retryDelayMatch = err.message.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  if (!retryDelayMatch) return null;
  const seconds = parseFloat(retryDelayMatch[1]);
  if (!Number.isFinite(seconds)) return null;
  // Ceil to ms so we never sleep less than the server asked for.
  return Math.ceil(seconds * 1000);
}

/**
 * Promise-based sleep.
 *
 * Local copy to keep this module standalone — the route layer has its own
 * sleep helper, but importing across the agent/route boundary just for a
 * one-liner would be churn.
 *
 * @param ms Milliseconds to sleep.
 * @returns Promise that resolves after the timeout.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Build the prompt sent to Gemini for one email.
 *
 * We give the model:
 *   - A role/goal sentence so it knows it's acting as a triage assistant.
 *   - The email headers (so it can reason about sender/recipient).
 *   - The (truncated) body for context.
 *
 * We deliberately do NOT list the tools in the prompt — Gemini already sees
 * them via the model's `tools` config, and repeating them in the text
 * inflates token usage without improving accuracy.
 *
 * @param email Email being triaged.
 * @returns A single string prompt.
 */
function buildPrompt(email: EmailRow): string {
  // Truncating before the prompt is built keeps prompt assembly cheap even
  // on the longest emails in the corpus.
  const body = truncate(email.body ?? "", BODY_MAX_CHARS);

  return [
    "You are an email triage assistant. Examine the email below and decide " +
      "which one or more tools to invoke. Pick the smallest set of tools " +
      "that handles the email correctly. Use archive_no_action when no " +
      "further action is needed.",
    "",
    "EMAIL:",
    `id: ${email.id}`,
    `from: ${email.from_addr}`,
    `to: ${email.to_addr}`,
    `subject: ${email.subject}`,
    `date: ${email.date}`,
    "",
    "BODY:",
    body,
  ].join("\n");
}

/**
 * Produce a short human-readable rationale for a single tool call.
 *
 * Gemini doesn't always return free-text alongside its function calls
 * (especially with mode=ANY), so we synthesize a rationale here. It's keyed
 * off the tool name and the model's own arguments, which makes the result
 * specific to the decision rather than a generic template.
 *
 * @param toolName Name of the tool the agent picked.
 * @param args     Tool arguments the agent passed.
 * @param email    Email being triaged — used for subject reference.
 * @returns One-sentence rationale.
 */
function buildRationale(
  toolName: string,
  args: Record<string, unknown>,
  email: EmailRow,
): string {
  // Pull a few common args defensively so the switch below stays readable.
  const reason = typeof args.reason === "string" ? args.reason : "";
  const category = typeof args.category === "string" ? args.category : "general";
  const tone = typeof args.tone === "string" ? args.tone : "professional";

  switch (toolName) {
    case "schedule_meeting":
      return `Email proposes or arranges a meeting around "${email.subject}".`;
    case "draft_response":
      return `Sender expects a written reply; drafting in ${tone} tone.`;
    case "escalate_to_manager":
      return reason
        ? `Escalating: ${reason}`
        : `Issue exceeds the user's authority and needs a senior decision.`;
    case "create_task":
      return `Email implies a follow-up to track for later completion.`;
    case "flag_urgent":
      return reason
        ? `Urgent: ${reason}`
        : `Email contains explicit urgency markers requiring immediate attention.`;
    case "archive_no_action":
      return `No follow-up required; archiving as ${category}.`;
    default:
      // Defensive branch: model emitted a tool we don't know about. The
      // mock layer also handles this, but we surface it in the rationale
      // so QA can spot it in the UI.
      return `Unrecognized tool "${toolName}"; archiving as a safe default.`;
  }
}

/**
 * Build the canonical fallback tool call.
 *
 * Used when Gemini errors out or returns nothing actionable. We pick
 * archive_no_action because it's strictly the safest default — the user
 * loses nothing by re-running the agent later, and the email still appears
 * in the UI with at least one (clearly-labeled) result.
 *
 * @param email     Email being triaged.
 * @param errorNote Free-text reason this fallback fired (logged + put in the
 *                   tool args so it's visible in the UI for QA).
 * @returns A populated AgentToolCall whose mock_result is also deterministic.
 */
function buildFallbackToolCall(email: EmailRow, errorNote: string): AgentToolCall {
  const args: Record<string, unknown> = {
    category: "unprocessed",
    reason: `Agent fallback: ${errorNote}`,
    original_email_id: email.id,
  };
  return {
    tool_name: "archive_no_action",
    arguments: args,
    rationale: `Agent could not be invoked (${errorNote}); archived as fallback.`,
    // See translateFunctionCall for why the cast goes via `unknown`.
    mock_result: generateMockResult("archive_no_action", args) as unknown as Record<string, unknown>,
  };
}

/**
 * Hard-truncate a string to a max number of characters.
 *
 * Appends an ellipsis when truncation happens so the model knows the body
 * was cut off rather than thinking the email just ends mid-sentence.
 *
 * @param input     The original string (may be empty).
 * @param maxChars  Maximum number of characters to keep.
 * @returns The original string, or a truncated copy with a trailing marker.
 */
function truncate(input: string, maxChars: number): string {
  if (input.length <= maxChars) return input;
  return `${input.slice(0, maxChars)}\n…[truncated]`;
}
