/**
 * mockResults.ts — Deterministic, realistic-looking mock outputs for each
 * tool the agent can call.
 *
 * The real triage tools (Calendar, ticket system, task tracker, …) don't
 * exist in this project yet. To keep the UI and demos honest, this module
 * produces stable, content-aware fake responses so that:
 *   - Re-running the agent on the same email yields the same IDs/timestamps
 *     where appropriate (deterministic), making screenshots stable.
 *   - The result includes data echoed from the tool's arguments, so each
 *     mock feels personalized to the email it was generated for.
 *
 * All exported logic is pure: same inputs → same output. The ONE place we
 * use a non-deterministic value is the "executed_at" timestamps in the route
 * layer, not here.
 */

// =============================================================================
// Types
// =============================================================================

/**
 * Discriminated union of every mock result this module can produce.
 *
 * The route layer treats results as opaque JSON (it just stringifies + returns
 * them), but typing the union here gives us compile-time confidence that
 * every tool in {@link MOCK_TOOL_NAMES} has a builder.
 */
export type MockResult =
  | ScheduleMeetingResult
  | DraftResponseResult
  | EscalateToManagerResult
  | CreateTaskResult
  | FlagUrgentResult
  | ArchiveNoActionResult;

/**
 * Mock output for the schedule_meeting tool.
 *
 * @property meeting_id     Deterministic mock calendar event id.
 * @property calendar_link  Fake URL pointing at the mock calendar event.
 * @property confirmation   Human-readable confirmation sentence.
 * @property attendees      Echoed from the tool args (kept for UI rendering).
 * @property time           Echoed `proposed_time` value from the tool args.
 */
export interface ScheduleMeetingResult {
  meeting_id: string;
  calendar_link: string;
  confirmation: string;
  attendees: string[];
  time: string;
}

/**
 * Mock output for the draft_response tool.
 *
 * @property message_id  Deterministic mock outbox id.
 * @property preview     First ~140 chars of the drafted body.
 * @property status      Always "drafted" in the mock (we never actually send).
 * @property sent_at     Null while drafted; set when a future "send" tool runs.
 */
export interface DraftResponseResult {
  message_id: string;
  preview: string;
  status: "drafted";
  sent_at: string | null;
}

/**
 * Mock output for the escalate_to_manager tool.
 *
 * @property ticket_id     Deterministic mock ticket id.
 * @property priority      Echoed from args; falls back to "normal".
 * @property assigned_to   Suggested owner or a default manager mailbox.
 * @property escalated_at  ISO timestamp of when the escalation was "filed".
 */
export interface EscalateToManagerResult {
  ticket_id: string;
  priority: string;
  assigned_to: string;
  escalated_at: string;
}

/**
 * Mock output for the create_task tool.
 *
 * @property task_id    Deterministic mock task id.
 * @property title      Echoed `title` arg.
 * @property due_date   Echoed `due_date` arg, or a sensible default.
 * @property status     Always "open" for a freshly created mock task.
 * @property assignee   Echoed `assignee` arg, or "unassigned".
 */
export interface CreateTaskResult {
  task_id: string;
  title: string;
  due_date: string;
  status: "open";
  assignee: string;
}

/**
 * Mock output for the flag_urgent tool.
 *
 * @property flag_id            Deterministic mock flag id.
 * @property flagged_at         ISO timestamp the flag was applied.
 * @property deadline           Echoed deadline arg (or empty string if none).
 * @property notification_sent  Always true in mock — a real system would
 *                              report the outcome of an alert dispatch.
 */
export interface FlagUrgentResult {
  flag_id: string;
  flagged_at: string;
  deadline: string;
  notification_sent: boolean;
}

/**
 * Mock output for the archive_no_action tool.
 *
 * @property archived_at  ISO timestamp the archive happened.
 * @property category     Echoed category arg, used to choose the folder.
 * @property folder       Derived archive folder path, e.g. "Archive/Newsletters".
 */
export interface ArchiveNoActionResult {
  archived_at: string;
  category: string;
  folder: string;
}

// =============================================================================
// Public API
// =============================================================================

/**
 * Set of tool names this module knows how to mock.
 *
 * Exported so other modules (geminiAgent.ts) can validate that the model
 * only emitted tools we actually support.
 */
export const MOCK_TOOL_NAMES = [
  "schedule_meeting",
  "draft_response",
  "escalate_to_manager",
  "create_task",
  "flag_urgent",
  "archive_no_action",
] as const;

/**
 * Build a deterministic mock result for a single tool call.
 *
 * Dispatches on tool name; falls back to a generic archive_no_action shape
 * when an unknown tool slips through (defensive — the agent should only
 * ever produce names in {@link MOCK_TOOL_NAMES}).
 *
 * @param toolName Identifier of the tool the agent picked.
 * @param args     Plain object of tool arguments as emitted by the model.
 *                 Treated as `unknown` internally so the model can't crash us
 *                 with a type it wasn't supposed to produce.
 * @returns Fully formed mock result JSON for that tool.
 */
export function generateMockResult(
  toolName: string,
  args: Record<string, unknown>,
): MockResult {
  // Deterministic ID seed: same tool + same args → same IDs. We include the
  // tool name so two tools producing the same args (rare but possible for,
  // say, an email_id) still get distinct IDs.
  const seed = `${toolName}::${stableStringify(args)}`;
  const idSuffix = shortHash(seed);

  switch (toolName) {
    case "schedule_meeting":
      return buildScheduleMeeting(args, idSuffix);
    case "draft_response":
      return buildDraftResponse(args, idSuffix);
    case "escalate_to_manager":
      return buildEscalateToManager(args, idSuffix);
    case "create_task":
      return buildCreateTask(args, idSuffix);
    case "flag_urgent":
      return buildFlagUrgent(args, idSuffix);
    case "archive_no_action":
    default:
      // Defensive default. Hitting it means the agent emitted a tool name we
      // don't recognise — we still want to return *something* so the UI
      // doesn't blank out, but we tag the folder so it's obvious in QA.
      return buildArchiveNoAction(args, idSuffix);
  }
}

// =============================================================================
// Per-tool builders
// =============================================================================

/**
 * Build a mock schedule_meeting result.
 *
 * Echoes attendees + time so the UI can display the exact slot the agent
 * picked. The calendar_link is a fake URL — never resolve it.
 *
 * @param args      Raw tool args from the model.
 * @param idSuffix  Pre-computed deterministic hash suffix.
 * @returns Fully populated ScheduleMeetingResult.
 */
function buildScheduleMeeting(
  args: Record<string, unknown>,
  idSuffix: string,
): ScheduleMeetingResult {
  // Normalize attendees: the model usually sends string[], but a buggy run
  // might give a comma-joined string. asStringArray copes with both.
  const attendees = asStringArray(args.attendees);
  const proposedTime = asString(args.proposed_time, "to be confirmed");
  const meetingId = `mtg_${idSuffix}`;

  return {
    meeting_id: meetingId,
    calendar_link: `https://calendar.example.com/event/${meetingId}`,
    confirmation: `Meeting scheduled with ${attendees.length} attendee${attendees.length === 1 ? "" : "s"} at ${proposedTime}`,
    attendees,
    time: proposedTime,
  };
}

/**
 * Build a mock draft_response result.
 *
 * Truncates the drafted body into a UI-friendly preview. Marks the message
 * as "drafted" — actually sending would be a separate tool we haven't added.
 *
 * @param args      Raw tool args from the model.
 * @param idSuffix  Pre-computed deterministic hash suffix.
 * @returns Fully populated DraftResponseResult.
 */
function buildDraftResponse(
  args: Record<string, unknown>,
  idSuffix: string,
): DraftResponseResult {
  const body = asString(args.body, "");
  // 140 chars is roughly one tweet — long enough to convey intent, short
  // enough to render inline in a list view.
  const preview = body.length > 140 ? `${body.slice(0, 137)}...` : body;

  return {
    message_id: `msg_${idSuffix}`,
    preview,
    status: "drafted",
    sent_at: null,
  };
}

/**
 * Build a mock escalate_to_manager result.
 *
 * Uses the `suggested_owner` arg when present (the model often picks a
 * specific person), otherwise falls back to a generic manager inbox.
 *
 * @param args      Raw tool args from the model.
 * @param idSuffix  Pre-computed deterministic hash suffix.
 * @returns Fully populated EscalateToManagerResult.
 */
function buildEscalateToManager(
  args: Record<string, unknown>,
  idSuffix: string,
): EscalateToManagerResult {
  const priority = asString(args.priority, "normal");
  // Prefer the agent's suggested_owner when set so the UI can show "routed
  // to alice@" rather than a generic placeholder.
  const assignedTo = asString(args.suggested_owner, "manager@example.com");

  return {
    ticket_id: `esc_${idSuffix}`,
    priority,
    assigned_to: assignedTo,
    // Determinism note: we intentionally use a *content-derived* timestamp
    // here so re-runs produce identical mocks. A real escalation would use
    // wall-clock time, but for the demo, stability beats realism.
    escalated_at: deterministicIsoTimestamp(idSuffix),
  };
}

/**
 * Build a mock create_task result.
 *
 * Echoes title/due_date/assignee back so the UI doesn't have to re-read the
 * agent's arguments separately from the mock result.
 *
 * @param args      Raw tool args from the model.
 * @param idSuffix  Pre-computed deterministic hash suffix.
 * @returns Fully populated CreateTaskResult.
 */
function buildCreateTask(
  args: Record<string, unknown>,
  idSuffix: string,
): CreateTaskResult {
  return {
    task_id: `task_${idSuffix}`,
    title: asString(args.title, "Untitled task"),
    due_date: asString(args.due_date, "TBD"),
    status: "open",
    assignee: asString(args.assignee, "unassigned"),
  };
}

/**
 * Build a mock flag_urgent result.
 *
 * In a real system this would also push an alert; the `notification_sent`
 * field is the result of that side-effect. We hardcode true to keep the
 * mock optimistic.
 *
 * @param args      Raw tool args from the model.
 * @param idSuffix  Pre-computed deterministic hash suffix.
 * @returns Fully populated FlagUrgentResult.
 */
function buildFlagUrgent(
  args: Record<string, unknown>,
  idSuffix: string,
): FlagUrgentResult {
  return {
    flag_id: `flag_${idSuffix}`,
    flagged_at: deterministicIsoTimestamp(idSuffix),
    deadline: asString(args.deadline, ""),
    notification_sent: true,
  };
}

/**
 * Build a mock archive_no_action result.
 *
 * Derives a folder path from the category so the UI can group archived
 * emails by reason (newsletters, FYIs, no-action, …).
 *
 * @param args      Raw tool args from the model.
 * @param idSuffix  Pre-computed deterministic hash suffix.
 * @returns Fully populated ArchiveNoActionResult.
 */
function buildArchiveNoAction(
  args: Record<string, unknown>,
  idSuffix: string,
): ArchiveNoActionResult {
  const category = asString(args.category, "general");
  return {
    archived_at: deterministicIsoTimestamp(idSuffix),
    category,
    // Title-case the category and prefix with "Archive/" so folders look
    // like the ones a user would actually have in a real mail client.
    folder: `Archive/${titleCase(category)}`,
  };
}

// =============================================================================
// Internal helpers
// =============================================================================

/**
 * Cheap, dependency-free 32-bit hash (djb2 variant).
 *
 * Not cryptographic — the only requirement is determinism + good enough
 * spread that we don't collide on the ~150 emails in the sample corpus.
 *
 * @param input Arbitrary string to hash.
 * @returns 8-char lowercase base36 string suitable for use in IDs.
 */
function shortHash(input: string): string {
  let hash = 5381;
  for (let charIndex = 0; charIndex < input.length; charIndex++) {
    // (hash * 33) ^ char — the classic djb2 mixing step.
    hash = ((hash << 5) + hash) ^ input.charCodeAt(charIndex);
    hash |= 0; // Force 32-bit signed semantics so JS doesn't drift into float.
  }
  // Math.abs because the >>> trick can still produce surprising results
  // around the integer boundary on some platforms.
  return Math.abs(hash).toString(36).padStart(8, "0").slice(-8);
}

/**
 * Build a stable ISO timestamp from an ID suffix.
 *
 * Used in fields like archived_at / flagged_at where we want determinism for
 * screenshots. Maps the hash to an offset of 0–9999 seconds from a fixed
 * epoch (2026-01-01) so different emails land on different timestamps.
 *
 * @param idSuffix Hash suffix already computed by {@link shortHash}.
 * @returns ISO-8601 timestamp string.
 */
function deterministicIsoTimestamp(idSuffix: string): string {
  // Project epoch — chosen so timestamps render as familiar 2026 dates.
  const epochMs = Date.UTC(2026, 0, 1, 0, 0, 0);
  // Re-hash the suffix to get a numeric offset; modulo keeps it bounded so
  // every timestamp lands in roughly the same week, which looks plausible
  // for a triage-session demo.
  let offsetSeconds = 0;
  for (let charIndex = 0; charIndex < idSuffix.length; charIndex++) {
    offsetSeconds = (offsetSeconds * 31 + idSuffix.charCodeAt(charIndex)) % 604800;
  }
  return new Date(epochMs + offsetSeconds * 1000).toISOString();
}

/**
 * Stable JSON.stringify replacement that sorts object keys.
 *
 * JS objects don't guarantee key order, and two semantically identical args
 * objects could hash differently depending on insertion order. Sorting
 * fixes that so determinism survives Node version upgrades.
 *
 * @param value Anything JSON.stringify accepts.
 * @returns Sorted-keys JSON string.
 */
function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, val: unknown) => {
    if (val !== null && typeof val === "object" && !Array.isArray(val)) {
      // Sort keys for deterministic ordering. We rebuild rather than mutate
      // because the input may be shared with the caller.
      const sortedEntries = Object.entries(val as Record<string, unknown>).sort(
        ([leftKey], [rightKey]) => leftKey.localeCompare(rightKey),
      );
      return Object.fromEntries(sortedEntries);
    }
    return val;
  });
}

/**
 * Coerce an unknown value to a string, with a fallback when missing.
 *
 * Gemini's `args` is typed `object` (per the SDK) so every field comes in as
 * `unknown` to us. This helper centralises the "is it actually a string?" check.
 *
 * @param value    Value from the args object.
 * @param fallback String to use when value is null/undefined/empty/non-string.
 * @returns A guaranteed non-empty string.
 */
function asString(value: unknown, fallback: string): string {
  if (typeof value === "string" && value.length > 0) return value;
  // Numbers and booleans get a String() conversion — handy for due_date when
  // the model accidentally emits a number instead of an ISO string.
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return fallback;
}

/**
 * Coerce an unknown value to a string array.
 *
 * Handles three real-world inputs: already a string[], a single string, or
 * a comma-separated string. Anything else (null, number, …) yields [].
 *
 * @param value Value from the args object.
 * @returns Array of trimmed, non-empty strings (empty array on bad input).
 */
function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === "string");
  }
  if (typeof value === "string") {
    // Split on commas to handle "alice@x, bob@x" — the model occasionally
    // collapses an attendee array down to a single comma-joined string.
    return value.split(",").map((entry) => entry.trim()).filter(Boolean);
  }
  return [];
}

/**
 * Title-case a single word for use in folder names.
 *
 * Doesn't try to be smart about multi-word strings — the category arg is
 * always a single identifier like "newsletter" or "urgent".
 *
 * @param word Input string (usually a one-word category).
 * @returns The same word with its first character upper-cased.
 */
function titleCase(word: string): string {
  if (word.length === 0) return word;
  return word[0].toUpperCase() + word.slice(1);
}
