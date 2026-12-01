/**
 * Log tab — chronological `HH:MM:SS  level  message` lines in mono. Timestamps
 * in `ink-3`, levels coloured with the status tokens; server events read in
 * `ink`, the client's own commentary in `ink-2`.
 *
 * Two sources, merged by timestamp:
 *
 *  - **Stored events** (`run.events`, rebuilt server-side from the run's
 *    own columns: queued/started, one line per batch item, then exactly one
 *    terminal line). These are the whole log of a run opened a week later, and
 *    they are the authoritative account of what the backend did.
 *  - **Client entries**, the running commentary the builder writes while a run
 *    is live: the POST it sent, the payload size, polling warnings. These exist
 *    only in the session that started the run.
 *
 * While a run is live both are present and interleave; in review mode only the
 * stored ones remain.
 *
 * `event.at` may be null (a stage with no recorded time). Those lines keep
 * their position in the emitted order rather than being dropped or floated.
 */

import { useEffect, useMemo, useRef } from "react";
import { cn } from "@/lib/utils";
import { RunEmpty } from "@/components/run/run-section";
import type { LogEntry, LogLevel, RunEvent } from "@/types/runs";

/** One rendered line, whatever it came from. */
interface LogRow {
  key: string;
  at: string | null;
  level: LogLevel;
  message: string;
  /** Event kind for a stored row; null for a client line. */
  kind: string | null;
  /** Sort position; stored rows keep their emitted order when `at` is null. */
  order: number;
}

function clockOf(iso: string | null): string {
  if (!iso) return "--:--:--";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  return date.toTimeString().slice(0, 8);
}

function timeValue(iso: string | null): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Merge the two sources into one ordered list.
 *
 * Rows with a timestamp sort by it; a row without one inherits the timestamp of
 * the stored row before it, so `queued` never jumps past `started` just because
 * the backend had no `created_at` to hand.
 */
export function mergeLogRows(entries: LogEntry[], events: RunEvent[]): LogRow[] {
  const rows: LogRow[] = [];

  let inherited: number | null = null;
  events.forEach((event, i) => {
    const ms = timeValue(event.at);
    if (ms !== null) inherited = ms;
    rows.push({
      key: `event-${i}`,
      at: event.at,
      level: event.level,
      message: event.text,
      kind: event.kind,
      order: inherited ?? 0,
    });
  });

  entries.forEach((entry, i) => {
    rows.push({
      key: `client-${i}`,
      at: entry.at,
      level: entry.level,
      message: entry.message,
      kind: null,
      order: timeValue(entry.at) ?? Number.MAX_SAFE_INTEGER,
    });
  });

  // A stable sort keeps same-millisecond rows in source order: stored rows were
  // pushed first, so the backend's account of a moment reads before the
  // client's commentary on it.
  return rows.sort((a, b) => a.order - b.order);
}

export interface RunLogTabProps {
  /** Client-side entries written by the builder while the page is open. */
  entries: LogEntry[];
  /** Server-rebuilt events from `GET /runs/{id}`. */
  events?: RunEvent[] | null;
}

const LEVEL_LABEL: Record<LogLevel, string> = { info: "Info", warn: "Warn", error: "Error" };

const LEVEL_CLASS: Record<LogLevel, string> = {
  info: "text-ink-3",
  warn: "text-caution",
  error: "text-alert",
};

const MESSAGE_CLASS: Record<LogLevel, string> = {
  info: "text-ink-2",
  warn: "text-caution",
  error: "text-alert",
};

export function RunLogTab({ entries, events }: RunLogTabProps) {
  const scrollRef = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => mergeLogRows(entries, events ?? []), [entries, events]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [rows.length]);

  if (rows.length === 0) {
    return <RunEmpty>Nothing logged yet.</RunEmpty>;
  }

  return (
    <div
      ref={scrollRef}
      role="log"
      aria-live="polite"
      className="ui-well max-h-[32rem] min-w-0 overflow-y-auto overflow-x-hidden py-2 font-mono text-label"
    >
      {rows.map((row) => (
        <div
          key={row.key}
          className="grid min-w-0 grid-cols-[4.5rem_3rem_minmax(0,1fr)] gap-x-3 px-4 py-0.5 hover:bg-raised/40"
        >
          <span className="tabular-nums text-ink-3">{clockOf(row.at)}</span>
          <span className={LEVEL_CLASS[row.level] ?? "text-ink-3"}>{LEVEL_LABEL[row.level] ?? row.level}</span>
          <span
            className={cn(
              "min-w-0 whitespace-pre-wrap break-words",
              row.level === "info" && row.kind ? "text-ink" : MESSAGE_CLASS[row.level] ?? "text-ink-2",
            )}
            data-tip={
              row.kind
                ? `Recorded by the server with the run (event: ${row.kind}).`
                : "Recorded in this window during this session. It is not stored with the run."
            }
          >
            {row.message}
          </span>
        </div>
      ))}
    </div>
  );
}
