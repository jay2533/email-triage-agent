/**
 * database.ts — SQLite persistence layer for the email-triage-agent backend.
 *
 * Responsibilities:
 *   - Open (and lazily create) the on-disk SQLite database at ./email_triage.db.
 *   - Apply the schema for the two tables we own: `emails` and `tool_calls`.
 *   - Export a single shared `db` connection plus small, focused helper
 *     functions that the route handlers use. Centralizing all SQL here keeps
 *     query patterns consistent and makes it easy to swap engines later.
 *
 * Why better-sqlite3: synchronous API maps cleanly to Express request handlers
 * (no await-storms), prepared statements give us safety + speed, and the
 * database is a single file we can throw away between demo runs.
 */

import Database from "better-sqlite3";
import path from "path";

// --- Connection bootstrap ---
// We resolve the path relative to the process CWD (the backend/ directory when
// run via `npm run dev`) so that the DB lives next to package.json rather than
// hidden inside the dist folder. The root .gitignore already excludes *.db so
// this file won't be committed.
const DB_PATH = path.resolve(process.cwd(), "email_triage.db");

/**
 * Shared SQLite connection used by every helper below.
 *
 * better-sqlite3 opens the file synchronously and is safe to share across all
 * Express handlers in this process. Importing modules can use either the
 * helpers below or `db` directly for one-off queries.
 */
export const db = new Database(DB_PATH);

// --- Pragmas ---
// WAL mode lets readers and writers run concurrently without blocking each
// other, which matters once the frontend starts polling /emails while the
// agent run endpoint is inserting tool_calls.
db.pragma("journal_mode = WAL");
// Foreign key enforcement is OFF by default in SQLite — turn it on so a
// tool_calls row can never reference a missing email_id.
db.pragma("foreign_keys = ON");

// --- Schema ---
// CREATE TABLE IF NOT EXISTS makes this idempotent: starting the server on an
// existing DB is a no-op, starting on a fresh DB initializes both tables.
// Column choices:
//   - `from_addr` / `to_addr` instead of `from` / `to` because both are SQL
//     reserved words and quoting them everywhere is a footgun.
//   - `arguments` and `mock_result` store JSON-encoded strings; SQLite has no
//     native JSON column type, and TEXT is the canonical way to hold JSON.
//   - `created_at` defaults to CURRENT_TIMESTAMP so callers never have to
//     remember to set it.
db.exec(`
  CREATE TABLE IF NOT EXISTS emails (
    id          TEXT PRIMARY KEY,
    from_addr   TEXT NOT NULL,
    to_addr     TEXT,
    cc          TEXT,
    subject     TEXT,
    date        TEXT,
    body        TEXT,
    created_at  TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS tool_calls (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    email_id     TEXT NOT NULL,
    tool_name    TEXT NOT NULL,
    arguments    TEXT,
    rationale    TEXT,
    mock_result  TEXT,
    created_at   TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (email_id) REFERENCES emails(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_tool_calls_email_id   ON tool_calls(email_id);
  CREATE INDEX IF NOT EXISTS idx_tool_calls_tool_name  ON tool_calls(tool_name);
`);

// =============================================================================
// Row shapes
// =============================================================================

/**
 * Row shape returned by SELECTs against the `emails` table.
 *
 * @property id          Stable string ID from the source CSV (e.g. "enron_00042").
 * @property from_addr   Raw From header from the source email.
 * @property to_addr     Raw To header (may be empty for drafts).
 * @property cc          Raw Cc header (may be empty).
 * @property subject     Email subject line.
 * @property date        Date string exactly as it appeared in the source.
 * @property body        Plain-text body (truncated upstream to ~4KB).
 * @property created_at  When the row was inserted into our DB (UTC ISO string).
 */
export interface EmailRow {
  id: string;
  from_addr: string;
  to_addr: string;
  cc: string;
  subject: string;
  date: string;
  body: string;
  created_at: string;
}

/**
 * Row shape returned by SELECTs against the `tool_calls` table.
 *
 * `arguments` and `mock_result` are stored as TEXT but always hold JSON; the
 * helpers below leave them as strings so callers can decide whether to parse.
 *
 * @property id           Auto-incremented primary key.
 * @property email_id     FK back into emails.id.
 * @property tool_name    Identifier the agent used (e.g. "categorize_email").
 * @property arguments    JSON-encoded object of the tool's input arguments.
 * @property rationale    Free-text explanation of *why* the agent picked this tool.
 * @property mock_result  JSON-encoded object representing the tool's output.
 * @property created_at   When the tool call was recorded.
 */
export interface ToolCallRow {
  id: number;
  email_id: string;
  tool_name: string;
  arguments: string | null;
  rationale: string | null;
  mock_result: string | null;
  created_at: string;
}

/**
 * Input payload used by {@link insertEmail}. Mirrors the CSV columns produced
 * by data/parse_enron.py, with `from`/`to` mapped to the safe DB names.
 *
 * @property id        Source CSV id; must be unique across uploads.
 * @property from_addr Original `from` CSV column.
 * @property to_addr   Original `to` CSV column.
 * @property cc        Original `cc` CSV column.
 * @property subject   Original `subject` CSV column.
 * @property date      Original `date` CSV column.
 * @property body      Original `body` CSV column.
 */
export interface EmailInput {
  id: string;
  from_addr: string;
  to_addr: string;
  cc: string;
  subject: string;
  date: string;
  body: string;
}

/**
 * Input payload used by {@link insertToolCall}. The route handlers JSON-encode
 * `arguments` and `mock_result` before passing them in, so this layer can
 * stay schema-agnostic about what the agent decides to record.
 *
 * @property email_id    FK into emails.id; must already exist.
 * @property tool_name   Identifier of the tool the agent picked.
 * @property arguments   JSON string of the tool's arguments (may be null).
 * @property rationale   Free-text reasoning; useful for the demo UI.
 * @property mock_result JSON string of the simulated tool output.
 */
export interface ToolCallInput {
  email_id: string;
  tool_name: string;
  arguments: string | null;
  rationale: string | null;
  mock_result: string | null;
}

// =============================================================================
// Prepared statements
// =============================================================================
// Preparing statements once at module load is the better-sqlite3 idiom: it
// caches the compiled query plan and is meaningfully faster than re-preparing
// per request. The statements are intentionally narrow so the helper functions
// below stay one-liners.

const insertEmailStmt = db.prepare(`
  INSERT OR REPLACE INTO emails (id, from_addr, to_addr, cc, subject, date, body)
  VALUES (@id, @from_addr, @to_addr, @cc, @subject, @date, @body)
`);

const insertToolCallStmt = db.prepare(`
  INSERT INTO tool_calls (email_id, tool_name, arguments, rationale, mock_result)
  VALUES (@email_id, @tool_name, @arguments, @rationale, @mock_result)
`);

const getEmailByIdStmt = db.prepare(`
  SELECT * FROM emails WHERE id = ?
`);

const getAllEmailsStmt = db.prepare(`
  SELECT * FROM emails ORDER BY created_at DESC, id ASC
`);

const getToolCallsByEmailIdStmt = db.prepare(`
  SELECT * FROM tool_calls WHERE email_id = ? ORDER BY created_at ASC, id ASC
`);

// =============================================================================
// Helper functions
// =============================================================================

/**
 * Insert (or upsert) an email row.
 *
 * We use INSERT OR REPLACE so re-uploading the same CSV during development
 * doesn't crash on the PRIMARY KEY constraint — the most recent upload wins.
 *
 * @param email Fully validated email payload (every field is a string, never null).
 * @returns void — the row is committed synchronously by better-sqlite3.
 */
export function insertEmail(email: EmailInput): void {
  // Single statement; better-sqlite3 throws synchronously on constraint
  // violations, which the caller is expected to catch.
  insertEmailStmt.run(email);
}

/**
 * Insert a tool_call row.
 *
 * The row is keyed by an auto-incremented integer, so the same (email_id,
 * tool_name) pair can appear multiple times if the agent is re-run — by
 * design, so we keep a full history rather than overwriting prior runs.
 *
 * @param toolCall The tool-call record to insert; `arguments` and `mock_result`
 *                 must already be JSON-encoded strings.
 * @returns The newly inserted row's auto-incremented id.
 */
export function insertToolCall(toolCall: ToolCallInput): number {
  // better-sqlite3's run() result includes lastInsertRowid which is a
  // bigint | number; we cast to number because our IDs will never approach
  // 2^53 in this demo.
  const info = insertToolCallStmt.run(toolCall);
  return Number(info.lastInsertRowid);
}

/**
 * Look up a single email by its primary-key id.
 *
 * @param id The email id (e.g. "enron_00042") to fetch.
 * @returns The matching EmailRow, or undefined if no row exists.
 */
export function getEmailById(id: string): EmailRow | undefined {
  // `as` cast is safe because the SELECT * column order matches EmailRow.
  return getEmailByIdStmt.get(id) as EmailRow | undefined;
}

/**
 * Fetch every email currently in the DB, newest first.
 *
 * Routes that don't want the (potentially large) body field should strip it
 * after the fact — this helper deliberately returns the full row so it stays
 * a single source of truth.
 *
 * @returns Array of EmailRow objects (empty array when the table is empty).
 */
export function getAllEmails(): EmailRow[] {
  return getAllEmailsStmt.all() as EmailRow[];
}

/**
 * Fetch all tool calls recorded for a given email, in insertion order.
 *
 * Insertion order is useful for the UI: it lets us replay the agent's
 * decision sequence rather than showing tools in arbitrary order.
 *
 * @param emailId The email id whose tool calls to load.
 * @returns Array of ToolCallRow objects (empty array if the email has no calls).
 */
export function getToolCallsByEmailId(emailId: string): ToolCallRow[] {
  return getToolCallsByEmailIdStmt.all(emailId) as ToolCallRow[];
}
