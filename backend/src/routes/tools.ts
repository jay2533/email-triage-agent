/**
 * routes/tools.ts — HTTP routes for executing the agent's tool calls.
 *
 * The agent decides *which* tools to call (see routes/agent.ts) and stores
 * those decisions in the tool_calls table. This module is what the frontend
 * hits when the user clicks "Run this tool" — it looks up the agent's
 * already-recorded decision and returns a realistic JSON result.
 *
 * Why we don't recompute the result on each execute call:
 *   - The agent persisted the rationale + arguments at decision time, so the
 *     stored mock_result is the canonical answer for that decision.
 *   - Re-running a mock on every call would risk drift between what the UI
 *     showed in the inbox view and what shows when "execute" is pressed.
 *   - When real tools land later, this is where the side-effect actually runs.
 *
 * Exposes:
 *   - POST /tools/:toolName/execute : execute the tool by (tool_name, email_id).
 */

import { Router } from "express";
import { db } from "../db/database";

const router = Router();

// =============================================================================
// Row shape (local — narrower than the full ToolCallRow from database.ts)
// =============================================================================

/**
 * Subset of tool_calls we need for the execute endpoint.
 *
 * @property id           Tool-call primary key, returned to the client for traceability.
 * @property tool_name    Tool identifier (matches the URL parameter).
 * @property arguments    JSON-encoded arguments the agent originally passed.
 * @property rationale    The agent's stored explanation for picking this tool.
 * @property mock_result  JSON-encoded simulated tool output.
 * @property created_at   When the agent recorded this call.
 */
interface ToolCallLookup {
  id: number;
  tool_name: string;
  arguments: string | null;
  rationale: string | null;
  mock_result: string | null;
  created_at: string;
}

// =============================================================================
// Route
// =============================================================================

/**
 * POST /tools/:toolName/execute — run a previously recorded tool call.
 *
 * Request body: { email_id: string }
 *
 * Looks up the most recent tool_calls row matching (tool_name, email_id) and
 * returns its mock_result. We pick the most recent so re-running the agent
 * shows the latest decision, not a stale one from an earlier run.
 *
 * @returns 200 { tool_name, email_id, executed_at, result, rationale } on success.
 *          400 when email_id is missing from the body.
 *          404 when no matching tool_call exists.
 *          500 on unexpected DB or JSON errors.
 */
router.post<{ toolName: string }>("/tools/:toolName/execute", (req, res) => {
  try {
    // Generic above narrows req.params.toolName to `string`; without it,
    // Express 5's default param typing widens to `string | string[]`.
    const toolName = req.params.toolName;
    // express.json() in index.ts gives us req.body as a parsed object; when
    // the client forgot to send JSON it'll be {} and email_id will be undefined.
    const emailId = typeof req.body?.email_id === "string" ? req.body.email_id : null;

    if (!emailId) {
      return res.status(400).json({
        error: "Missing email_id",
        details: "POST body must include an 'email_id' string.",
      });
    }

    // --- Look up the agent's recorded decision ---
    // ORDER BY id DESC + LIMIT 1 picks the most recent row when the agent has
    // been run multiple times for this (tool, email) pair. AUTOINCREMENT ids
    // are strictly increasing, so id ordering is equivalent to time ordering.
    const toolCall = db.prepare(`
      SELECT id, tool_name, arguments, rationale, mock_result, created_at
      FROM tool_calls
      WHERE tool_name = ? AND email_id = ?
      ORDER BY id DESC
      LIMIT 1
    `).get(toolName, emailId) as ToolCallLookup | undefined;

    if (!toolCall) {
      // 404 here means the agent never decided to call this tool on this
      // email. The frontend should treat this as "tool not applicable".
      return res.status(404).json({
        error: "No tool call recorded",
        details: `Agent has no "${toolName}" call for email "${emailId}". Run /api/agent/run first.`,
      });
    }

    // --- Decode the stored JSON payloads ---
    // We parse here (rather than in SQL) so the client gets structured JSON
    // back instead of strings-of-JSON. safeParseJson falls back to the raw
    // string so one bad row doesn't take down the whole endpoint.
    const result = safeParseJson(toolCall.mock_result);

    return res.json({
      tool_name: toolCall.tool_name,
      email_id: emailId,
      executed_at: new Date().toISOString(),
      result,
      rationale: toolCall.rationale,
    });
  } catch (err) {
    // Hits this branch on DB errors only — JSON decode failures are absorbed
    // by safeParseJson below, and missing email_id returns 400 above.
    const details = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ error: "Tool execution failed", details });
  }
});

// =============================================================================
// Internal helpers
// =============================================================================

/**
 * Parse a JSON string, returning the raw string when parsing fails.
 *
 * Mirrors the helper in routes/emails.ts. Kept local to avoid coupling the
 * two route modules — they can diverge if one ever needs custom decoding.
 *
 * @param value JSON-encoded string, or null when the column is empty.
 * @returns Parsed value, original string on parse failure, or null when empty.
 */
function safeParseJson(value: string | null): unknown {
  if (value === null || value === "") return null;
  try {
    return JSON.parse(value);
  } catch {
    // Most likely a buggy agent wrote a non-JSON string; surface it raw so
    // the UI shows the actual stored value rather than crashing.
    return value;
  }
}

export default router;
