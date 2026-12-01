/**
 * Output area — the four tabs (Plots · Results · File info · Log; basic mode
 * shows the first two). Always
 * rendered; before the first run it is a calm empty state rather than an
 * animation. A failed or stopped run is reported once, in the run bar above
 * (the full error is in the Log, which a failure opens automatically), not
 * again in a banner here.
 *
 * The tab row is sticky so the tabs stay reachable from the bottom of a long
 * plot gallery, and carries the name of the run whose output is shown (after
 * Edit as new the form and the output can belong to different runs) and, for
 * a finished run, Report: the whole run as one document to save or print.
 */

import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { Waves } from "lucide-react";
import { StatusDot, formatDuration, statusTone } from "@/components/run/run-bar";
import { RunPlotsTab } from "@/components/run/run-plots-tab";
import { RunResultsTab } from "@/components/run/run-results-tab";
import { RunFileInfoTab } from "@/components/run/run-file-info-tab";
import { RunLogTab } from "@/components/run/run-log-tab";
import { RunErrorBoundary } from "@/components/run/run-error-boundary";
import { RunReportButton } from "@/components/run/run-report";
import type { LogEntry, Run, RunItem } from "@/types/runs";
import { useAdvanced } from "@/lib/project-mode";
import { basicPlotKeys } from "@/lib/basic-plots";

const TABS = [
  { id: "plots", label: "Plots", tip: "Show the run's plots, with tools to zoom, read values, slice and export." },
  { id: "results", label: "Results", tip: "Show the run's numbers: peak fields, distances to levels and other results, in tables." },
  { id: "file", label: "File info", tip: "Show the input file's parameters and the options this run used." },
  { id: "log", label: "Log", tip: "Show the messages the run wrote while it worked, including any warnings or errors." },
] as const;

type TabId = (typeof TABS)[number]["id"];

/** The tabs basic mode shows; File info and Log are advanced. */
const BASIC_TABS: readonly TabId[] = ["plots", "results"];

export interface RunOutputProps {
  run: Run | null;
  items: RunItem[];
  log: LogEntry[];
  projectId: string;
  getFileData: (projectId: string, fileId: string) => Promise<Record<string, unknown> | null>;
  /** Epoch ms the current execution started, for the live elapsed reading. */
  startedAt: number | null;
  /**
   * Name the run in the tab row. Off in review mode, where the summary line
   * above already says which run this is; on while editing, when the form and
   * the output can belong to different runs.
   */
  showRunName?: boolean;
  /** Opens a run created from this one (the route explorer's cross-sections). */
  onOpenRun?: (run: Run) => void;
  /** Runs the shown setup again as a new run (review mode only). */
  onRerun?: () => void;
  rerunDisabled?: boolean;
}

export function RunOutput({
  run,
  items,
  log,
  projectId,
  getFileData,
  startedAt,
  showRunName = true,
  onOpenRun,
  onRerun,
  rerunDisabled,
}: RunOutputProps) {
  const [chosenTab, setTab] = useState<TabId>("plots");
  const advanced = useAdvanced();
  const tabs: readonly (typeof TABS)[number][] = advanced ? TABS : TABS.filter((t) => BASIC_TABS.includes(t.id));
  // A tab hidden by the mode (or the Log a failure opens, in basic mode) falls back to Plots.
  const tab: TabId = tabs.some((t) => t.id === chosenTab) ? chosenTab : "plots";
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // A new run always opens on Plots …
  useEffect(() => {
    if (!run) return;
    setTab(run.status === "error" ? "log" : "plots");
  // Keyed on the run id alone on purpose: `run` is replaced on every poll
  // tick, and re-running this would drag the user back to Plots mid-run.
  }, [run?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // … and jumps to the Log as soon as it fails.
  useEffect(() => {
    if (run?.status === "error") setTab("log");
  }, [run?.status]);

  const onTabKeyDown = (e: React.KeyboardEvent, index: number) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = (index + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length;
    setTab(tabs[next].id);
    tabRefs.current[next]?.focus();
  };

  if (!run) {
    return (
      <section
        aria-label="Run output"
        className="flex min-h-[15rem] flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-rule px-6 py-10 text-center"
      >
        <Waves className="mb-1 h-5 w-5 text-ink-3" aria-hidden />
        <p className="text-body text-ink-2">Choose an input and an analysis, then run.</p>
        <p className="ui-help max-w-[48ch]">Plots, results, the input used and the log appear here.</p>
      </section>
    );
  }

  const isBatch = run.input_kind === "batch";
  /* The badge counts the plots on show: basic mode keeps to the standard ones. */
  const basicKeys = advanced ? null : basicPlotKeys(run.analysis, run.plots);
  const plotCount = isBatch ? 0 : (basicKeys ?? Object.keys(run.plots ?? {})).length;
  const counts: Partial<Record<TabId, number>> = {
    plots: plotCount || undefined,
    results: isBatch && items.length > 0 ? items.length : undefined,
    log: (run.events?.length ?? 0) + log.length || undefined,
  };

  // Advances with each 1 s poll while the run is live.
  const elapsed =
    run.duration_ms != null
      ? formatDuration(run.duration_ms)
      : startedAt
        ? formatDuration(Date.now() - startedAt)
        : null;

  return (
    <motion.section
      aria-label="Run output"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.16, ease: "easeOut" }}
      className="min-w-0 space-y-4"
    >
      {/* Tab row */}
      <div className="sticky top-0 z-20 bg-abyss">
        <div className="flex min-w-0 items-end gap-6 border-b border-rule">
          <div role="tablist" aria-label="Run output" data-tour="run-tabs" className="flex shrink-0 items-end gap-5">
            {tabs.map((t, i) => {
              const count = counts[t.id];
              return (
                <button
                  key={t.id}
                  ref={(el) => {
                    tabRefs.current[i] = el;
                  }}
                  role="tab"
                  id={`run-tab-${t.id}`}
                  aria-selected={tab === t.id}
                  aria-controls={`run-panel-${t.id}`}
                  tabIndex={tab === t.id ? 0 : -1}
                  onClick={() => setTab(t.id)}
                  onKeyDown={(e) => onTabKeyDown(e, i)}
                  data-tip={t.tip}
                  className="ui-tab inline-flex items-center gap-1.5"
                >
                  {t.label}
                  {count !== undefined && <span className="ui-chip ui-num">{count}</span>}
                </button>
              );
            })}
          </div>

          <div className="ml-auto flex h-9 min-w-0 items-center gap-3">
            {showRunName && (
              <div className="flex min-w-0 items-center gap-2">
                <StatusDot tone={statusTone(run.status)} />
                <span
                  className="ui-truncate text-label text-ink-2"
                  title={run.name}
                  data-tip="The run shown below. The dot shows its state and the time is how long it took."
                >
                  {run.name}
                </span>
                {elapsed && (
                  <span className="ui-num shrink-0 whitespace-nowrap text-meta text-ink-3">
                    {elapsed}
                  </span>
                )}
              </div>
            )}
            {advanced && <RunReportButton run={run} items={items} projectId={projectId} />}
          </div>
        </div>
      </div>

      {/* Panels.
       *
       * One boundary around the whole output area, under the per-card
       * ones inside the Plots tab. A table or a tool panel that throws
       * leaves the tab row and the Log reachable instead of blanking the
       * window. `resetKey` clears a caught error when the user moves to another
       * tab or another run. */}
      <div
        role="tabpanel"
        id={`run-panel-${tab}`}
        aria-labelledby={`run-tab-${tab}`}
        className="min-w-0"
      >
        <RunErrorBoundary
          label={`The ${TABS.find((t) => t.id === tab)?.label.toLowerCase() ?? "output"} tab`}
          runId={run.id}
          resetKey={`${run.id}/${tab}`}
        >
          {tab === "plots" && (
            <RunPlotsTab
              run={run}
              projectId={projectId}
              getFileData={getFileData}
              items={items}
              onOpenRun={onOpenRun}
              onRerun={onRerun}
              rerunDisabled={rerunDisabled}
            />
          )}
          {tab === "results" && <RunResultsTab run={run} items={items} />}
          {tab === "file" && <RunFileInfoTab run={run} />}
          {tab === "log" && <RunLogTab entries={log} events={run.events} />}
        </RunErrorBoundary>
      </div>
    </motion.section>
  );
}
