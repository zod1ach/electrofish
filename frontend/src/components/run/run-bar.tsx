/**
 * The run bar and the run's name / notes fields.
 *
 * `RunBar` is the footer of the setup card: one line, never wrapping. Status on
 * the left (a dot plus "Ready" / "Running 3 of 9" / "Finished in 8.2 s" / the
 * reason the form cannot run yet / the error), a thin quiet progress bar for
 * batches, and the actions on the right: **Run** (primary) and, while a run is
 * live, **Cancel**.
 *
 * `RunDetails` holds the run name and notes. Both are editable in review mode
 * too (the builder debounces a PATCH); notes autosave the same way.
 *
 * While a single run is live the timer is joined by an honest estimate computed
 * from what comparable runs on *this machine* actually took, rather than a
 * hard-coded "about 30 seconds".
 *
 * Cancellation is cooperative on the backend, so Cancel reads "Stopping…" until
 * the status actually becomes `cancelled`: a single calculation already inside
 * numpy finishes first, and pretending otherwise would be a lie.
 */

import { useEffect, useState } from "react";
import { AlertCircle, Play, Square } from "lucide-react";
import { cn } from "@/lib/utils";
import type { RunStatus } from "@/types/runs";

export type RunBarStatus = RunStatus | "idle";

/* ── Durations ── */

/** "8.2 s", "1 min 05 s". */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const total = Math.floor(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m === 0) return `${(ms / 1000).toFixed(1)} s`;
  return `${m} min ${String(s).padStart(2, "0")} s`;
}

/** Rounded for an estimate — "28 s", "2 min 10 s". Never a false decimal. */
export function formatEstimate(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`;
}

/** "5 Oct 2026, 14:03" — when a stored run finished. */
function formatFinished(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    tick();
    const id = setInterval(tick, 200);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

/* ── Status ── */

export type StatusTone = "idle" | "ready" | "busy" | "queued" | "good" | "alert" | "muted";
type Tone = StatusTone;

const DOT: Record<Tone, string> = {
  idle: "bg-ink-3",
  ready: "bg-good",
  busy: "bg-info animate-pulse",
  queued: "bg-caution animate-pulse",
  good: "bg-good",
  alert: "bg-alert",
  muted: "bg-ink-3",
};

/** The dot used wherever a run status is shown. */
export function StatusDot({ tone, className }: { tone: Tone; className?: string }) {
  return <span aria-hidden className={cn("inline-block h-2 w-2 shrink-0 rounded-full", DOT[tone], className)} />;
}

/** Map a run status to the dot tone. */
export function statusTone(status: RunBarStatus): Tone {
  switch (status) {
    case "queued":
      return "queued";
    case "running":
      return "busy";
    case "done":
      return "good";
    case "error":
      return "alert";
    case "cancelled":
      return "muted";
    default:
      return "idle";
  }
}

/* ── Bar ── */

export interface RunBarProps {
  mode: "edit" | "review";
  status: RunBarStatus;
  progressDone?: number;
  progressTotal?: number;
  /** Epoch ms the current execution started; drives the live timer. */
  startedAt: number | null;
  durationMs?: number | null;
  /** ISO time the run reached a terminal state; shown quietly after the status. */
  finishedAt?: string | null;
  /**
   * Median duration of previous finished runs with the same endpoint and grid
   * size, in ms. Null when there is no comparable run to learn from — in which
   * case nothing is claimed.
   */
  estimateMs?: number | null;
  /** Batches report per-item progress instead of an estimate. */
  isBatch?: boolean;
  /** The backend's message for a failed run. */
  errorMessage?: string | null;
  canRun: boolean;
  firstProblem: string | null;
  busy?: boolean;
  onRun: () => void;
  /** Asks the backend to cancel. Absent when there is no run to stop. */
  onStop?: () => void;
  /** True between pressing Cancel and the run reaching a terminal state. */
  stopping?: boolean;
  className?: string;
}

export function RunBar({
  mode,
  status,
  progressDone,
  progressTotal,
  startedAt,
  durationMs,
  finishedAt = null,
  estimateMs = null,
  isBatch = false,
  errorMessage = null,
  canRun,
  firstProblem,
  busy = false,
  onRun,
  onStop,
  stopping = false,
  className,
}: RunBarProps) {
  const active = status === "running" || status === "queued";
  const now = useNow(active && startedAt !== null);
  const disabled = busy || active || !canRun;
  const reason = busy
    ? "Sending the request…"
    : active
      ? "A run is already in progress"
      : !canRun
        ? firstProblem
        : null;

  const total = progressTotal ?? 0;
  const done = progressDone ?? 0;
  const showProgress = active && isBatch && total > 0;
  const progressPct = showProgress ? Math.round((done / total) * 100) : 0;
  const elapsed = active && startedAt ? formatDuration(Math.max(0, now - startedAt)) : null;
  const showEstimate = active && !isBatch && estimateMs != null && estimateMs > 0;

  /* One line of status, most urgent first. */
  let tone: Tone;
  let text: string;
  let textClass = "text-ink";
  if (busy) {
    tone = "busy";
    text = "Starting…";
  } else if (active && stopping) {
    tone = "queued";
    text = "Stopping…";
  } else if (status === "queued") {
    tone = "queued";
    text = "Queued";
  } else if (status === "running") {
    tone = "busy";
    text = isBatch && total > 0 ? `Running ${done} of ${total}` : "Running";
  } else if (mode === "edit" && !canRun) {
    tone = "idle";
    text = firstProblem ?? "Not ready";
    textClass = "text-ink-2";
  } else if (status === "done") {
    tone = "good";
    text = durationMs != null ? `Finished in ${formatDuration(durationMs)}` : "Finished";
  } else if (status === "error") {
    tone = "alert";
    text = `Failed: ${errorMessage ?? "unknown error"}`;
    textClass = "text-alert";
  } else if (status === "cancelled") {
    tone = "muted";
    text = isBatch && done > 0 ? `Stopped, ${done} of ${total} kept` : "Stopped";
    textClass = "text-ink-2";
  } else {
    tone = "ready";
    text = "Ready";
  }

  const terminal = status === "done" || status === "error" || status === "cancelled";
  const showFinished = terminal && !(mode === "edit" && !canRun) && !busy;
  const meta = [
    elapsed,
    showEstimate ? `Usually about ${formatEstimate(estimateMs as number)} at this mesh` : null,
    showFinished ? formatFinished(finishedAt) : null,
  ]
    .filter(Boolean)
    .join("; ");

  return (
    <div className={cn("flex h-14 min-w-0 items-center gap-4 px-4", className)}>
      <div role="status" className="flex min-w-0 flex-1 items-center gap-2.5">
        <StatusDot tone={tone} />
        <span
          className={cn("min-w-0 truncate text-body", textClass)}
          title={text}
          data-tip="The state of this run: ready, running, finished, stopped or the reason it cannot run yet."
        >
          {text}
        </span>
        {showProgress && (
          <span
            aria-hidden
            className="h-1 w-32 shrink-0 overflow-hidden rounded-full bg-raised"
          >
            <span
              className="block h-full rounded-full bg-ink-2 transition-[width] duration-300 ease-out"
              style={{ width: `${progressPct}%` }}
            />
          </span>
        )}
        {meta && (
          <span className="ui-num shrink-0 whitespace-nowrap text-meta text-ink-3">{meta}</span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {active && onStop && (
          <button
            type="button"
            onClick={onStop}
            disabled={stopping}
            data-tip="Stop the run. A calculation already under way finishes first, and a batch keeps the items it has done."
            className="ui-btn ui-btn-secondary"
          >
            <Square className="h-3.5 w-3.5 fill-current" />
            {stopping ? "Stopping…" : "Cancel"}
          </button>
        )}
        {mode === "edit" && (
          <button
            type="button"
            onClick={onRun}
            disabled={disabled}
            data-tip={
              reason
                ? `Cannot run yet. ${reason}`
                : "Run the analysis with these settings. Progress shows here and the results appear below."
            }
            data-tour="run-button"
            className="ui-btn ui-btn-primary min-w-[5.5rem]"
          >
            <Play className="h-4 w-4 fill-current" />
            Run
          </button>
        )}
      </div>
    </div>
  );
}

/* ── Name and notes ── */

/** Backend cap. Typing past it is clipped rather than rejected. */
export const NOTES_MAX = 5000;

export interface RunDetailsProps {
  name: string;
  onNameChange: (name: string) => void;
  /** Free-text notes stored on the run. */
  notes: string;
  onNotesChange: (notes: string) => void;
  /** True while a debounced name/notes PATCH is in flight. */
  savingMeta?: boolean;
  /** Message from a failed name/notes PATCH — already human-readable. */
  metaError?: string | null;
  mode: "edit" | "review";
  /** Name and notes side by side (container ≥ 720 px). */
  sideBySide?: boolean;
}

export function RunDetails({
  name,
  onNameChange,
  notes,
  onNotesChange,
  savingMeta = false,
  metaError = null,
  mode,
  sideBySide = true,
}: RunDetailsProps) {
  return (
    <div
      className={cn(
        "grid min-w-0 items-start gap-x-6 gap-y-4",
        sideBySide ? "grid-cols-[minmax(0,2fr)_minmax(0,3fr)]" : "grid-cols-1",
      )}
    >
      <div className="ui-field">
        <label htmlFor="run-name" className="ui-label" title="Run name">
          Run name
        </label>
        <input
          id="run-name"
          type="text"
          value={name}
          maxLength={200}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder="Named from the input and analysis"
          title={name || undefined}
          data-tip="The name this run is listed under in the Runs folder. Leave it blank to name it from the input and analysis."
          className="ui-input"
        />
        {mode === "review" && (
          <span className={cn("ui-help", name.trim() === "" && "text-caution")}>
            {name.trim() === ""
              ? "A run needs a name. A blank name is not saved."
              : "Renaming saves automatically."}
          </span>
        )}
      </div>

      <div className="ui-field">
        <div className="flex min-w-0 items-center justify-between gap-3">
          <label htmlFor="run-notes" className="ui-label min-w-0" title="Notes">
            Notes
          </label>
          <span className="ui-num shrink-0 whitespace-nowrap text-meta text-ink-3">
            {savingMeta ? "Saving…" : `${notes.length} / ${NOTES_MAX}`}
          </span>
        </div>
        <textarea
          id="run-notes"
          rows={1}
          value={notes}
          maxLength={NOTES_MAX}
          onChange={(e) => onNotesChange(e.target.value)}
          placeholder="What this run is for, what to look at, what was odd about it"
          data-tip="Free notes kept with the run. They save automatically and appear in its report."
          className="ui-input block h-auto min-h-8 resize-y py-[5px]"
        />
      </div>

      {metaError && (
        <p className="col-span-full flex items-center gap-1.5 text-meta text-alert">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          {metaError}
        </p>
      )}
    </div>
  );
}
