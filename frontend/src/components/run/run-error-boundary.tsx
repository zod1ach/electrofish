/**
 * Error boundary for the run output.
 *
 * A plot card is the most likely thing in this app to throw during render: it
 * takes whatever shape the backend stored months ago and hands it to D3.
 * Without a boundary, one bad `z` row would blank the entire window and the
 * only way back would be a reload, losing the run the user was reading.
 *
 * Two levels are wrapped:
 *  - every card in the gallery, so a single broken plot leaves its siblings up;
 *  - the whole output area, as a backstop for the tabs, tables and tools.
 *
 * "Copy details" puts the message, the component stack and the run id on the
 * clipboard — the three things needed to reproduce it from a bug report.
 *
 * Boundaries only catch errors thrown *while rendering*. A rejected promise in
 * an event handler still has to be caught where it happens (the plot tabs do).
 */

import { Component, useCallback, useState, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle, Check, Copy, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";

/* ── Copy button ── */

function CopyDetailsButton({ details }: { details: string }) {
  const [copied, setCopied] = useState(false);

  const copy = useCallback(() => {
    const done = () => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    };
    // `navigator.clipboard` is missing on a non-secure origin; the textarea
    // fallback keeps the button honest in the packaged app too.
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(details).then(done).catch(() => fallback(details, done));
    } else {
      fallback(details, done);
    }
  }, [details]);

  return (
    <button
      type="button"
      onClick={copy}
      className="ui-btn ui-btn-ghost ui-btn-sm"
      data-tip="Copy the technical details of this error, to send with a bug report."
    >
      {copied ? <Check className="h-3.5 w-3.5 text-good" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? "Copied" : "Copy details"}
    </button>
  );
}

function fallback(text: string, done: () => void): void {
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
    done();
  } catch {
    /* Clipboard denied — the details are still visible in the panel. */
  }
}

/* ── Panel ── */

function ErrorPanel({
  label,
  message,
  details,
  onRetry,
  compact,
}: {
  label: string;
  message: string;
  details: string;
  onRetry: () => void;
  compact: boolean;
}) {
  return (
    <div
      role="alert"
      className={cn(
        "min-w-0 space-y-3 rounded-lg border border-alert/40 bg-alert/[0.05]",
        compact ? "p-3" : "p-4",
      )}
    >
      <div className="flex min-w-0 items-start gap-3">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-alert" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-heading text-ink">{label} could not be drawn</p>
          <p className="break-words text-body text-alert">{message}</p>
        </div>
      </div>

      <div className="-ml-2.5 flex items-center gap-1">
        <button
          type="button"
          onClick={onRetry}
          className="ui-btn ui-btn-ghost ui-btn-sm"
          data-tip="Draw this part again. Use it after a passing problem."
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Try again
        </button>
        <CopyDetailsButton details={details} />
      </div>
    </div>
  );
}

/* ── Boundary ── */

export interface RunErrorBoundaryProps {
  children: ReactNode;
  /** What failed, e.g. a plot key or "Run output". */
  label?: string;
  /** Included in the copied details so a report identifies the run. */
  runId?: string | null;
  /** Changing this remounts the subtree and clears a caught error. */
  resetKey?: string | number | null;
  /** Tighter padding for a card-sized boundary. */
  compact?: boolean;
  /** Told when the subtree fails, e.g. to show elsewhere what it was showing. */
  onError?: () => void;
}

interface RunErrorBoundaryState {
  error: Error | null;
  stack: string | null;
  /** Bumped by "Try again" to force a fresh mount of the children. */
  attempt: number;
  /** The `resetKey` the current error belongs to. */
  seenKey: string | number | null;
}

export class RunErrorBoundary extends Component<RunErrorBoundaryProps, RunErrorBoundaryState> {
  state: RunErrorBoundaryState = { error: null, stack: null, attempt: 0, seenKey: null };

  static getDerivedStateFromError(error: Error): Partial<RunErrorBoundaryState> {
    return { error };
  }

  static getDerivedStateFromProps(
    props: RunErrorBoundaryProps,
    state: RunErrorBoundaryState,
  ): Partial<RunErrorBoundaryState> | null {
    const key = props.resetKey ?? null;
    if (state.error && state.seenKey !== null && state.seenKey !== key) {
      // A different run / plot is being shown: give it a clean slate.
      return { error: null, stack: null, seenKey: key };
    }
    if (!state.error && state.seenKey !== key) return { seenKey: key };
    return null;
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.setState({ stack: info.componentStack ?? null, seenKey: this.props.resetKey ?? null });
    this.props.onError?.();
    // Still worth a console entry: the Electron build ships devtools.
    console.error("[run] render failed", error, info.componentStack);
  }

  private retry = () => {
    this.setState((prev) => ({ error: null, stack: null, attempt: prev.attempt + 1 }));
  };

  render(): ReactNode {
    const { children, label = "This view", runId = null, compact = false } = this.props;
    const { error, stack, attempt } = this.state;

    if (!error) return <div key={attempt}>{children}</div>;

    const message = error.message || String(error);
    const details = [
      `ElectroFISH — render error`,
      `where: ${label}`,
      runId ? `run: ${runId}` : null,
      `when: ${new Date().toISOString()}`,
      ``,
      `${error.name}: ${message}`,
      error.stack ?? "",
      ``,
      `component stack:${stack ?? " (not captured)"}`,
    ]
      .filter((line) => line !== null)
      .join("\n");

    return (
      <ErrorPanel
        label={label}
        message={message}
        details={details}
        onRetry={this.retry}
        compact={compact}
      />
    );
  }
}
