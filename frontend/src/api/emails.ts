/**
 * api/emails.ts — Typed API module for every email / agent / tool endpoint.
 *
 * Wraps the shared {@link apiClient} with strongly-typed, single-purpose
 * functions. UI components should import these instead of touching apiClient
 * directly. Benefits:
 *   - One source of truth for request/response shapes.
 *   - Easier mocking in tests (stub one function, not many fetch calls).
 *   - Centralized place to add cross-cutting concerns later (caching,
 *     retry on 5xx, telemetry headers, …).
 *
 * The exported interfaces match the contract the React pages have grown to
 * expect; the API functions adapt the raw server payloads to that contract
 * (e.g. injecting `email_id` into tool calls and deriving aggregates on the
 * detail endpoint, since the server doesn't include them there).
 */

import apiClient from "./client";

// =============================================================================
// Types
// =============================================================================

/**
 * Summary row as surfaced by {@link getEmails}. Body is intentionally
 * omitted to keep list payloads small — use {@link getEmailById} for the
 * full email plus its tool history.
 *
 * @property id                Stable email id (from the source CSV).
 * @property from              Sender display string from the source headers.
 * @property to                Comma-separated recipients.
 * @property cc                Comma-separated CC list (may be empty).
 * @property subject           Subject line.
 * @property date              Date string exactly as it appeared in the source.
 * @property tool_names        Distinct tool names recorded for this email.
 * @property tool_calls_count  Total tool_calls rows for this email.
 */
export interface Email {
  id: string;
  from: string;
  to: string;
  cc: string;
  subject: string;
  date: string;
  tool_names: string[];
  tool_calls_count: number;
}

/**
 * One agent-recorded tool call.
 *
 * `arguments` and `mock_result` arrive from the server already JSON-parsed
 * — the backend route uses safeParseJson before serialization. Both are
 * typed as `Record<string, unknown>` rather than narrow interfaces because
 * the shape varies per tool, and we trust the agent to produce sensible
 * objects (defensive parsing happens server-side).
 *
 * @property id           Auto-incremented row id from tool_calls.
 * @property email_id     FK back to emails.id; injected client-side because
 *                         the detail endpoint doesn't repeat it per call.
 * @property tool_name    Tool identifier (e.g. "schedule_meeting").
 * @property arguments    Parsed args object the agent passed to the tool.
 * @property rationale    Free-text rationale (null when the agent omitted one).
 * @property mock_result  Parsed mock result object the agent recorded.
 */
export interface ToolCall {
  id: number;
  email_id: string;
  tool_name: string;
  arguments: Record<string, unknown>;
  rationale: string | null;
  mock_result: Record<string, unknown>;
}

/**
 * Full email + its tool history. Extends {@link Email} with `body` and the
 * ordered list of tool calls.
 *
 * `tool_names` and `tool_calls_count` are still populated (derived from
 * `tool_calls`) so callers can use a single shape across list and detail
 * views — convenient when feeding a row component the detail object.
 *
 * @property body        Full plain-text email body (may contain newlines).
 * @property tool_calls  Every tool call recorded for this email, in insertion order.
 */
export interface EmailDetail extends Email {
  body: string;
  tool_calls: ToolCall[];
}

// =============================================================================
// Server response shapes (internal — not exported)
// =============================================================================

/**
 * Raw server response for GET /api/emails. Mirrors what the route layer
 * emits today; if the server adds fields later we just ignore them here.
 */
interface ServerEmailsListResponse {
  emails: Email[];
}

/**
 * Raw server response for GET /api/emails/:id. The email subobject doesn't
 * include `tool_names` / `tool_calls_count` (those are list-only aggregates),
 * and each tool_call doesn't include `email_id`. We patch both in
 * {@link getEmailById} before returning {@link EmailDetail}.
 */
interface ServerEmailDetailResponse {
  email: {
    id: string;
    from: string;
    to: string;
    cc: string;
    subject: string;
    date: string;
    body: string;
    created_at: string;
  };
  tool_calls: Array<{
    id: number;
    tool_name: string;
    arguments: unknown;
    rationale: string | null;
    mock_result: unknown;
    created_at: string;
  }>;
}

// =============================================================================
// API functions
// =============================================================================

/**
 * Upload a CSV file of emails to the backend.
 *
 * The file is wrapped in a FormData. We explicitly set Content-Type to
 * `undefined` on the request config so axios falls back to its automatic
 * FormData handling and produces the correct `multipart/form-data; boundary=…`
 * header. Without this, an instance-level default Content-Type (if anyone
 * adds one back to apiClient) would suppress that auto-detection and ship
 * the file with the wrong header — and the server's CSV parser would fail
 * because multer can't find the multipart boundary.
 *
 * @param file CSV file with required columns: id, from, to, cc, subject, date, body.
 * @returns The ingestion summary `{ count, message }` returned by the server.
 * @throws  AxiosError on network failure or non-2xx response.
 */
export async function uploadCSV(
  file: File,
): Promise<{ count: number; message: string }> {
  const formData = new FormData();
  // The backend expects the field name "file" (see routes/emails.ts).
  formData.append("file", file);

  const response = await apiClient.post<{ count: number; message: string }>(
    "/uploads",
    formData,
    {
      // Explicit undefined → "axios, please don't carry a Content-Type
      // forward; figure one out from the body". For FormData this triggers
      // the multipart codepath that generates the boundary parameter.
      // The `as` cast is required because axios's header value type doesn't
      // formally include `undefined`, even though the runtime honours it.
      headers: { "Content-Type": undefined } as Record<string, string | undefined>,
    },
  );
  return response.data;
}

/**
 * Kick off the agent on every un-triaged email.
 *
 * Long-running: serializes calls to Gemini at ~1 per 7 seconds for rate-limit
 * safety. The promise resolves only after every queued email has at least
 * one tool_calls row written.
 *
 * @returns `{ processed, total }` where `processed` is the count of emails
 *           just triaged and `total` is the total count in the DB.
 * @throws  AxiosError on backend failure. Per-email failures don't propagate
 *           — the route layer records a fallback archive_no_action row instead.
 */
export async function runAgent(): Promise<{ processed: number; total: number }> {
  const response = await apiClient.post<{ processed: number; total: number }>(
    "/agent/run",
  );
  return response.data;
}

/**
 * Fetch the email list. Pass a `tool` name to restrict to emails with at
 * least one tool call of that type.
 *
 * Unlike the raw server response (which wraps the list in `{ emails: [...] }`),
 * this function returns just the array so callers don't have to unwrap.
 *
 * @param tool Optional tool name to filter by (e.g. "schedule_meeting").
 * @returns Array of {@link Email} summaries. Empty array when the DB is empty
 *           or no rows match the filter.
 * @throws  AxiosError on backend failure.
 */
export async function getEmails(tool?: string): Promise<Email[]> {
  // axios passes `params` directly into the query string; undefined params
  // are omitted automatically so the no-filter call hits the unfiltered route.
  const response = await apiClient.get<ServerEmailsListResponse>("/emails", {
    params: tool !== undefined ? { tool } : undefined,
  });
  return response.data.emails;
}

/**
 * Fetch a single email with its full body and tool history.
 *
 * Adapts the raw server shape to {@link EmailDetail}:
 *   - Injects `email_id` into each tool call (server omits it because it's
 *     implicit from the parent).
 *   - Coalesces `arguments` / `mock_result` from null → empty object so
 *     callers can treat them as guaranteed objects.
 *   - Derives `tool_names` and `tool_calls_count` from the calls so the
 *     returned shape matches the list-view {@link Email} interface plus
 *     the body + calls.
 *
 * @param id The email id to fetch (e.g. "enron_00042").
 * @returns Full {@link EmailDetail} for the email.
 * @throws  AxiosError, including 404 when no email matches the id.
 */
export async function getEmailById(id: string): Promise<EmailDetail> {
  const response = await apiClient.get<ServerEmailDetailResponse>(`/emails/${id}`);

  // --- Normalize tool_calls ---
  // Walk every server-side call once: cast arguments/mock_result, attach
  // email_id, and drop fields we don't expose to callers.
  const normalizedToolCalls: ToolCall[] = response.data.tool_calls.map((rawCall) => ({
    id: rawCall.id,
    email_id: id,
    tool_name: rawCall.tool_name,
    // Coalesce parsed-but-null payloads to {} so the type is honest.
    arguments: (rawCall.arguments ?? {}) as Record<string, unknown>,
    rationale: rawCall.rationale,
    mock_result: (rawCall.mock_result ?? {}) as Record<string, unknown>,
  }));

  // --- Derive list-view aggregates ---
  // Set+Array dedupe keeps tool_names ordered by first-occurrence, which
  // tends to read more naturally than sorted output in the UI.
  const distinctToolNames = Array.from(
    new Set(normalizedToolCalls.map((call) => call.tool_name)),
  );

  const serverEmail = response.data.email;
  return {
    id: serverEmail.id,
    from: serverEmail.from,
    to: serverEmail.to,
    cc: serverEmail.cc,
    subject: serverEmail.subject,
    date: serverEmail.date,
    body: serverEmail.body,
    tool_names: distinctToolNames,
    tool_calls_count: normalizedToolCalls.length,
    tool_calls: normalizedToolCalls,
  };
}

/**
 * Execute a previously-recorded tool decision.
 *
 * The server looks up the most recent `tool_calls` row matching
 * `(toolName, emailId)` and returns its mock result inside a small envelope.
 * We unwrap that envelope here and return just the `result` field, because
 * every current caller wants the result payload — exposing the envelope
 * would push wire-format details into the UI layer.
 *
 * Return type is `unknown` because the mock result shape varies per tool;
 * callers that know which tool they invoked can narrow with a type guard
 * or simply render it as JSON.
 *
 * @param toolName One of the six tool names the agent can record
 *                 (e.g. "schedule_meeting").
 * @param emailId  The email id this tool call was recorded against.
 * @returns The mock result the backend returned for this tool decision.
 * @throws  AxiosError on backend failure, including 404 when the agent
 *           never picked that tool for that email.
 */
export async function executeTool(
  toolName: string,
  emailId: string,
): Promise<unknown> {
  const response = await apiClient.post<{ result: unknown }>(
    `/tools/${toolName}/execute`,
    { email_id: emailId },
  );
  // The server's envelope has more fields (executed_at, rationale), but
  // none of our callers consume them today — `.result` is the bit they need.
  return response.data.result;
}
