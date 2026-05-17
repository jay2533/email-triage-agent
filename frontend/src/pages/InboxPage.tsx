/**
 * InboxPage.tsx — Page 2 of the email-triage-agent app.
 *
 * Three-zone layout:
 *   - Sticky header (title + "Upload New CSV" link back to Page 1).
 *   - Left sidebar: real-time search box + single-select tool filter chips
 *     with per-tool counts (computed client-side from the list response).
 *   - Right main area: the filtered email list, where each row renders the
 *     sender / subject / date plus a row of colored tool-badge chips.
 *
 * Clicking a row slides over a right-side detail panel that fetches the
 * full email body and its tool_calls history, lets the user "execute" any
 * tool (POST /api/tools/:toolName/execute), and renders the mock JSON
 * result below the corresponding Execute button.
 *
 * Visual system: identical zinc-950 / zinc-900 / indigo palette as
 * UploadPage so the two pages feel like one app.
 */

import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { extractErrorMessage } from "../api/client";
import {
  executeTool,
  getEmailById,
  getEmails,
  type Email,
  type EmailDetail,
  type ToolCall,
} from "../api/emails";

// =============================================================================
// Tool catalog
// =============================================================================

/**
 * Canonical list of every tool the agent can record. Order here is the order
 * the chips render in the sidebar — chosen to roughly mirror "most
 * actionable first" so the chips scan as a priority list.
 */
const TOOL_NAMES = [
  "schedule_meeting",
  "draft_response",
  "escalate_to_manager",
  "create_task",
  "flag_urgent",
  "archive_no_action",
] as const;

type ToolName = (typeof TOOL_NAMES)[number];

/**
 * Per-tool metadata used to render chips and badges.
 *
 * @property label    Long display label for filter chips and detail cards.
 * @property short    Compact label for the row-level pill (limited width).
 * @property classes  Tailwind classes producing the colored badge variant.
 */
interface ToolMeta {
  label: string;
  short: string;
  classes: string;
}

/**
 * Lookup table from tool name → display metadata.
 *
 * Each `classes` value uses a translucent fill, a brighter text color, and
 * a matching subtle border so the badge reads at a glance on a zinc-900 card.
 */
const TOOL_META: Record<ToolName, ToolMeta> = {
  schedule_meeting: {
    label: "Schedule Meeting",
    short: "Meeting",
    classes: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  },
  draft_response: {
    label: "Draft Response",
    short: "Reply",
    classes: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  },
  escalate_to_manager: {
    label: "Escalate to Manager",
    short: "Escalate",
    classes: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  },
  create_task: {
    label: "Create Task",
    short: "Task",
    classes: "bg-violet-500/15 text-violet-300 border-violet-500/30",
  },
  flag_urgent: {
    label: "Flag Urgent",
    short: "Urgent",
    classes: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  },
  archive_no_action: {
    label: "Archive",
    short: "Archive",
    classes: "bg-zinc-500/15 text-zinc-300 border-zinc-500/30",
  },
};

/**
 * Look up display metadata for any tool name, including ones the agent
 * might emit that aren't in our canonical list (defensive — see
 * mockResults.ts which has the same "unknown tool" fallback).
 *
 * @param toolName The raw tool name as stored in the DB.
 * @returns Metadata for the tool, or a neutral zinc-styled default.
 */
function getToolMeta(toolName: string): ToolMeta {
  if (toolName in TOOL_META) return TOOL_META[toolName as ToolName];
  // Defensive default — shows the raw snake_case name so QA can spot it.
  return {
    label: toolName,
    short: toolName,
    classes: "bg-zinc-700/40 text-zinc-200 border-zinc-600/40",
  };
}

// =============================================================================
// Page component
// =============================================================================
//
// Domain types (Email, ToolCall, EmailDetail) live in ../api/emails.ts so
// they're imported by every API consumer. Keeping them here as well would
// duplicate the canonical contract.

/**
 * Render the inbox page.
 *
 * Owns the list state, filter state, and currently-selected email id. The
 * detail panel owns its own per-email fetch/execute state so opening a
 * different email cleanly resets everything inside it.
 *
 * @returns The inbox page element.
 */
export default function InboxPage() {
  // --- List state ---
  const [emails, setEmails] = useState<Email[]>([]);
  const [isLoadingList, setIsLoadingList] = useState<boolean>(true);
  const [listError, setListError] = useState<string | null>(null);

  // --- Filter / search state ---
  // `selectedTool === null` means "All" (no tool filter applied).
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [selectedTool, setSelectedTool] = useState<ToolName | null>(null);

  // --- Detail panel state ---
  // Storing just the id (not the full row) means a refresh of the underlying
  // list doesn't accidentally desync the panel — the panel re-fetches by id.
  const [selectedEmailId, setSelectedEmailId] = useState<string | null>(null);

  // ---------------------------------------------------------------------------
  // Fetch the email list on mount
  // ---------------------------------------------------------------------------
  // Extracted into a named function so the "retry" button can re-run it
  // without re-mounting the page.
  const fetchEmails = async (): Promise<void> => {
    setIsLoadingList(true);
    setListError(null);
    try {
      // getEmails() returns the unwrapped array — no `.data.emails` boilerplate.
      const list = await getEmails();
      setEmails(list);
    } catch (err) {
      // Likely network failure or backend 500. We surface the message and
      // let the user retry with a button — the alternative (auto-retry
      // forever) would spam the API.
      setListError(extractErrorMessage(err));
    } finally {
      setIsLoadingList(false);
    }
  };

  useEffect(() => {
    void fetchEmails();
    // No dependencies — we only fetch on mount. Subsequent refreshes are
    // user-initiated via the retry button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------------------------------------------------------------------------
  // Derived data: counts + filtered list
  // ---------------------------------------------------------------------------

  /**
   * Per-tool counts for the sidebar chips.
   *
   * Walks the email list once and tallies how many emails contain each tool
   * name. Tools that appear zero times still show up in the chip list (with
   * count 0) because the user's mental model expects the same six chips
   * regardless of corpus contents.
   */
  const toolCounts = useMemo<Record<ToolName, number>>(() => {
    const counts: Record<ToolName, number> = {
      schedule_meeting: 0,
      draft_response: 0,
      escalate_to_manager: 0,
      create_task: 0,
      flag_urgent: 0,
      archive_no_action: 0,
    };
    for (const email of emails) {
      for (const toolName of email.tool_names) {
        // Guard against tool names outside our enum — the agent occasionally
        // emits unknown ones and we don't want them throwing off our chips.
        if (toolName in counts) {
          counts[toolName as ToolName] += 1;
        }
      }
    }
    return counts;
  }, [emails]);

  /**
   * The list after search + tool filter.
   *
   * Filtering happens entirely client-side: the corpus is at most a few
   * hundred rows and re-filtering on every keystroke is imperceptible.
   * Filtering server-side would force a network round-trip per keystroke.
   */
  const filteredEmails = useMemo<Email[]>(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();

    return emails.filter((email) => {
      // --- Tool filter (single-select) ---
      if (selectedTool !== null && !email.tool_names.includes(selectedTool)) {
        return false;
      }

      // --- Search filter ---
      // Matches if either sender OR subject contains the query as a
      // case-insensitive substring. We don't try to be smart about word
      // boundaries — substring is what users expect from a search box.
      if (normalizedQuery !== "") {
        const matchesFrom = email.from.toLowerCase().includes(normalizedQuery);
        const matchesSubject = email.subject.toLowerCase().includes(normalizedQuery);
        if (!matchesFrom && !matchesSubject) return false;
      }

      return true;
    });
  }, [emails, searchQuery, selectedTool]);

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <HeaderBar />

      <main className="mx-auto max-w-7xl px-6 py-6">
        <div className="flex flex-col lg:flex-row gap-6">
          {/* --- Sidebar --- */}
          {/* `lg:sticky` keeps the filter panel in view while the list
              scrolls, which matters once you have a few hundred rows. */}
          <aside className="lg:sticky lg:top-20 lg:self-start lg:w-72 lg:flex-shrink-0">
            <FilterSidebar
              searchQuery={searchQuery}
              onSearchQueryChange={setSearchQuery}
              selectedTool={selectedTool}
              onSelectedToolChange={setSelectedTool}
              toolCounts={toolCounts}
              totalEmails={emails.length}
            />
          </aside>

          {/* --- List --- */}
          <section className="flex-1 min-w-0">
            {isLoadingList ? (
              <LoadingState label="Loading emails..." />
            ) : listError !== null ? (
              <ErrorState message={listError} onRetry={fetchEmails} />
            ) : filteredEmails.length === 0 ? (
              <EmptyState
                isFilteringEmpty={emails.length > 0}
                onClearFilters={() => {
                  setSearchQuery("");
                  setSelectedTool(null);
                }}
              />
            ) : (
              <EmailList
                emails={filteredEmails}
                onSelect={(emailId) => setSelectedEmailId(emailId)}
              />
            )}
          </section>
        </div>
      </main>

      {/* --- Detail slide-over --- */}
      {/* Rendered as a sibling of <main> so the fixed-position backdrop is
          a child of <body>, not nested under the constrained max-w-7xl
          container. Mounting/unmounting on selectedEmailId keeps the
          detail panel's local state fresh each time. */}
      {selectedEmailId !== null && (
        <DetailPanel
          emailId={selectedEmailId}
          onClose={() => setSelectedEmailId(null)}
        />
      )}
    </div>
  );
}

// =============================================================================
// Header bar
// =============================================================================

/**
 * Sticky top bar with the app title and an Upload New CSV link.
 *
 * The link uses react-router's <Link> so navigating back to "/" doesn't
 * trigger a full page reload (preserves the SPA state for any other open
 * tabs/extensions).
 *
 * @returns The header element.
 */
function HeaderBar() {
  return (
    <header className="sticky top-0 z-10 bg-zinc-950/95 backdrop-blur border-b border-zinc-800">
      <div className="mx-auto max-w-7xl px-6 py-4 flex items-center justify-between">
        <h1 className="text-lg font-semibold text-white tracking-tight">
          Email Triage Agent
        </h1>
        <Link
          to="/"
          className="inline-flex items-center gap-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-sm font-medium py-2 px-3 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
        >
          <UploadIcon />
          Upload New CSV
        </Link>
      </div>
    </header>
  );
}

// =============================================================================
// Filter sidebar
// =============================================================================

/**
 * Props for {@link FilterSidebar}.
 *
 * @property searchQuery          Current search box value (controlled input).
 * @property onSearchQueryChange  Setter for the search box value.
 * @property selectedTool         Active tool filter, or null for "All".
 * @property onSelectedToolChange Setter for the active tool filter.
 * @property toolCounts           Map of tool name → emails-with-this-tool count.
 * @property totalEmails          Count of all emails (used for the "All" chip).
 */
interface FilterSidebarProps {
  searchQuery: string;
  onSearchQueryChange: (next: string) => void;
  selectedTool: ToolName | null;
  onSelectedToolChange: (next: ToolName | null) => void;
  toolCounts: Record<ToolName, number>;
  totalEmails: number;
}

/**
 * Left-side filter panel: search input + tool chips.
 *
 * Renders inside an `<aside>` so screen readers correctly announce it as
 * complementary to the main list.
 *
 * @param props See {@link FilterSidebarProps}.
 * @returns The sidebar element.
 */
function FilterSidebar(props: FilterSidebarProps) {
  const {
    searchQuery,
    onSearchQueryChange,
    selectedTool,
    onSelectedToolChange,
    toolCounts,
    totalEmails,
  } = props;

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5">
      {/* --- Search input --- */}
      <label className="block">
        <span className="text-xs uppercase tracking-wider text-zinc-500 font-medium">
          Search
        </span>
        <div className="mt-2 relative">
          <span className="absolute inset-y-0 left-3 flex items-center text-zinc-500">
            <SearchIcon />
          </span>
          <input
            type="text"
            value={searchQuery}
            onChange={(event) => onSearchQueryChange(event.target.value)}
            placeholder="Sender or subject"
            className="w-full rounded-lg bg-zinc-950 border border-zinc-800 pl-9 pr-3 py-2 text-sm text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500"
          />
        </div>
      </label>

      {/* --- Tool chips --- */}
      <div className="mt-6">
        <span className="text-xs uppercase tracking-wider text-zinc-500 font-medium">
          Tools
        </span>
        <div className="mt-2 flex flex-col gap-1.5">
          {/* "All" chip — clears the tool filter. Rendered first so it
              acts as the default / reset target. */}
          <ToolChip
            label="All"
            count={totalEmails}
            isSelected={selectedTool === null}
            onClick={() => onSelectedToolChange(null)}
            classes="bg-zinc-800/60 text-zinc-200 border-zinc-700"
          />
          {TOOL_NAMES.map((toolName) => {
            const meta = TOOL_META[toolName];
            return (
              <ToolChip
                key={toolName}
                label={meta.label}
                count={toolCounts[toolName]}
                isSelected={selectedTool === toolName}
                onClick={() =>
                  // Clicking the already-selected chip clears the filter,
                  // saving the user a separate trip to the "All" chip.
                  onSelectedToolChange(selectedTool === toolName ? null : toolName)
                }
                classes={meta.classes}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * Props for {@link ToolChip}.
 *
 * @property label       Display label shown inside the chip.
 * @property count       Number rendered on the right edge.
 * @property isSelected  Whether this chip is the active filter.
 * @property onClick     Click handler — usually toggles the filter.
 * @property classes     Color classes for the badge variant.
 */
interface ToolChipProps {
  label: string;
  count: number;
  isSelected: boolean;
  onClick: () => void;
  classes: string;
}

/**
 * Single clickable filter chip with a count.
 *
 * Visually distinct between selected and unselected states: selected chips
 * get a brighter border and a subtle background lift, unselected chips
 * stay muted so the active filter is obvious at a glance.
 *
 * @param props See {@link ToolChipProps}.
 * @returns A button element styled as a chip.
 */
function ToolChip(props: ToolChipProps) {
  const { label, count, isSelected, onClick, classes } = props;

  // Selected state adds a ring + bumps the bg/text contrast. We layer
  // classes here (rather than two separate template strings) so the
  // base palette from TOOL_META shows through.
  const selectionClasses = isSelected
    ? "ring-2 ring-offset-1 ring-offset-zinc-900 ring-indigo-400"
    : "opacity-90 hover:opacity-100";

  return (
    <button
      type="button"
      onClick={onClick}
      className={[
        "flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-all",
        "focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400",
        classes,
        selectionClasses,
      ].join(" ")}
      aria-pressed={isSelected}
    >
      <span className="truncate">{label}</span>
      <span className="shrink-0 rounded-md bg-black/20 px-1.5 py-0.5 text-xs font-mono tabular-nums">
        {count}
      </span>
    </button>
  );
}

// =============================================================================
// Email list
// =============================================================================

/**
 * Props for {@link EmailList}.
 *
 * @property emails    Filtered list of emails to render.
 * @property onSelect  Callback fired when a row is clicked; receives the email id.
 */
interface EmailListProps {
  emails: Email[];
  onSelect: (emailId: string) => void;
}

/**
 * Vertical list of email rows.
 *
 * Each row is a button (not a div) so it inherits proper keyboard semantics
 * and focus rings without manual onKeyDown wiring.
 *
 * @param props See {@link EmailListProps}.
 * @returns The list element.
 */
function EmailList({ emails, onSelect }: EmailListProps) {
  return (
    <ul className="flex flex-col gap-2">
      {emails.map((email) => (
        <li key={email.id}>
          <EmailRow email={email} onClick={() => onSelect(email.id)} />
        </li>
      ))}
    </ul>
  );
}

/**
 * Props for {@link EmailRow}.
 *
 * @property email    Single list-item shape from /api/emails.
 * @property onClick  Fired when the user clicks the row.
 */
interface EmailRowProps {
  email: Email;
  onClick: () => void;
}

/**
 * One email row: sender / subject / date plus a horizontal scroll of
 * colored tool badges.
 *
 * Uses a CSS grid (`grid-cols-[180px_1fr_140px]` on lg+) so the columns
 * align across rows without a real <table>, which keeps the row pleasantly
 * tap-target sized on mobile.
 *
 * @param props See {@link EmailRowProps}.
 * @returns The row element.
 */
function EmailRow({ email, onClick }: EmailRowProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="w-full text-left bg-zinc-900 hover:bg-zinc-800/80 border border-zinc-800 hover:border-zinc-700 rounded-xl p-4 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
    >
      <div className="grid grid-cols-1 lg:grid-cols-[180px_1fr_120px] gap-2 lg:gap-4 items-start lg:items-center">
        {/* --- Sender --- */}
        <div className="text-sm text-zinc-300 font-medium truncate">
          {email.from || "(unknown sender)"}
        </div>

        {/* --- Subject + badges --- */}
        <div className="min-w-0">
          <div className="text-zinc-100 font-medium truncate">
            {email.subject || "(no subject)"}
          </div>
          {email.tool_names.length > 0 && (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {email.tool_names.map((toolName) => (
                <ToolBadge key={toolName} toolName={toolName} variant="short" />
              ))}
            </div>
          )}
        </div>

        {/* --- Date --- */}
        <div className="text-xs text-zinc-500 lg:text-right tabular-nums">
          {formatEmailDate(email.date)}
        </div>
      </div>
    </button>
  );
}

// =============================================================================
// Tool badge
// =============================================================================

/**
 * Props for {@link ToolBadge}.
 *
 * @property toolName  Tool name (snake_case) to badge.
 * @property variant   "short" for the compact row pill, "long" for detail cards.
 */
interface ToolBadgeProps {
  toolName: string;
  variant: "short" | "long";
}

/**
 * Small colored pill labeling a tool.
 *
 * The color comes from {@link getToolMeta} so badges stay consistent across
 * the row list, the chip sidebar, and the detail panel cards.
 *
 * @param props See {@link ToolBadgeProps}.
 * @returns The badge element.
 */
function ToolBadge({ toolName, variant }: ToolBadgeProps) {
  const meta = getToolMeta(toolName);
  const label = variant === "short" ? meta.short : meta.label;

  return (
    <span
      className={[
        "inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium",
        meta.classes,
      ].join(" ")}
    >
      {label}
    </span>
  );
}

// =============================================================================
// Detail panel (slide-over)
// =============================================================================

/**
 * Props for {@link DetailPanel}.
 *
 * @property emailId  The id of the email whose detail to fetch.
 * @property onClose  Handler that closes the panel — sets selectedEmailId to null.
 */
interface DetailPanelProps {
  emailId: string;
  onClose: () => void;
}

/**
 * Right-side slide-over panel showing one email's full body plus its
 * recorded tool_calls. Each tool call card has its own Execute Tool button
 * that POSTs to /api/tools/:toolName/execute and renders the returned JSON.
 *
 * Owns its own fetch/execute state so closing and re-opening for a different
 * email starts from a clean slate without explicit reset code.
 *
 * @param props See {@link DetailPanelProps}.
 * @returns The slide-over element.
 */
function DetailPanel({ emailId, onClose }: DetailPanelProps) {
  // --- Detail fetch state ---
  // EmailDetail is the flat shape exported by ../api/emails.ts — body and
  // tool_calls live directly on the object, no inner `email` envelope.
  const [detail, setDetail] = useState<EmailDetail | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [detailError, setDetailError] = useState<string | null>(null);

  // --- Execution state (keyed by tool_call id) ---
  // We track which buttons are currently spinning and which have a result
  // to display. Using id as the key means a future "re-execute" can just
  // replace the entry without identity tricks.
  const [executingIds, setExecutingIds] = useState<Record<number, boolean>>({});
  const [executionResults, setExecutionResults] = useState<Record<number, unknown>>({});
  const [executionErrors, setExecutionErrors] = useState<Record<number, string>>({});

  // ---------------------------------------------------------------------------
  // Fetch the detail when emailId changes (i.e. on mount of this instance)
  // ---------------------------------------------------------------------------
  useEffect(() => {
    let isCancelled = false;

    const fetchDetail = async (): Promise<void> => {
      setIsLoading(true);
      setDetailError(null);
      try {
        const detailData = await getEmailById(emailId);
        // Race guard: if the user clicked a different email mid-fetch,
        // discard this stale response.
        if (!isCancelled) setDetail(detailData);
      } catch (err) {
        if (!isCancelled) setDetailError(extractErrorMessage(err));
      } finally {
        if (!isCancelled) setIsLoading(false);
      }
    };

    void fetchDetail();
    return () => {
      // Mark cancelled before unmount so an in-flight promise doesn't try
      // to setState on a dead component.
      isCancelled = true;
    };
  }, [emailId]);

  // ---------------------------------------------------------------------------
  // Per-tool execute handler
  // ---------------------------------------------------------------------------

  /**
   * Run a single tool: POST /api/tools/:toolName/execute with the email id.
   *
   * Tracks the in-flight state per tool_call id (not per tool name) so the
   * spinner sits on the exact button the user pressed — even if the same
   * tool appears multiple times for one email.
   *
   * @param toolCallId  tool_calls.id; used purely for UI state keying.
   * @param toolName    The tool name to invoke at the API.
   */
  const handleExecute = async (
    toolCallId: number,
    toolName: string,
  ): Promise<void> => {
    setExecutingIds((prev) => ({ ...prev, [toolCallId]: true }));
    setExecutionErrors((prev) => {
      // Wipe any prior error on this row before kicking off a fresh attempt.
      const { [toolCallId]: _removed, ...rest } = prev;
      return rest;
    });

    try {
      // executeTool unwraps the server envelope and returns just the
      // mock result, so this maps straight onto the UI's "what to render"
      // state without any further plucking.
      const result = await executeTool(toolName, emailId);
      setExecutionResults((prev) => ({ ...prev, [toolCallId]: result }));
    } catch (err) {
      // Per-row error so one failed Execute doesn't blow away other tool
      // results that have already rendered successfully.
      setExecutionErrors((prev) => ({
        ...prev,
        [toolCallId]: extractErrorMessage(err),
      }));
    } finally {
      setExecutingIds((prev) => {
        const { [toolCallId]: _removed, ...rest } = prev;
        return rest;
      });
    }
  };

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div className="fixed inset-0 z-30 flex justify-end">
      {/* --- Backdrop --- */}
      {/* A button rather than a div so keyboard users get a focusable
          "close" target via Tab + Enter, matching click-outside behavior. */}
      <button
        type="button"
        onClick={onClose}
        className="absolute inset-0 bg-black/60 backdrop-blur-sm focus:outline-none"
        aria-label="Close detail panel"
      />

      {/* --- Panel --- */}
      <aside className="relative w-full max-w-2xl bg-zinc-900 border-l border-zinc-800 shadow-2xl overflow-y-auto">
        <div className="sticky top-0 z-10 flex items-center justify-between bg-zinc-900/95 backdrop-blur border-b border-zinc-800 px-6 py-4">
          <h2 className="text-sm uppercase tracking-wider text-zinc-500 font-medium">
            Email Detail
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
            aria-label="Close detail panel"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="px-6 py-6">
          {isLoading ? (
            <LoadingState label="Loading email..." compact />
          ) : detailError !== null ? (
            <p className="text-rose-300 text-sm" role="alert">
              {detailError}
            </p>
          ) : detail !== null ? (
            <DetailBody
              detail={detail}
              executingIds={executingIds}
              executionResults={executionResults}
              executionErrors={executionErrors}
              onExecute={handleExecute}
            />
          ) : null}
        </div>
      </aside>
    </div>
  );
}

/**
 * Props for {@link DetailBody}.
 *
 * @property detail              Loaded email + tool_calls payload.
 * @property executingIds        Map of tool_call id → currently-executing.
 * @property executionResults    Map of tool_call id → executed result JSON.
 * @property executionErrors     Map of tool_call id → user-facing error text.
 * @property onExecute           Click handler for a single Execute button.
 */
interface DetailBodyProps {
  detail: EmailDetail;
  executingIds: Record<number, boolean>;
  executionResults: Record<number, unknown>;
  executionErrors: Record<number, string>;
  onExecute: (toolCallId: number, toolName: string) => void;
}

/**
 * Contents of the detail panel below the sticky header.
 *
 * Split out of {@link DetailPanel} so the loading / error / loaded branches
 * stay readable. Renders the email metadata block, the body, and a list
 * of tool-call cards.
 *
 * @param props See {@link DetailBodyProps}.
 * @returns The detail-body element.
 */
function DetailBody(props: DetailBodyProps) {
  const { detail, executingIds, executionResults, executionErrors, onExecute } = props;
  // EmailDetail is flat: subject/from/body all live directly on `detail`,
  // so we pull tool_calls off and use the rest as the email metadata.
  const toolCalls = detail.tool_calls;

  return (
    <div className="flex flex-col gap-6">
      {/* --- Email metadata --- */}
      <div>
        <h3 className="text-xl font-semibold text-white leading-snug">
          {detail.subject || "(no subject)"}
        </h3>
        <dl className="mt-4 grid grid-cols-[60px_1fr] gap-x-3 gap-y-1.5 text-sm">
          <MetaRow term="From" value={detail.from} />
          <MetaRow term="To" value={detail.to} />
          {detail.cc !== "" && <MetaRow term="Cc" value={detail.cc} />}
          <MetaRow term="Date" value={detail.date} />
        </dl>
      </div>

      {/* --- Body --- */}
      <div className="rounded-xl bg-zinc-950/60 border border-zinc-800 p-4">
        {/* whitespace-pre-wrap preserves the email's original line breaks
            without needing to parse anything. */}
        <p className="whitespace-pre-wrap text-sm text-zinc-200 leading-relaxed">
          {detail.body}
        </p>
      </div>

      {/* --- Tool calls --- */}
      <div>
        <h4 className="text-xs uppercase tracking-wider text-zinc-500 font-medium">
          Suggested Actions
        </h4>
        {toolCalls.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-500">
            No tool calls recorded for this email.
          </p>
        ) : (
          <div className="mt-3 flex flex-col gap-3">
            {toolCalls.map((toolCall) => (
              <ToolCallCard
                key={toolCall.id}
                toolCall={toolCall}
                isExecuting={executingIds[toolCall.id] === true}
                executionResult={executionResults[toolCall.id]}
                executionError={executionErrors[toolCall.id]}
                onExecute={() => onExecute(toolCall.id, toolCall.tool_name)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Props for {@link MetaRow}.
 *
 * @property term   Label (e.g. "From").
 * @property value  Value text — rendered with word-breaking for long emails.
 */
interface MetaRowProps {
  term: string;
  value: string;
}

/**
 * One row in the From/To/Cc/Date metadata grid.
 *
 * Uses the parent <dl>'s grid columns so terms line up vertically across
 * rows. Wraps long values via `break-words` so a CC list with 30 addresses
 * doesn't blow out the panel width.
 *
 * @param props See {@link MetaRowProps}.
 * @returns A pair of <dt>/<dd> elements.
 */
function MetaRow({ term, value }: MetaRowProps) {
  return (
    <>
      <dt className="text-zinc-500 font-medium">{term}</dt>
      <dd className="text-zinc-200 break-words">{value || "—"}</dd>
    </>
  );
}

// =============================================================================
// Tool call card
// =============================================================================

/**
 * Props for {@link ToolCallCard}.
 *
 * @property toolCall          The agent's recorded tool call.
 * @property isExecuting       Whether the Execute button should show a spinner.
 * @property executionResult   Result JSON, when one has been fetched.
 * @property executionError    User-facing error string for a failed execution.
 * @property onExecute         Handler fired when the button is pressed.
 */
interface ToolCallCardProps {
  toolCall: ToolCall;
  isExecuting: boolean;
  executionResult: unknown;
  executionError: string | undefined;
  onExecute: () => void;
}

/**
 * One agent decision: badge + rationale + Execute button + result JSON.
 *
 * The card uses {@link getToolMeta} for its accent color so the visual link
 * to the row-level badges and sidebar chips stays consistent.
 *
 * @param props See {@link ToolCallCardProps}.
 * @returns The tool-call-card element.
 */
function ToolCallCard(props: ToolCallCardProps) {
  const { toolCall, isExecuting, executionResult, executionError, onExecute } = props;

  // `hasExecuted` is true when we either have a result or an error to show.
  // It controls the visibility of the result/error block below the button.
  const hasExecuted = executionResult !== undefined || executionError !== undefined;

  return (
    <div className="rounded-xl bg-zinc-950/40 border border-zinc-800 p-4">
      <div className="flex items-center gap-2 flex-wrap">
        <ToolBadge toolName={toolCall.tool_name} variant="long" />
      </div>

      {toolCall.rationale !== null && toolCall.rationale !== "" && (
        <p className="mt-3 text-sm text-zinc-300 leading-relaxed">
          {toolCall.rationale}
        </p>
      )}

      <button
        type="button"
        onClick={onExecute}
        disabled={isExecuting}
        className={[
          "mt-4 inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors",
          "focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400",
          isExecuting
            ? "bg-zinc-800 text-zinc-400 cursor-not-allowed"
            : "bg-indigo-500 hover:bg-indigo-400 text-white cursor-pointer",
        ].join(" ")}
      >
        {isExecuting && <SmallSpinner />}
        {isExecuting ? "Executing..." : "Execute Tool"}
      </button>

      {hasExecuted && (
        <div className="mt-4">
          {executionError !== undefined ? (
            <p className="text-sm text-rose-300" role="alert">
              {executionError}
            </p>
          ) : (
            <pre className="overflow-x-auto rounded-lg bg-black/40 border border-zinc-800 p-3 text-xs text-zinc-200">
              <code>{JSON.stringify(executionResult, null, 2)}</code>
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

// =============================================================================
// List-area utility states
// =============================================================================

/**
 * Props for {@link LoadingState}.
 *
 * @property label    Headline shown next to/under the spinner.
 * @property compact  When true, uses a smaller spinner suitable for panels.
 */
interface LoadingStateProps {
  label: string;
  compact?: boolean;
}

/**
 * Centered loading indicator with a label.
 *
 * Used both for the initial inbox fetch (full-size) and inside the detail
 * panel (compact). The `compact` flag swaps to a smaller spinner so a small
 * panel doesn't get a oversized loading indicator.
 *
 * @param props See {@link LoadingStateProps}.
 * @returns A centered spinner element.
 */
function LoadingState({ label, compact = false }: LoadingStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-zinc-400">
      {compact ? <SmallSpinner /> : <Spinner />}
      <p className="mt-3 text-sm">{label}</p>
    </div>
  );
}

/**
 * Props for {@link ErrorState}.
 *
 * @property message  User-facing error message.
 * @property onRetry  Handler for the retry button.
 */
interface ErrorStateProps {
  message: string;
  onRetry: () => void;
}

/**
 * List-level error card with a retry button.
 *
 * Rendered in place of the email list when the initial GET /api/emails
 * fails. Lets the user re-trigger the fetch without reloading the page.
 *
 * @param props See {@link ErrorStateProps}.
 * @returns The error-card element.
 */
function ErrorState({ message, onRetry }: ErrorStateProps) {
  return (
    <div className="rounded-2xl border border-rose-500/30 bg-rose-500/5 p-6 text-center">
      <h2 className="text-lg font-semibold text-rose-200">Couldn't load emails</h2>
      <p className="mt-2 text-sm text-rose-200/80 break-words">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-5 rounded-lg bg-rose-500/80 hover:bg-rose-500 text-white text-sm font-medium py-2 px-5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300"
      >
        Try again
      </button>
    </div>
  );
}

/**
 * Props for {@link EmptyState}.
 *
 * @property isFilteringEmpty  True when the list is non-empty but the
 *                             filter excluded every row (lets us distinguish
 *                             "no data" from "no matches" in the copy).
 * @property onClearFilters    Resets search + tool filter.
 */
interface EmptyStateProps {
  isFilteringEmpty: boolean;
  onClearFilters: () => void;
}

/**
 * Empty-state card with a contextual message.
 *
 * Two flavors:
 *   - "No emails yet" + link to upload (when the DB is empty).
 *   - "No emails match your filters" + clear button (when filtering hides everything).
 *
 * @param props See {@link EmptyStateProps}.
 * @returns The empty-state card.
 */
function EmptyState({ isFilteringEmpty, onClearFilters }: EmptyStateProps) {
  return (
    <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-10 text-center">
      <div className="mx-auto inline-flex items-center justify-center text-zinc-500">
        <InboxIcon />
      </div>
      {isFilteringEmpty ? (
        <>
          <h2 className="mt-3 text-lg font-medium text-zinc-200">
            No emails match your filters
          </h2>
          <p className="mt-2 text-sm text-zinc-500">
            Try clearing the search or selecting the All chip.
          </p>
          <button
            type="button"
            onClick={onClearFilters}
            className="mt-5 inline-flex items-center justify-center rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-sm font-medium py-2 px-4 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
          >
            Clear filters
          </button>
        </>
      ) : (
        <>
          <h2 className="mt-3 text-lg font-medium text-zinc-200">No emails yet</h2>
          <p className="mt-2 text-sm text-zinc-500">
            Upload a CSV to get started.
          </p>
          <Link
            to="/"
            className="mt-5 inline-flex items-center justify-center rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium py-2 px-4 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
          >
            Go to Upload
          </Link>
        </>
      )}
    </div>
  );
}

// =============================================================================
// Inline SVG icons
// =============================================================================

/**
 * Magnifying-glass icon used inside the search input.
 *
 * @returns SVG element sized for an input-prefix slot.
 */
function SearchIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth={1.8}
      stroke="currentColor"
      className="w-4 h-4"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="m21 21-4.34-4.34m0 0A7.5 7.5 0 1 0 6.06 6.06a7.5 7.5 0 0 0 10.6 10.6Z"
      />
    </svg>
  );
}

/**
 * Cloud-with-upload-arrow icon, smaller variant used in the header link.
 *
 * @returns SVG element sized for a button-prefix slot.
 */
function UploadIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth={1.8}
      stroke="currentColor"
      className="w-4 h-4"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M12 16.5V9.75m0 0 3 3m-3-3-3 3M6.75 19.5a4.5 4.5 0 0 1-1.41-8.775 5.25 5.25 0 0 1 10.233-2.33 3 3 0 0 1 3.758 3.848A3.752 3.752 0 0 1 18 19.5H6.75Z"
      />
    </svg>
  );
}

/**
 * X / close icon for the detail panel header.
 *
 * @returns SVG element sized for an icon button.
 */
function CloseIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth={2}
      stroke="currentColor"
      className="w-5 h-5"
      aria-hidden="true"
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
    </svg>
  );
}

/**
 * Inbox tray icon used in the empty state card.
 *
 * @returns SVG element sized for a card decoration.
 */
function InboxIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth={1.5}
      stroke="currentColor"
      className="w-10 h-10"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M2.25 13.5h3.86a2.25 2.25 0 0 1 2.012 1.244l.256.512a2.25 2.25 0 0 0 2.013 1.244h3.218a2.25 2.25 0 0 0 2.013-1.244l.256-.512a2.25 2.25 0 0 1 2.013-1.244h3.859m-19.5.338V18a2.25 2.25 0 0 0 2.25 2.25h15A2.25 2.25 0 0 0 21.75 18v-4.162c0-.224-.034-.447-.1-.661L19.24 5.338a2.25 2.25 0 0 0-2.15-1.588H6.911a2.25 2.25 0 0 0-2.15 1.588L2.35 13.177a2.25 2.25 0 0 0-.1.661Z"
      />
    </svg>
  );
}

/**
 * Larger indeterminate spinner used in the list-area loading state.
 *
 * @returns Rotating SVG element.
 */
function Spinner() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      className="w-8 h-8 animate-spin text-indigo-400"
      aria-hidden="true"
    >
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4Z"
      />
    </svg>
  );
}

/**
 * Compact spinner used inside Execute buttons and the detail-panel loading
 * state. Same SVG as {@link Spinner} but at icon-button scale.
 *
 * @returns Smaller rotating SVG element.
 */
function SmallSpinner() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      className="w-4 h-4 animate-spin"
      aria-hidden="true"
    >
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="4"
      />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4Z"
      />
    </svg>
  );
}

// =============================================================================
// Pure helpers
// =============================================================================

/**
 * Format an email's source-header date string for compact display.
 *
 * Many Enron dates look like "Wed, 14 Mar 2001 06:02:00 -0800 (PST)", which
 * Date() can parse on modern browsers. When parsing fails we fall back to
 * a truncated raw string rather than showing "Invalid Date".
 *
 * @param raw The date field from the source CSV.
 * @returns A short localized date like "Mar 14, 2001", or the truncated raw input.
 */
function formatEmailDate(raw: string): string {
  if (!raw) return "";
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    // Truncate so a malformed date doesn't blow out the row layout.
    return raw.slice(0, 20);
  }
  return parsed.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

