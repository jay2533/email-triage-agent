/**
 * routes/agent.ts — HTTP routes that drive the triage agent.
 *
 * Exposes:
 *   - POST /agent/run : finds every email in the DB that has not yet been
 *                       processed (zero tool_calls rows), runs the
 *                       Gemini-backed agent against each one in small
 *                       batches, and persists the resulting tool calls.
 *
 * The actual model interaction lives in ../agent/geminiAgent.ts. This file
 * owns:
 *   - Selecting which emails need triage (idempotent SELECT).
 *   - Rate-limit-friendly batching (5 at a time, 1s pause between batches).
 *   - Per-email fault tolerance: if analyzeEmail throws, we still insert a
 *     fallback archive_no_action row so every email has at least one result.
 */

import { Router, type Request, type Response } from "express";
import {
  db,
  insertToolCall,
  type EmailRow,
} from "../db/database";
import { analyzeEmail, type AgentToolCall } from "../agent/geminiAgent";
import { generateMockResult } from "../agent/mockResults";

const router = Router();

// =============================================================================
// Configuration
// =============================================================================

// Batch size + delay tuned to stay safely under a 10 RPM ceiling. Serializing
// to one call per cycle with a 7-second cooldown lands at ~8 requests/minute
// sustained, leaving headroom for the 429 retry path in geminiAgent.ts to
// fire without immediately blowing past the quota.
const BATCH_SIZE = 1;
const BATCH_DELAY_MS = 7000;

// =============================================================================
// Route
// =============================================================================

/**
 * POST /agent/run — process every un-triaged email in the DB.
 *
 * Selects emails with zero existing tool_calls rows (so re-running the
 * endpoint is idempotent — already-processed emails are skipped), processes
 * them in batches of {@link BATCH_SIZE} with a {@link BATCH_DELAY_MS} pause
 * between batches, and persists every emitted tool call.
 *
 * Per-email errors are isolated: a throw inside {@link analyzeEmail} for one
 * email never stops the run, and the email is recorded with a fallback
 * archive_no_action result so downstream UI doesn't break.
 *
 * @returns 200 { processed, total } where `processed` is the number of
 *           emails we just ran the agent against and `total` is the count of
 *           emails currently in the DB. 500 on unrecoverable errors (DB down,
 *           etc.) — model failures alone never reach this branch.
 */
router.post("/agent/run", async (_req: Request, res: Response) => {
  try {
    // --- Find emails that haven't been processed yet ---
    // LEFT JOIN + GROUP BY HAVING reads naturally as "emails with zero
    // joined tool_calls rows", and is faster than a NOT IN subquery once
    // tool_calls grows beyond a few hundred rows.
    const unprocessedEmails = db.prepare(`
      SELECT e.*
      FROM emails e
      LEFT JOIN tool_calls tc ON tc.email_id = e.id
      GROUP BY e.id
      HAVING COUNT(tc.id) = 0
      ORDER BY e.created_at ASC, e.id ASC
    `).all() as EmailRow[];

    const totalEmails = (
      db.prepare(`SELECT COUNT(*) AS n FROM emails`).get() as { n: number }
    ).n;

    const processedCount = await processInBatches(unprocessedEmails);

    return res.json({
      processed: processedCount,
      total: totalEmails,
    });
  } catch (err) {
    // Reaches here only on DB-level failures or programmer bugs — every
    // Gemini failure mode is already absorbed by analyzeEmail's fallback
    // and the per-email try/catch inside processInBatches.
    const details = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ error: "Agent run failed", details });
  }
});

// =============================================================================
// Batch processing
// =============================================================================

/**
 * Run the agent over a list of emails in fixed-size batches.
 *
 * Within a batch, all emails are processed concurrently with Promise.all
 * (the Gemini SDK handles its own HTTP concurrency). Between batches we
 * sleep for a fixed interval to stay under per-minute rate limits.
 *
 * @param emails Emails to process; order is preserved for the progress log.
 * @returns Count of emails for which we wrote at least one tool_calls row
 *           (which is every input email — even fallbacks count).
 */
async function processInBatches(emails: EmailRow[]): Promise<number> {
  let processedCount = 0;

  for (let batchStart = 0; batchStart < emails.length; batchStart += BATCH_SIZE) {
    const batchEnd = Math.min(batchStart + BATCH_SIZE, emails.length);
    const batch = emails.slice(batchStart, batchEnd);

    // --- Run the batch concurrently ---
    // Each task is independent: it logs progress, invokes the agent,
    // persists results (or a fallback) and increments the counter. We
    // await Promise.all so the batch fully drains before we sleep.
    await Promise.all(
      batch.map(async (email, indexWithinBatch) => {
        const overallIndex = batchStart + indexWithinBatch + 1;
        console.log(
          `Processing email ${overallIndex} of ${emails.length}: ${email.subject}`,
        );
        await processOneEmail(email);
        processedCount += 1;
      }),
    );

    // --- Cooldown between batches ---
    // Only sleep if there are more emails to process; trailing sleeps just
    // delay the response with no benefit.
    if (batchEnd < emails.length) {
      await sleep(BATCH_DELAY_MS);
    }
  }

  return processedCount;
}

/**
 * Run the agent on a single email and persist whatever it produces.
 *
 * Defense-in-depth: {@link analyzeEmail} already catches its own errors and
 * returns a fallback, but if it ever throws (e.g. a synchronous bug in the
 * agent module itself), we catch it here and insert our own fallback row so
 * the email isn't left without any tool_calls.
 *
 * @param email Single email to triage.
 */
async function processOneEmail(email: EmailRow): Promise<void> {
  let toolCalls: AgentToolCall[];

  try {
    toolCalls = await analyzeEmail(email);
  } catch (err) {
    // Belt-and-braces fallback. analyzeEmail() catches all expected failure
    // modes internally; reaching this branch means something is wrong with
    // the agent module itself (import error, sync throw, etc.).
    const details = err instanceof Error ? err.message : String(err);
    console.error(`[/agent/run] analyzeEmail threw for ${email.id}: ${details}`);
    toolCalls = [buildRouteLevelFallback(email, details)];
  }

  // --- Persist atomically per email ---
  // Wrapping each email's inserts in a transaction means a constraint
  // failure on one tool call rolls back JUST that email, not the entire
  // batch. The demo benefits from incremental progress being visible even
  // when later emails fail.
  const persistOne = db.transaction((calls: AgentToolCall[]) => {
    for (const call of calls) {
      insertToolCall({
        email_id: email.id,
        tool_name: call.tool_name,
        // JSON.stringify on plain objects from analyzeEmail is safe;
        // anything circular would have thrown there and reached our
        // fallback branch above.
        arguments: JSON.stringify(call.arguments),
        rationale: call.rationale,
        mock_result: JSON.stringify(call.mock_result),
      });
    }
  });
  persistOne(toolCalls);
}

/**
 * Build a fallback AgentToolCall at the route layer.
 *
 * Mirrors the one inside geminiAgent.ts but is intentionally duplicated
 * here so this file works even if the agent module fails to load (e.g.
 * during a hot-reload race). The mock result is still deterministic via
 * the shared {@link generateMockResult} helper.
 *
 * @param email     Email being triaged.
 * @param errorNote Reason for the fallback; surfaced in the rationale.
 * @returns A single archive_no_action tool call.
 */
function buildRouteLevelFallback(
  email: EmailRow,
  errorNote: string,
): AgentToolCall {
  const args: Record<string, unknown> = {
    category: "unprocessed",
    reason: `Route-level fallback: ${errorNote}`,
    original_email_id: email.id,
  };
  return {
    tool_name: "archive_no_action",
    arguments: args,
    rationale: `Agent invocation failed (${errorNote}); archived as fallback.`,
    // MockResult is a discriminated union; widen via `unknown` so TS
    // doesn't complain about the missing index signature.
    mock_result: generateMockResult("archive_no_action", args) as unknown as Record<string, unknown>,
  };
}

/**
 * Promise-based sleep.
 *
 * Used between batches to space out Gemini requests. Kept inline because
 * pulling in a dependency for `setTimeout` would be overkill.
 *
 * @param ms Milliseconds to sleep.
 * @returns Promise that resolves after the timeout.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export default router;
