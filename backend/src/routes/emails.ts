/**
 * routes/emails.ts — HTTP routes for the email corpus.
 *
 * Exposes three endpoints, mounted under /api by index.ts:
 *   - POST /uploads        : multipart CSV upload that ingests rows into SQLite.
 *   - GET  /emails         : list emails (sans body), optional ?tool= filter.
 *   - GET  /emails/:id     : single email with full body + recorded tool_calls.
 *
 * The CSV format is the one produced by data/parse_enron.py: header row of
 * id,from,to,cc,subject,date,body — quoted fields, embedded newlines allowed.
 */

import { Router, type Request, type Response } from "express";
import multer from "multer";
import {
  db,
  insertEmail,
  getEmailById,
  getToolCallsByEmailId,
  type EmailRow,
} from "../db/database";

const router = Router();

// --- Multer configuration ---
// memoryStorage keeps the uploaded file in a Buffer rather than writing it to
// disk. That's the right trade-off here: CSVs are small (~150 rows in the
// sample) and skipping disk I/O simplifies cleanup and concurrency.
// A 25 MB limit is generous enough for the Enron sample with full bodies and
// small enough to reject obvious mistakes (e.g. an entire mbox dump).
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

// --- Required CSV columns ---
// Declared once so the validation error message and the row-mapping logic
// stay in sync. The column order in the CSV doesn't matter — we look each
// column up by name in the parsed object.
const REQUIRED_COLUMNS = ["id", "from", "to", "cc", "subject", "date", "body"] as const;

// =============================================================================
// CSV parser
// =============================================================================

/**
 * Parse a CSV string into an array of objects keyed by header name.
 *
 * Implements an RFC-4180-style state machine: handles quoted fields,
 * embedded commas, embedded newlines, and the "" escape for a literal quote
 * inside a quoted field. Written inline (rather than pulling in csv-parse)
 * because the project's only CSV source is data/parse_enron.py, which emits
 * well-formed output via Python's csv.DictWriter.
 *
 * @param text Raw CSV text, with or without a trailing newline.
 * @returns One object per data row, with header names as keys. Returns []
 *          when the CSV is empty or contains only a header row.
 */
function parseCsv(text: string): Record<string, string>[] {
  // --- Tokenize into rows of fields ---
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;
  let charIndex = 0;

  while (charIndex < text.length) {
    const ch = text[charIndex];

    if (inQuotes) {
      // Inside a quoted field: only `"` is special. A double-quote escapes
      // a literal quote ("" → "), a lone quote closes the field.
      if (ch === '"') {
        if (text[charIndex + 1] === '"') {
          currentField += '"';
          charIndex += 2;
        } else {
          inQuotes = false;
          charIndex += 1;
        }
      } else {
        currentField += ch;
        charIndex += 1;
      }
      continue;
    }

    // --- Unquoted state: commas, newlines, and field-opening quotes matter ---
    if (ch === '"') {
      // Opening quote of a quoted field. We deliberately don't append it.
      inQuotes = true;
      charIndex += 1;
    } else if (ch === ",") {
      currentRow.push(currentField);
      currentField = "";
      charIndex += 1;
    } else if (ch === "\r" && text[charIndex + 1] === "\n") {
      // Handle CRLF line endings as a single record separator.
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
      charIndex += 2;
    } else if (ch === "\n") {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
      charIndex += 1;
    } else {
      currentField += ch;
      charIndex += 1;
    }
  }

  // Flush the final field/row if the file didn't end with a newline.
  if (currentField !== "" || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  if (rows.length === 0) return [];

  // --- Map data rows to header-keyed objects ---
  const header = rows[0];
  return rows.slice(1)
    // Drop fully-blank trailing rows (a single empty field from a final \n).
    .filter((row) => !(row.length === 1 && row[0] === ""))
    .map((row) => {
      const record: Record<string, string> = {};
      header.forEach((columnName, columnIdx) => {
        record[columnName] = row[columnIdx] ?? "";
      });
      return record;
    });
}

// =============================================================================
// Routes
// =============================================================================

/**
 * POST /uploads — ingest a CSV of emails into SQLite.
 *
 * Expected form: multipart/form-data with a file field named "file".
 * Validates that every required column is present, then bulk-inserts the rows
 * inside a single transaction so a partial failure rolls back cleanly.
 *
 * @returns 200 { count, message } on success.
 *          400 when the file is missing, the CSV can't be parsed, or columns
 *               are missing. 500 on unexpected DB errors.
 */
router.post("/uploads", upload.single("file"), (req: Request, res: Response) => {
  try {
    // multer attaches the parsed file to req.file; absence means the client
    // forgot the form field or used the wrong name.
    if (!req.file) {
      return res.status(400).json({
        error: "Missing file",
        details: "Send the CSV as a multipart field named 'file'.",
      });
    }

    // --- Parse the CSV buffer into rows ---
    // Buffer is UTF-8 because that's what parse_enron.py writes. If a user
    // uploads a Latin-1 file the parser will still succeed but some bytes
    // may render incorrectly — acceptable for a demo corpus.
    const csvText = req.file.buffer.toString("utf-8");
    const parsedRows = parseCsv(csvText);

    if (parsedRows.length === 0) {
      return res.status(400).json({
        error: "Empty CSV",
        details: "The uploaded file had no data rows after the header.",
      });
    }

    // --- Validate that every required column is present in the header ---
    // We look at the first row's keys; parseCsv guarantees every row has the
    // same key set, so checking just one is enough.
    const presentColumns = new Set(Object.keys(parsedRows[0]));
    const missingColumns = REQUIRED_COLUMNS.filter((c) => !presentColumns.has(c));
    if (missingColumns.length > 0) {
      return res.status(400).json({
        error: "Missing required columns",
        details: `CSV is missing: ${missingColumns.join(", ")}`,
      });
    }

    // --- Bulk insert in a transaction ---
    // better-sqlite3's transaction() returns a function that runs all the
    // statements atomically — if any row throws, the entire upload rolls back.
    // This avoids a half-ingested corpus when one row has a bad id.
    const insertMany = db.transaction((rows: Record<string, string>[]) => {
      for (const row of rows) {
        insertEmail({
          id: row.id,
          from_addr: row.from,
          to_addr: row.to,
          cc: row.cc,
          subject: row.subject,
          date: row.date,
          body: row.body,
        });
      }
    });
    insertMany(parsedRows);

    return res.json({
      count: parsedRows.length,
      message: `Imported ${parsedRows.length} emails`,
    });
  } catch (err) {
    // Reaches here on malformed CSV (parser blows up), DB constraint
    // violations not handled by INSERT OR REPLACE, or unexpected I/O issues.
    const details = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ error: "Upload failed", details });
  }
});

/**
 * GET /emails — list emails, optionally filtered by tool name.
 *
 * Body is omitted from each row to keep the list payload small (~hundreds of
 * rows × multi-KB bodies adds up fast). Clients should hit /emails/:id to
 * fetch the full body for a single email.
 *
 * Query params:
 *   - tool: when set, only emails that have at least one tool_call with that
 *     tool_name are returned (uses a join on tool_calls).
 *
 * @returns 200 { emails: EmailListItem[] } on success.
 *          500 on unexpected DB errors.
 */
router.get("/emails", (req: Request, res: Response) => {
  try {
    const toolFilter = typeof req.query.tool === "string" ? req.query.tool : null;

    // --- Branch on whether a tool filter is present ---
    // Both queries attach two aggregate columns alongside the email row:
    //   - `tool_calls_count` so the frontend can tell which emails have
    //     already been triaged (drives the Upload-page progress bar).
    //   - `tool_names_csv` (GROUP_CONCAT) gives the distinct tool names
    //     recorded for that email; we split it server-side into a real
    //     string[] so the Inbox page can render per-row badges and compute
    //     per-tool counts without N extra fetches.
    type EmailWithAggregates = EmailRow & {
      tool_calls_count: number;
      tool_names_csv: string | null;
    };

    let rows: EmailWithAggregates[];
    if (toolFilter) {
      // EXISTS keeps the result one-row-per-email even when an email has
      // many matching tool_calls (the agent can be re-run, producing
      // duplicate (email_id, tool_name) pairs by design).
      rows = db.prepare(`
        SELECT
          e.*,
          (SELECT COUNT(*) FROM tool_calls WHERE email_id = e.id) AS tool_calls_count,
          (SELECT GROUP_CONCAT(DISTINCT tool_name) FROM tool_calls WHERE email_id = e.id) AS tool_names_csv
        FROM emails e
        WHERE EXISTS (
          SELECT 1 FROM tool_calls WHERE email_id = e.id AND tool_name = ?
        )
        ORDER BY e.created_at DESC, e.id ASC
      `).all(toolFilter) as EmailWithAggregates[];
    } else {
      rows = db.prepare(`
        SELECT
          e.*,
          (SELECT COUNT(*) FROM tool_calls WHERE email_id = e.id) AS tool_calls_count,
          (SELECT GROUP_CONCAT(DISTINCT tool_name) FROM tool_calls WHERE email_id = e.id) AS tool_names_csv
        FROM emails e
        ORDER BY e.created_at DESC, e.id ASC
      `).all() as EmailWithAggregates[];
    }

    // --- Strip body and rename DB column names back to natural keys ---
    // The frontend will think in terms of "from" and "to" (matching the CSV),
    // so we translate from_addr/to_addr at the API boundary. tool_calls_count
    // + tool_names are passed through so the Inbox page can filter and badge
    // without round-tripping per email.
    const emails = rows.map((row) => ({
      id: row.id,
      from: row.from_addr,
      to: row.to_addr,
      cc: row.cc,
      subject: row.subject,
      date: row.date,
      created_at: row.created_at,
      tool_calls_count: row.tool_calls_count,
      // GROUP_CONCAT returns NULL when no rows match — coalesce to [] so the
      // API contract is stable (always an array, never null/undefined).
      tool_names: row.tool_names_csv ? row.tool_names_csv.split(",") : [],
    }));

    return res.json({ emails });
  } catch (err) {
    // Most likely cause here is a malformed ?tool= value that the prepared
    // statement rejects, or the DB file being locked by another process.
    const details = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ error: "Failed to list emails", details });
  }
});

/**
 * GET /emails/:id — fetch a single email with its body and tool history.
 *
 * @returns 200 { email, tool_calls } on success.
 *          404 when no email matches the id.
 *          500 on unexpected DB errors.
 */
router.get<{ id: string }>("/emails/:id", (req, res) => {
  try {
    // Generic above narrows req.params.id to `string`; without it, Express 5's
    // default ParamsDictionary widens to `string | string[]` which tsc rejects.
    const emailId = req.params.id;
    const row = getEmailById(emailId);

    if (!row) {
      // Distinguishing 404 from 500 matters: 404 means "you asked for a
      // missing id", 500 means "the DB itself broke".
      return res.status(404).json({
        error: "Email not found",
        details: `No email with id "${emailId}"`,
      });
    }

    const toolCallRows = getToolCallsByEmailId(emailId);

    // --- Shape the response for the frontend ---
    // We parse the JSON-encoded arguments/mock_result fields here so the
    // frontend doesn't need to JSON.parse() a second time. If a stored value
    // isn't valid JSON we surface it as a raw string rather than crashing.
    const toolCalls = toolCallRows.map((tc) => ({
      id: tc.id,
      tool_name: tc.tool_name,
      arguments: safeParseJson(tc.arguments),
      rationale: tc.rationale,
      mock_result: safeParseJson(tc.mock_result),
      created_at: tc.created_at,
    }));

    return res.json({
      email: {
        id: row.id,
        from: row.from_addr,
        to: row.to_addr,
        cc: row.cc,
        subject: row.subject,
        date: row.date,
        body: row.body,
        created_at: row.created_at,
      },
      tool_calls: toolCalls,
    });
  } catch (err) {
    // Reaches here on DB errors only; the 404 path returns above.
    const details = err instanceof Error ? err.message : String(err);
    return res.status(500).json({ error: "Failed to load email", details });
  }
});

// =============================================================================
// Internal helpers
// =============================================================================

/**
 * Parse a JSON string, returning the raw string when parsing fails.
 *
 * Used to decode `arguments` and `mock_result` from the tool_calls table.
 * We prefer returning the raw string over throwing so a single bad row
 * doesn't break the entire email-detail response.
 *
 * @param value JSON-encoded string, or null when the column is empty.
 * @returns Parsed value, the original string if parsing fails, or null.
 */
function safeParseJson(value: string | null): unknown {
  if (value === null || value === "") return null;
  try {
    return JSON.parse(value);
  } catch {
    // Most likely cause: the agent wrote a non-JSON string (a bug we want
    // to see in the UI rather than mask) or the column was hand-edited.
    return value;
  }
}

export default router;
