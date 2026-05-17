# Email Triage Agent

An AI-assisted inbox where Google Gemini reads each email, decides what should happen next, and lets you review and approve the suggested action.

## Overview

Upload a CSV of emails (sampled from the public Enron corpus). Gemini reads each one and picks from a fixed catalog of six triage tools — schedule a meeting, draft a reply, escalate, create a task, flag as urgent, or archive — recording its decisions in SQLite. You then browse the triaged inbox, click into any email to see the model's rationale, and execute any tool call with a single button (mock side effects for now). The whole stack runs locally in two `npm run dev` processes.

## Architecture

| Layer    | Stack                                                                                        |
| -------- | -------------------------------------------------------------------------------------------- |
| Frontend | React 19 + Vite 8 + TypeScript + Tailwind CSS v4, with react-router-dom v7 and axios         |
| Backend  | Node.js + Express 5 + TypeScript                                                             |
| Database | SQLite via `better-sqlite3` (single-file, WAL mode, foreign keys on)                         |
| AI       | Google Gemini API — `gemini-2.5-flash-lite` with native function calling (`FunctionCallingMode.ANY`) |
| Dataset  | Enron Email Corpus — real-mail sample via `data/parse_enron.py`, or curated 10-email demo via `data/generate_sample_emails.py` |

## Project structure

```
email-triage-agent/
├── backend/
│   ├── src/
│   │   ├── index.ts                  # Express entry point — middleware, routes, listen
│   │   ├── db/
│   │   │   └── database.ts           # SQLite connection + schema + helper functions
│   │   ├── routes/
│   │   │   ├── emails.ts             # POST /uploads, GET /emails, GET /emails/:id
│   │   │   ├── agent.ts              # POST /agent/run (batched + rate-limit aware)
│   │   │   └── tools.ts              # POST /tools/:toolName/execute
│   │   ├── agent/
│   │   │   ├── geminiAgent.ts        # Tool declarations + analyzeEmail() + retry
│   │   │   └── mockResults.ts        # Deterministic, content-aware mock outputs
│   │   └── tools/                    # Reserved for future real tool integrations
│   ├── package.json
│   ├── tsconfig.json
│   ├── .env.example
│   └── email_triage.db               # Auto-created on first run (gitignored)
├── frontend/
│   ├── src/
│   │   ├── main.tsx                  # React 19 + StrictMode bootstrap
│   │   ├── App.tsx                   # BrowserRouter + page mounts
│   │   ├── pages/
│   │   │   ├── UploadPage.tsx        # Page 1 — upload + agent run + progress
│   │   │   └── InboxPage.tsx         # Page 2 — list + sidebar + detail slide-over
│   │   ├── api/
│   │   │   └── client.ts             # Shared axios instance pointing at /api
│   │   └── index.css                 # Tailwind v4 @import
│   ├── vite.config.ts
│   ├── package.json
│   └── index.html
├── data/
│   ├── parse_enron.py                # Downloads Enron corpus, writes sample CSV from real emails
│   ├── generate_sample_emails.py     # Writes curated 10-email demo CSV (no download required)
│   ├── sample_emails.csv             # Generated output (gitignored)
│   ├── enron.tar.gz                  # Downloaded archive (gitignored)
│   └── maildir/                      # Extracted Enron tree (gitignored)
└── README.md
```

## Setup

### Prerequisites

- Node.js 18+ (tested on 20 LTS and 22 LTS)
- Python 3.x (only used once, to generate the sample CSV)
- Git
- A Google Gemini API key — free at [aistudio.google.com](https://aistudio.google.com/app/apikey)

### 1. Clone

```bash
git clone <repo-url>
cd email-triage-agent
```

### 2. Backend

```bash
cd backend
npm install
cp .env.example .env
# Open .env and replace `your_key_here` with a real GEMINI_API_KEY.
```

### 3. Frontend

```bash
cd ../frontend
npm install
```

### 4. Generate the sample dataset

You have two options for producing `data/sample_emails.csv`. Both write to the same path, so pick one.

**Option A — curated 10-email demo (recommended for first run).** Hardcoded sample with varied action types designed to exercise every tool in the catalog (urgent escalations, meeting requests, draft responses, routine archives, and so on). No download required, runs in under a second.

```bash
# Windows
py data/generate_sample_emails.py

# macOS / Linux
python3 data/generate_sample_emails.py
```

**Option B — real emails from the Enron corpus.** Downloads the public Enron archive (~400 MB), extracts five employees' mailboxes, and parses real messages into the CSV. Useful when you want a larger or more representative sample than the curated demo provides.

```bash
# Windows
py data/parse_enron.py

# macOS / Linux
python3 data/parse_enron.py
```

`TARGET_COUNT` near the top of `parse_enron.py` controls how many emails land in the CSV — 10 keeps the end-to-end agent run under ~90 seconds; raise it if you have rate-limit headroom.

**Note on sample size.** The shipped sample contains 10 emails rather than the originally suggested 100–200. The Gemini free tier caps `gemini-2.5-flash-lite` at roughly 10–15 requests per minute, and the agent serializes calls with a seven-second cooldown for safety — so a 200-email run would take 20+ minutes and routinely hit 429s. The reduced sample was confirmed acceptable with the hiring team for this take-home; bump `TARGET_COUNT` once on a paid tier.

**Re-upload behavior.** Uploading a new CSV **appends** to the existing `backend/email_triage.db` rather than replacing it (`INSERT OR REPLACE` on the `id` column means same-id rows update in place, but different-id rows accumulate). To start fresh, stop the backend and delete the database file:

```bash
# From the project root
rm backend/email_triage.db backend/email_triage.db-shm backend/email_triage.db-wal
```

The database and its WAL sidecar files are recreated automatically on the next backend start.

### 5. Run locally

In one terminal:

```bash
cd backend
npm run dev
# Server running on port 3001
```

In another:

```bash
cd frontend
npm run dev
# Vite serves on http://localhost:5173
```

Open `http://localhost:5173` — you should land on the Upload page.

## Usage

1. Visit `/` (Upload). Drag-drop or browse to `data/sample_emails.csv`.
2. Hit **Process Emails**. The backend ingests the CSV (`POST /api/uploads`) and then kicks off the agent (`POST /api/agent/run`). The progress bar polls `GET /api/emails` every 3 seconds to show how many emails have been triaged so far.
3. When the run finishes, click **View Inbox** (or navigate to `/inbox`).
4. Use the left sidebar to search by sender/subject or single-select a tool filter. Click any email to open the detail panel.
5. In the detail panel, each suggested action shows the agent's rationale. Hit **Execute Tool** to call `POST /api/tools/:toolName/execute`; the mock JSON result renders below the button.

## API contract

All routes are mounted under `/api`. All error responses share the shape `{ error: string, details?: string }`.

### `POST /api/uploads`

Ingest a CSV of emails. Multipart form with a field named `file`. Required columns: `id, from, to, cc, subject, date, body`.

```http
POST /api/uploads
Content-Type: multipart/form-data; boundary=...

[file] = sample_emails.csv
```

Response (200):

```json
{ "count": 10, "message": "Imported 10 emails" }
```

### `GET /api/emails`

List all emails (body omitted to keep the payload small). Each row carries aggregate `tool_calls_count` and the distinct `tool_names` recorded for that email — used by the inbox to badge rows and compute filter counts without N round-trips.

Query params:

- `?tool=<tool_name>` — restrict to emails with at least one tool call of that name.

Response (200):

```json
{
  "emails": [
    {
      "id": "enron_00001",
      "from": "phillip.allen@enron.com",
      "to": "tim.belden@enron.com",
      "cc": "",
      "subject": "Re: California energy crisis",
      "date": "Wed, 14 Mar 2001 06:02:00 -0800 (PST)",
      "created_at": "2026-05-14T17:30:11Z",
      "tool_calls_count": 2,
      "tool_names": ["draft_response", "create_task"]
    }
  ]
}
```

### `GET /api/emails/:id`

Fetch a single email with body + every recorded tool call (in insertion order). `arguments` and `mock_result` are returned pre-parsed.

Response (200):

```json
{
  "email": {
    "id": "enron_00001",
    "from": "phillip.allen@enron.com",
    "to": "tim.belden@enron.com",
    "cc": "",
    "subject": "Re: California energy crisis",
    "date": "Wed, 14 Mar 2001 06:02:00 -0800 (PST)",
    "body": "Hi Tim,\n\nCan we meet Thursday at 2pm to discuss...",
    "created_at": "2026-05-14T17:30:11Z"
  },
  "tool_calls": [
    {
      "id": 42,
      "tool_name": "schedule_meeting",
      "arguments": {
        "attendees": ["tim.belden@enron.com"],
        "proposed_time": "Thursday 2pm",
        "duration_minutes": 30,
        "subject": "California energy crisis sync"
      },
      "rationale": "Email proposes or arranges a meeting around \"Re: California energy crisis\".",
      "mock_result": {
        "meeting_id": "mtg_a1b2c3d4",
        "calendar_link": "https://calendar.example.com/event/mtg_a1b2c3d4",
        "confirmation": "Meeting scheduled with 1 attendee at Thursday 2pm",
        "attendees": ["tim.belden@enron.com"],
        "time": "Thursday 2pm"
      },
      "created_at": "2026-05-14T17:34:08Z"
    }
  ]
}
```

### `POST /api/agent/run`

Find every email with zero recorded tool calls (idempotent — re-runs skip already-triaged emails), feed each to Gemini, and persist the resulting tool calls. Long-running: with the default throttle of one call every seven seconds, 10 emails takes ~70 seconds.

Response (200):

```json
{ "processed": 10, "total": 10 }
```

### `POST /api/tools/:toolName/execute`

"Execute" a previously-recorded tool decision. The backend looks up the most recent `tool_calls` row for `(toolName, email_id)` and returns its mock result.

Request body:

```json
{ "email_id": "enron_00001" }
```

Response (200):

```json
{
  "tool_name": "schedule_meeting",
  "email_id": "enron_00001",
  "executed_at": "2026-05-14T17:42:11.108Z",
  "result": { "meeting_id": "mtg_a1b2c3d4", "...": "..." },
  "rationale": "Email proposes or arranges a meeting around \"...\"."
}
```

Returns 404 when the agent never picked that tool for that email.

## AI agent

### Model configuration

| Setting               | Value                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------- |
| Provider              | Google Gemini                                                                               |
| Model                 | `gemini-2.5-flash-lite`                                                                     |
| Function calling mode | `FunctionCallingMode.ANY` — forces Gemini to invoke at least one tool per email             |
| Tool surface          | Six `FunctionDeclaration`s (see [Tool catalog](#tool-catalog) below)                        |
| Body truncation       | 4000 characters (constant `BODY_MAX_CHARS` in [geminiAgent.ts](backend/src/agent/geminiAgent.ts)) — anything beyond is replaced with a `…[truncated]` marker so the model knows the body was cut |
| Retry policy          | One-shot retry on HTTP 429, honoring the server's `retryDelay` hint; second 429 falls back to `archive_no_action` |
| Per-call throttle     | 7 seconds between calls (in [routes/agent.ts](backend/src/routes/agent.ts)) to stay under the free tier's 10–15 RPM cap |

### Prompt template

The full prompt sent to Gemini is built in `buildPrompt()` in `backend/src/agent/geminiAgent.ts`. We deliberately don't restate the tool list in the prompt — the model already sees it via the `tools` config — but we do give it a role sentence, the email headers, and the truncated body:

```text
You are an email triage assistant. Examine the email below and decide which one or more tools to invoke. Pick the smallest set of tools that handles the email correctly. Use archive_no_action when no further action is needed.

EMAIL:
id: {email.id}
from: {email.from_addr}
to: {email.to_addr}
subject: {email.subject}
date: {email.date}

BODY:
{body up to 4000 chars, then …[truncated]}
```

### Tool catalog

The agent picks from six tools, declared as Gemini `FunctionDeclaration`s in `backend/src/agent/geminiAgent.ts`. Each one has a verbose "use when…" description because Gemini's tool choice is heavily influenced by how each tool is described.

| Tool                  | Purpose                            | Required arguments                                              |
| --------------------- | ---------------------------------- | --------------------------------------------------------------- |
| `schedule_meeting`    | Book a meeting                     | `attendees`, `proposed_time`, `duration_minutes`, `subject`     |
| `draft_response`      | Draft a reply for review           | `to`, `subject`, `body`, `tone`                                 |
| `escalate_to_manager` | Route to a senior owner            | `reason`, `priority`, `original_email_id`, `suggested_owner`    |
| `create_task`         | Track a follow-up to-do            | `title`, `due_date`, `assignee`, `notes`                        |
| `flag_urgent`         | Mark as time-sensitive             | `reason`, `deadline`                                            |
| `archive_no_action`   | File away; no follow-up needed     | `category`, `reason`                                            |

### How tool calling works

`analyzeEmail(email)` configures the model with `tools: [...]` and `toolConfig.functionCallingConfig.mode = FunctionCallingMode.ANY`. `ANY` forces Gemini to invoke at least one tool per email — exactly the contract a triage agent needs. The prompt itself is just the email headers and the (truncated to 4000 characters) body; we deliberately don't repeat the tool list in the prompt because the model already sees it via the `tools` config, and repetition only inflates token usage.

The response comes back as an array of `{ name, args }` function calls. Each is translated into our internal `AgentToolCall` shape and persisted to the `tool_calls` table.

### Rationale

The `rationale` field is a one-sentence explanation that the UI shows next to each suggested action. With `mode: ANY`, Gemini doesn't reliably emit free text alongside function calls, so we synthesize the rationale per tool from the args + email metadata (see `buildRationale` in `geminiAgent.ts`). Less flexible than letting the model write its own prose, but stays consistent and informative.

### Mock results

`mockResults.ts` builds deterministic, content-aware JSON for each tool. Two design choices worth knowing:

- **Deterministic IDs.** Mock IDs (e.g. `mtg_a1b2c3d4`) are derived from a djb2 hash of `toolName + stableStringify(args)` — same inputs, same IDs across runs. Timestamps (`archived_at`, `flagged_at`, `escalated_at`) are similarly derived from the hash, so screenshots and demos are reproducible.
- **Personalized fields.** Each builder echoes relevant args back into the result, so a `schedule_meeting` mock confirms with the attendees the agent actually picked rather than a generic placeholder.

### Resilience

Every external call has a fallback. `analyzeEmail` catches a single HTTP 429 from Gemini, parses the server-suggested `retryDelay` from the error response, sleeps, and retries once. A second 429 (or any other error) propagates to the route handler, which records an `archive_no_action` row with an explanatory rationale instead of leaving the email un-triaged. **Every email is guaranteed to end up with at least one `tool_calls` row.**

## Design decisions and trade-offs

- **SQLite over PostgreSQL.** Single-file storage means zero infrastructure to set up before a demo. WAL mode handles concurrent reads from the UI while the agent writes. The schema is simple enough (two tables, one foreign key) that swapping engines later is cheap if this ever becomes a real product.
- **Mock tool execution.** Wiring real integrations (Calendar, Linear, Slack) is the bulk of the work in a production triage system and would obscure the more interesting part: the agent's decision-making. The mock layer is deterministic and content-aware so the UI feels real without the OAuth dance for every provider.
- **10-email sample.** Gemini's free tier caps `gemini-2.5-flash-lite` around 10–15 RPM and we serialize to one call every seven seconds for safety. 10 emails finishes in ~70 seconds — short enough to demo end-to-end without skipping ahead, and well clear of the per-minute quota. The original take-home suggested 100–200 emails; the reduced sample was confirmed acceptable with the hiring team. Bump `TARGET_COUNT` in `parse_enron.py` (and `BATCH_SIZE`/`BATCH_DELAY_MS` in `routes/agent.ts`) once you have a paid tier.
- **Client-side filtering.** With <200 rows, refiltering on every keystroke is imperceptible. Server-side filtering would have meant a network round-trip per chip click and per character typed; client-side keeps the UX snappy, at the cost of one extra field (`tool_names: string[]`) per row in the list response.

## Known limitations

- **Free-tier rate limits.** The 7-second cooldown between Gemini calls means full runs of larger corpora are slow. The 429-retry logic helps but isn't infinite — sustained quota exhaustion will mark emails with the `archive_no_action` fallback.
- **Mock side effects.** Clicking "Execute Tool" doesn't actually book a meeting, send a reply, or escalate anything. The mock result is the same JSON the agent originally recorded, just surfaced through a separate endpoint.
- **Synchronous agent run.** `POST /api/agent/run` is a single long-running request. The frontend polls a different endpoint for progress, but if the user closes the tab mid-run the agent continues server-side until the route finishes. There's no resumable job queue.
- **No auth.** The API is open to anyone on `localhost`. Fine for a local demo; not fine for anything internet-facing.
- **CSV parser.** The inline RFC-4180 parser in `routes/emails.ts` handles quoted multiline fields and escaped quotes, but isn't battle-tested against every CSV dialect. Files produced by `parse_enron.py` work; arbitrary Excel exports might not.

## Future improvements

- **Deploy to Vercel.** The Vite frontend deploys as static assets; the Express backend would run as a Fluid Compute Function. Likely needs the agent run to be split into a queue/worker pattern so a serverless invocation doesn't time out on long corpora.
- **Real tool integrations.** Replace `mockResults.ts` with adapters for Google Calendar (`schedule_meeting`), Gmail draft API (`draft_response`), Linear or Jira (`create_task` / `escalate_to_manager`), and so on.
- **Larger corpus + streaming progress.** Lift `TARGET_COUNT` once on a paid Gemini tier; switch the polling progress feed to Server-Sent Events so decisions stream into the UI as they happen instead of arriving on a 3-second tick.
- **Auth + multi-tenancy.** Sign-in (Clerk, Auth.js) plus per-user scoping on the `emails` and `tool_calls` tables would let multiple people demo concurrently against one deployment.
- **Eval harness.** Score the agent's decisions against a hand-labeled subset of the corpus — useful both for model swaps (Gemini 2.5 Pro, Claude, GPT-4.1) and for iterating on the prompt and tool descriptions.
