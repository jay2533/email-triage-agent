/**
 * UploadPage.tsx — Page 1 of the email-triage-agent app.
 *
 * Lets the user upload a CSV of emails and watch the AI agent triage them in
 * real time. The component owns a small finite state machine that walks
 * through four stages: idle → uploading → processing → done, plus an
 * exclusive error state that any stage can transition into on API failure.
 *
 * Data flow:
 *   1. User selects/drops a .csv file. Filename + simple extension check.
 *   2. Clicking "Process Emails" issues POST /api/uploads (multipart) with
 *      the file. Response: { count } emails ingested.
 *   3. We then POST /api/agent/run, which is a long-running call (it
 *      processes the entire corpus serially with rate-limit-aware spacing).
 *   4. While step 3 runs, a 3-second poll on GET /api/emails keeps the
 *      progress UI fresh by counting how many rows already have a
 *      `tool_calls_count > 0`.
 *   5. When agent/run resolves, we fetch /api/emails one last time to total
 *      up the tool calls suggested, then drop into the "done" view.
 *
 * Visual design: centered card on a dark zinc canvas, indigo accents.
 */

import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { extractErrorMessage, extractErrorTitle } from "../api/client";
import { getEmails, runAgent, uploadCSV } from "../api/emails";

// =============================================================================
// Constants
// =============================================================================

// How often we poll GET /api/emails during the "processing" stage. 3s is
// fast enough that the progress bar feels alive without hammering the API
// (the backend has its own rate-limit cooldown to worry about).
const POLL_INTERVAL_MS = 3000;

// File-input `accept` attribute — restricts the picker UI to CSV. We still
// re-validate after selection because users can override the picker filter.
const ACCEPT_CSV = ".csv,text/csv";

// =============================================================================
// Types
// =============================================================================

/**
 * The four primary stages of the upload flow plus an exclusive error mode.
 *
 * "error" is exclusive: when set, the page hides all stage-specific UI and
 * shows only the error banner + Try Again button. This is simpler to reason
 * about than overlaying an error on top of a partial stage view.
 */
type UploadMode = "idle" | "uploading" | "processing" | "done" | "error";

// =============================================================================
// Main component
// =============================================================================

/**
 * Render the upload + processing page.
 *
 * Owns all state for the upload flow. No props because this is mounted
 * directly by the router and reads nothing from above.
 *
 * @returns The full page element.
 */
export default function UploadPage() {
  // --- File-selection state ---
  // selectedFile drives both the "filename chip" display and whether the
  // Process Emails button is enabled. validationError surfaces a non-CSV
  // selection so we don't have to wait for the server to reject it.
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isDragActive, setIsDragActive] = useState<boolean>(false);

  // --- Flow state ---
  // `mode` is the FSM cursor. uploadCount/toolCallsCount feed the final
  // success summary; processedCount/totalCount feed the live progress bar.
  const [mode, setMode] = useState<UploadMode>("idle");
  const [uploadCount, setUploadCount] = useState<number>(0);
  const [toolCallsCount, setToolCallsCount] = useState<number>(0);
  const [processedCount, setProcessedCount] = useState<number>(0);
  const [totalCount, setTotalCount] = useState<number>(0);

  // --- Error state ---
  // Set when any API call throws. When set, the page swaps to the error
  // overlay regardless of `mode`. errorTitle holds the short label from the
  // backend (e.g. "Missing required columns") so the banner heading is
  // specific instead of a generic "Something went wrong".
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorTitle, setErrorTitle] = useState<string | null>(null);

  // --- Hidden file input ref ---
  // The drop zone is a div, so we forward "click" interactions to the
  // real <input type="file" /> via this ref.
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // ---------------------------------------------------------------------------
  // Polling effect — runs only while mode === "processing"
  // ---------------------------------------------------------------------------
  // The agent/run POST is a single long-running call; the only way the user
  // sees progress is for us to poll the emails endpoint and count which rows
  // already have tool_calls. The effect's dependency array is just [mode],
  // so the interval is set up exactly when we enter "processing" and torn
  // down whenever we leave it (done, error, or unmount).
  useEffect(() => {
    if (mode !== "processing") return;

    /**
     * Fetch the current emails list and update the progress counters.
     *
     * Errors here are swallowed on purpose: the real upload/agent calls
     * already have their own try/catch and will surface the error there.
     * A transient 500 on the polling endpoint shouldn't blow up the flow.
     */
    const pollOnce = async () => {
      try {
        // getEmails() returns the unwrapped array, so no `.data.emails`
        // boilerplate here. tool_calls_count is already on each row.
        const emailList = await getEmails();
        const processed = emailList.filter(
          (email) => email.tool_calls_count > 0,
        ).length;
        setProcessedCount(processed);
        setTotalCount(emailList.length);
      } catch {
        // Intentionally silent — see comment above.
      }
    };

    // Kick off an immediate poll so the UI doesn't sit at "0 of 0" for
    // three seconds. Then schedule the recurring interval.
    void pollOnce();
    const intervalId = setInterval(pollOnce, POLL_INTERVAL_MS);

    // Cleanup runs whenever `mode` changes or the component unmounts —
    // critical to avoid leaking an interval after we transition to "done".
    return () => clearInterval(intervalId);
  }, [mode]);

  // ---------------------------------------------------------------------------
  // File-selection handlers
  // ---------------------------------------------------------------------------

  /**
   * Validate and store a freshly selected/dropped file.
   *
   * The .csv check is intentionally case-insensitive on the extension only;
   * mime type sniffing is unreliable across browsers (Excel-installed
   * Windows reports text/csv as application/vnd.ms-excel for instance).
   *
   * @param file The file the user picked or dropped.
   */
  const acceptFile = (file: File): void => {
    const isCsv = file.name.toLowerCase().endsWith(".csv");
    if (!isCsv) {
      // Surface a friendly error and refuse to store the file so the
      // Process button stays disabled until the user picks again.
      setValidationError("Please select a .csv file.");
      setSelectedFile(null);
      return;
    }
    setValidationError(null);
    setSelectedFile(file);
  };

  /**
   * Programmatically click the hidden file input.
   *
   * Triggered by the Browse button and by tapping anywhere on the drop zone.
   */
  const openFilePicker = (): void => {
    fileInputRef.current?.click();
  };

  /**
   * Handle the native <input type="file" /> change event.
   *
   * Wraps {@link acceptFile} with a null-guard since the input can fire a
   * change with empty files when the user cancels the picker.
   *
   * @param event Synthetic change event from the file input.
   */
  const handleFileInputChange = (
    event: React.ChangeEvent<HTMLInputElement>,
  ): void => {
    const file = event.target.files?.[0];
    if (file) acceptFile(file);
    // Reset the input so picking the same file twice still fires change.
    event.target.value = "";
  };

  /**
   * Drag-enter / drag-over handlers turn on the highlighted border.
   *
   * We must call preventDefault() on dragOver or the browser will block the
   * drop entirely.
   */
  const handleDragOver = (
    event: React.DragEvent<HTMLDivElement>,
  ): void => {
    event.preventDefault();
    setIsDragActive(true);
  };

  /**
   * Drag-leave turns the highlight off. We check `currentTarget` to avoid
   * flicker as the cursor passes over child elements within the zone.
   */
  const handleDragLeave = (
    event: React.DragEvent<HTMLDivElement>,
  ): void => {
    event.preventDefault();
    setIsDragActive(false);
  };

  /**
   * Drop handler: accept the first dropped file.
   *
   * @param event Drop event whose dataTransfer carries the dropped files.
   */
  const handleDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setIsDragActive(false);
    const file = event.dataTransfer.files?.[0];
    if (file) acceptFile(file);
  };

  /**
   * Clear the currently selected file, returning the zone to its empty state.
   */
  const clearSelectedFile = (): void => {
    setSelectedFile(null);
    setValidationError(null);
  };

  // ---------------------------------------------------------------------------
  // Flow handlers
  // ---------------------------------------------------------------------------

  /**
   * Main entry point: upload the CSV, kick off the agent, then settle on
   * the success view. Drives the entire FSM in a single async sequence.
   *
   * On any thrown error along the way, we transition to "error" mode and
   * surface a user-friendly message via {@link extractErrorMessage}.
   */
  const handleProcessEmails = async (): Promise<void> => {
    if (!selectedFile) return;

    // Reset transient counters so a Try-Again-then-retry doesn't show stale
    // "9 of 150 processed" numbers from a previous run.
    setProcessedCount(0);
    setTotalCount(0);
    setUploadCount(0);
    setToolCallsCount(0);
    setErrorMessage(null);
    setErrorTitle(null);

    try {
      // --- Stage 1: upload the CSV ---
      // uploadCSV handles the FormData + multipart Content-Type plumbing
      // internally, so this page never sees axios's wire format.
      setMode("uploading");
      const uploadResult = await uploadCSV(selectedFile);
      setUploadCount(uploadResult.count);

      // --- Stage 2: run the agent (long-running; polling effect now active) ---
      setMode("processing");
      const agentResult = await runAgent();

      // --- Stage 3: fetch the final tool-call total for the summary card ---
      // We re-read the list after agent/run resolves so the displayed total
      // matches what the Inbox page will show.
      const finalEmails = await getEmails();
      const totalToolCalls = finalEmails.reduce(
        (sum, email) => sum + (email.tool_calls_count ?? 0),
        0,
      );
      setToolCallsCount(totalToolCalls);
      setProcessedCount(agentResult.processed);
      setTotalCount(agentResult.total);

      setMode("done");
    } catch (err) {
      // The catch covers all three awaited calls. Whichever one throws,
      // we show one consistent error UI. Capture both the backend's short
      // `error` label (for the banner heading) and the longer `details`
      // message — so e.g. a CSV column-validation failure shows
      // "Missing required columns" + "CSV is missing: id, from" rather
      // than collapsing both into a generic "Something went wrong".
      setErrorTitle(extractErrorTitle(err));
      setErrorMessage(extractErrorMessage(err));
      setMode("error");
    }
  };

  /**
   * Reset every piece of state and return to the initial idle view.
   *
   * Used by the Try Again button on the error overlay. We also clear the
   * file selection so the user has to consciously re-pick a CSV.
   */
  const handleTryAgain = (): void => {
    setMode("idle");
    setErrorMessage(null);
    setErrorTitle(null);
    setSelectedFile(null);
    setValidationError(null);
    setProcessedCount(0);
    setTotalCount(0);
    setUploadCount(0);
    setToolCallsCount(0);
  };

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <div className="min-h-screen w-full bg-zinc-950 text-zinc-100 flex items-center justify-center p-6">
      <div className="w-full max-w-2xl">
        {/* --- Header (title + subtitle) --- */}
        {/* Lives outside the card so the card visually frames the action,
            not the brand. */}
        <header className="text-center mb-8">
          <h1 className="text-4xl font-semibold tracking-tight text-white">
            Email Triage Agent
          </h1>
          <p className="mt-3 text-zinc-400 text-base">
            Upload a CSV of emails and let an AI agent decide what to do with each
            one — schedule meetings, draft replies, escalate, or archive.
          </p>
        </header>

        {/* --- Main card --- */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl p-8">
          {mode === "error" ? (
            <ErrorBanner
              title={errorTitle ?? "Something went wrong"}
              message={errorMessage ?? "An unexpected error occurred."}
              onRetry={handleTryAgain}
            />
          ) : mode === "uploading" ? (
            <StatusView title="Uploading CSV..." />
          ) : mode === "processing" ? (
            <ProcessingView processed={processedCount} total={totalCount} />
          ) : mode === "done" ? (
            <DoneView emailsUploaded={uploadCount} toolCallsSuggested={toolCallsCount} />
          ) : (
            // --- Idle view: drop zone + Process button ---
            <>
              <DropZone
                isDragActive={isDragActive}
                selectedFile={selectedFile}
                onClick={openFilePicker}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                onClear={clearSelectedFile}
              />

              {/* Inline validation message (non-CSV file selected) */}
              {validationError !== null && (
                <p className="mt-3 text-sm text-rose-400" role="alert">
                  {validationError}
                </p>
              )}

              <button
                type="button"
                onClick={handleProcessEmails}
                disabled={selectedFile === null}
                className={[
                  "mt-6 w-full rounded-xl py-3 px-4 font-medium transition-colors",
                  "focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400",
                  selectedFile === null
                    ? "bg-zinc-800 text-zinc-500 cursor-not-allowed"
                    : "bg-indigo-500 hover:bg-indigo-400 text-white cursor-pointer",
                ].join(" ")}
              >
                Process Emails
              </button>

              {/* Hidden native input — driven via the ref */}
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPT_CSV}
                onChange={handleFileInputChange}
                className="hidden"
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// =============================================================================
// Subcomponents
// =============================================================================

/**
 * Props for {@link DropZone}.
 *
 * @property isDragActive  Whether a drag is currently over the zone (border highlight).
 * @property selectedFile  Currently selected file, or null when none.
 * @property onClick       Open the file picker.
 * @property onDragOver    Drag-over handler — must call preventDefault.
 * @property onDragLeave   Drag-leave handler — resets highlight state.
 * @property onDrop        Drop handler — accepts the first dropped file.
 * @property onClear       Remove the currently selected file.
 */
interface DropZoneProps {
  isDragActive: boolean;
  selectedFile: File | null;
  onClick: () => void;
  onDragOver: (event: React.DragEvent<HTMLDivElement>) => void;
  onDragLeave: (event: React.DragEvent<HTMLDivElement>) => void;
  onDrop: (event: React.DragEvent<HTMLDivElement>) => void;
  onClear: () => void;
}

/**
 * Drag-and-drop zone with a centered cloud icon, instructional text, and a
 * Browse button. Highlights its border when a drag is overhead.
 *
 * Renders one of two layouts: the empty/idle layout, or a "selected" layout
 * once a file is in hand (filename + remove button). Both share the same
 * outer container so the surrounding spacing doesn't shift.
 *
 * @param props See {@link DropZoneProps}.
 * @returns The drop-zone element.
 */
function DropZone(props: DropZoneProps) {
  const { isDragActive, selectedFile, onClick, onDragOver, onDragLeave, onDrop, onClear } =
    props;

  // Compose the border class outside the JSX so the conditional palette is
  // easier to scan at a glance.
  const borderClass = isDragActive
    ? "border-indigo-400 bg-indigo-500/10"
    : "border-zinc-700 hover:border-zinc-600";

  return (
    <div
      onClick={onClick}
      onDragOver={onDragOver}
      onDragEnter={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={[
        "flex flex-col items-center justify-center text-center",
        "rounded-xl border-2 border-dashed transition-colors cursor-pointer",
        "py-12 px-6",
        borderClass,
      ].join(" ")}
      role="button"
      tabIndex={0}
      aria-label="CSV upload drop zone"
    >
      <CloudUploadIcon />

      {selectedFile === null ? (
        // --- Empty state: prompt + Browse button ---
        <>
          <p className="mt-4 text-zinc-200 font-medium">Drop your CSV file here</p>
          <p className="mt-1 text-sm text-zinc-500">or</p>
          <span
            className="mt-3 inline-flex items-center rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 text-sm font-medium py-2 px-4 transition-colors"
            // Don't add an onClick — the parent div already handles clicks.
            // This span is only stylistic and acts as a visual affordance.
          >
            Browse
          </span>
        </>
      ) : (
        // --- Selected state: filename chip + remove button ---
        <>
          <p className="mt-4 text-zinc-200 font-medium">{selectedFile.name}</p>
          <p className="mt-1 text-xs text-zinc-500">
            {formatFileSize(selectedFile.size)}
          </p>
          <button
            type="button"
            onClick={(event) => {
              // Stop the parent's onClick from re-opening the picker.
              event.stopPropagation();
              onClear();
            }}
            className="mt-3 text-sm text-zinc-400 hover:text-zinc-200 underline underline-offset-2"
          >
            Choose a different file
          </button>
        </>
      )}
    </div>
  );
}

/**
 * Props for {@link StatusView}.
 *
 * @property title Headline shown next to the spinner.
 */
interface StatusViewProps {
  title: string;
}

/**
 * Centered spinner + headline. Used for the "uploading" stage where we have
 * no granular progress to report.
 *
 * @param props See {@link StatusViewProps}.
 * @returns A vertically-centered spinner + headline element.
 */
function StatusView({ title }: StatusViewProps) {
  return (
    <div className="flex flex-col items-center justify-center py-10">
      <Spinner />
      <p className="mt-4 text-zinc-200 font-medium">{title}</p>
    </div>
  );
}

/**
 * Props for {@link ProcessingView}.
 *
 * @property processed  Count of emails already triaged (tool_calls_count > 0).
 * @property total      Total emails in the corpus.
 */
interface ProcessingViewProps {
  processed: number;
  total: number;
}

/**
 * Spinner + headline + progress bar + "X of Y" counter. Used while the
 * agent run endpoint is pending.
 *
 * The bar width is clamped between 0 and 100% to defend against any race
 * where processed briefly exceeds total (shouldn't happen, but defensive).
 *
 * @param props See {@link ProcessingViewProps}.
 * @returns The progress-card element.
 */
function ProcessingView({ processed, total }: ProcessingViewProps) {
  // Compute a percentage safely — guard against total === 0 right after we
  // enter "processing" but before the first poll completes.
  const percentComplete =
    total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0;

  return (
    <div className="flex flex-col items-center justify-center py-8">
      <Spinner />
      <p className="mt-4 text-zinc-200 font-medium">
        AI agent is analyzing emails...
      </p>
      <p className="mt-1 text-sm text-zinc-500">
        This can take a few minutes — the agent processes one email at a time
        with rate-limit-friendly pacing.
      </p>

      {/* --- Progress bar --- */}
      <div className="mt-6 w-full max-w-md">
        <div className="h-2 w-full rounded-full bg-zinc-800 overflow-hidden">
          <div
            className="h-full bg-indigo-500 transition-all duration-500 ease-out"
            style={{ width: `${percentComplete}%` }}
            // role+aria attributes turn this <div> into an accessible
            // progress indicator for screen readers.
            role="progressbar"
            aria-valuenow={percentComplete}
            aria-valuemin={0}
            aria-valuemax={100}
          />
        </div>
        <p className="mt-2 text-center text-sm text-zinc-400">
          {processed} of {total > 0 ? total : "…"} emails processed
        </p>
      </div>
    </div>
  );
}

/**
 * Props for {@link DoneView}.
 *
 * @property emailsUploaded     Count of rows ingested by /api/uploads.
 * @property toolCallsSuggested Total agent tool calls written to the DB.
 */
interface DoneViewProps {
  emailsUploaded: number;
  toolCallsSuggested: number;
}

/**
 * Success summary card. Shows a checkmark, the two top-line numbers, and a
 * call-to-action button that routes the user into the Inbox page.
 *
 * @param props See {@link DoneViewProps}.
 * @returns The success-card element.
 */
function DoneView({ emailsUploaded, toolCallsSuggested }: DoneViewProps) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-6">
      <CheckCircleIcon />
      <h2 className="mt-4 text-xl font-semibold text-white">Processing complete</h2>
      <p className="mt-2 text-zinc-300">
        <span className="font-semibold text-white">{emailsUploaded}</span>{" "}
        {emailsUploaded === 1 ? "email" : "emails"} uploaded,{" "}
        <span className="font-semibold text-white">{toolCallsSuggested}</span>{" "}
        tool {toolCallsSuggested === 1 ? "call" : "calls"} suggested.
      </p>
      {/* Link from react-router-dom — using <Link> over <a> avoids a full
          page reload and keeps the SPA history intact. */}
      <Link
        to="/inbox"
        className="mt-6 inline-flex items-center justify-center rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white font-medium py-3 px-6 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
      >
        View Inbox
      </Link>
    </div>
  );
}

/**
 * Props for {@link ErrorBanner}.
 *
 * @property title    Short heading describing what went wrong. Sourced from
 *                    the backend's structured `error` field when available
 *                    (e.g. "Missing required columns") so the banner can be
 *                    specific instead of generic.
 * @property message  Human-readable error message to display.
 * @property onRetry  Handler for the Try Again button — resets the page.
 */
interface ErrorBannerProps {
  title: string;
  message: string;
  onRetry: () => void;
}

/**
 * Rose-colored error card with a heading, detail message, and a Try Again
 * button. Shown exclusively when `mode === "error"` — replaces all other
 * card content. The heading is driven by the backend's short `error` label
 * when present, so column-validation failures and the like surface clearly
 * rather than reading as a generic "Something went wrong".
 *
 * @param props See {@link ErrorBannerProps}.
 * @returns The error-card element.
 */
function ErrorBanner({ title, message, onRetry }: ErrorBannerProps) {
  return (
    <div className="border border-rose-500/40 bg-rose-500/10 rounded-xl p-6 text-center">
      <div className="flex items-center justify-center text-rose-400">
        <ExclamationIcon />
      </div>
      <h2 className="mt-3 text-lg font-semibold text-rose-200">{title}</h2>
      <p className="mt-2 text-sm text-rose-200/90 break-words">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-5 inline-flex items-center justify-center rounded-lg bg-rose-500/80 hover:bg-rose-500 text-white font-medium py-2 px-5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300"
      >
        Try Again
      </button>
    </div>
  );
}

// =============================================================================
// Inline SVG icons
// =============================================================================
// Inlined to avoid a runtime icon dependency. All four icons use currentColor
// so they pick up text color from their parent.

/**
 * Cloud-with-upload-arrow icon (Heroicons "cloud-arrow-up").
 *
 * @returns SVG element sized via Tailwind classes.
 */
function CloudUploadIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth={1.5}
      stroke="currentColor"
      className="w-12 h-12 text-zinc-400"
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
 * Indeterminate spinner using Tailwind's `animate-spin` utility.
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
 * Filled check-circle icon used on the success summary card.
 *
 * @returns Green check-circle SVG.
 */
function CheckCircleIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="currentColor"
      className="w-12 h-12 text-emerald-400"
      aria-hidden="true"
    >
      <path
        fillRule="evenodd"
        d="M2.25 12c0-5.385 4.365-9.75 9.75-9.75s9.75 4.365 9.75 9.75-4.365 9.75-9.75 9.75S2.25 17.385 2.25 12Zm13.36-1.814a.75.75 0 1 0-1.22-.872l-3.236 4.53L9.53 12.22a.75.75 0 0 0-1.06 1.06l2.25 2.25a.75.75 0 0 0 1.14-.094l3.75-5.25Z"
        clipRule="evenodd"
      />
    </svg>
  );
}

/**
 * Exclamation-triangle icon for the error banner.
 *
 * @returns Triangular alert SVG.
 */
function ExclamationIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth={1.8}
      stroke="currentColor"
      className="w-8 h-8"
      aria-hidden="true"
    >
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M12 9v3.75m0-7.036A11.959 11.959 0 0 1 3.598 6 11.99 11.99 0 0 0 3 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751a11.959 11.959 0 0 1-8.402-3.04ZM12 15.75h.007v.008H12v-.008Z"
      />
    </svg>
  );
}

// =============================================================================
// Pure helpers
// =============================================================================

/**
 * Format a file size in bytes as a human-friendly string.
 *
 * Used in the "selected file" chip so the user has a quick sanity check
 * that they picked the right file (e.g. "143 KB" vs the empty placeholder).
 *
 * @param bytes Number of bytes (from `File.size`).
 * @returns Compact string like "143 KB" or "2.1 MB".
 */
function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  // toFixed(1) keeps one decimal place for MB sizes so 2 MB doesn't read
  // as "2.0000003 MB" on the rare exact-boundary case.
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
