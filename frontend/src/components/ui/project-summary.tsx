import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Download, RotateCw, X } from "lucide-react";
import { Select } from "@/components/ui/select";
import { downloadCsv } from "@/lib/plot-ops";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";
import {
  analysesPresent,
  headlineColumns,
  headlines,
  meshLabel,
  rowTime,
  sortRuns,
  statusLabel,
  summaryAnalysisLabel,
  summaryCsv,
  summaryCsvName,
  type SortDir,
  type SummaryRun,
  type SummarySortKey,
} from "@/lib/project-summary";
import { deleteKey } from "@/lib/pending-deletes";
import { listRunSummaries } from "@/lib/runs";
import type { RunStatus, RunSummary } from "@/types/runs";
import { cn } from "@/lib/utils";

/**
 * The project summary: every run in one sortable table with its headline
 * numbers. With "All analyses" the numbers share one Results column; filtered
 * to one analysis they get a sortable column each. A row opens its run.
 */

interface ProjectSummaryProps {
  projectId: string;
  projectName: string;
  /** The workspace's run list: the table reloads when a run is added, renamed or finishes. */
  runs: readonly RunSummary[];
  /** Keys hidden by deletes still waiting to be sent. */
  hidden: ReadonlySet<string>;
  onOpenRun: (run: RunSummary) => void;
  onClose: () => void;
}

const DOT: Record<RunStatus, string> = {
  queued: "bg-ink-3",
  running: "bg-caution animate-pulse",
  done: "bg-good",
  error: "bg-alert",
  cancelled: "bg-ink-3",
};

/** SQLite's naive `datetime('now')` is UTC. */
function parseTime(iso: string): number {
  const normalised = /[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso.replace(" ", "T")}Z`;
  return Date.parse(normalised);
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = parseTime(iso);
  if (!Number.isFinite(t)) return "";
  return new Date(t).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

interface Column {
  key: SummarySortKey;
  label: string;
  unit?: string;
  numeric?: boolean;
  sortable?: boolean;
}

export function ProjectSummary({ projectId, projectName, runs, hidden, onOpenRun, onClose }: ProjectSummaryProps) {
  const [rows, setRows] = useState<SummaryRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState("all");
  const [sortKey, setSortKey] = useState<SummarySortKey>("finished");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  const load = useCallback(async () => {
    try {
      setRows(await listRunSummaries(projectId));
      setError(null);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "The runs could not be loaded.");
    }
  }, [projectId]);

  /* Reload when the run list changes shape: a run added, renamed, or moving on. */
  const signature = runs.map((r) => `${r.id}:${r.status}:${r.progress_done}:${r.name}`).join("|");
  useEffect(() => {
    void load();
  }, [load, signature]);

  const visible = useMemo(
    () => (rows ?? []).filter((r) => !hidden.has(deleteKey.run(r.id))),
    [rows, hidden],
  );
  const choices = useMemo(() => analysesPresent(visible), [visible]);
  /* A filter whose analysis has no runs left falls back to all. */
  const activeAnalysis = analysis !== "all" && choices.some((c) => c.value === analysis) ? analysis : "all";
  const filtered = useMemo(
    () => (activeAnalysis === "all" ? visible : visible.filter((r) => r.analysis === activeAnalysis)),
    [visible, activeAnalysis],
  );
  /* Headline units and values follow the viewer's units. */
  const prefs = useUnitPrefs();
  const numberColumns = useMemo(
    () => (activeAnalysis === "all" ? [] : headlineColumns(filtered)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- prefs: the column units follow the viewer's units
    [activeAnalysis, filtered, prefs],
  );
  /* A sort on a number column that is no longer shown goes back to the date. */
  const fixed = ["name", "input", "analysis", "status", "finished", "mesh"];
  const effectiveSort: SummarySortKey =
    fixed.includes(sortKey) || numberColumns.some((c) => c.key === sortKey) ? sortKey : "finished";
  const sorted = useMemo(() => sortRuns(filtered, effectiveSort, sortDir), [filtered, effectiveSort, sortDir]);

  const showMesh = filtered.some((r) => meshLabel(r));
  const columns: Column[] = [
    { key: "name", label: "Run", sortable: true },
    { key: "input", label: "Input", sortable: true },
    ...(activeAnalysis === "all" ? [{ key: "analysis", label: "Analysis", sortable: true }] : []),
    { key: "status", label: "Status", sortable: true },
    { key: "finished", label: "Finished", sortable: true },
    ...(showMesh ? [{ key: "mesh", label: "Mesh", sortable: true }] : []),
    ...(activeAnalysis === "all"
      ? [{ key: "results", label: "Results" }]
      : numberColumns.map((c) => ({ key: c.key, label: c.label, unit: c.unit, numeric: true, sortable: true }))),
  ];

  const sortBy = (key: SummarySortKey) => {
    if (key === effectiveSort) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir(key === "finished" ? "desc" : numberColumns.some((c) => c.key === key) ? "desc" : "asc");
    }
  };

  const analysisChoices = [{ value: "all", label: "All analyses" }, ...choices];

  return (
    <section className="flex min-w-0 flex-col gap-3" aria-labelledby="project-summary-heading">
      <header className="flex min-w-0 items-center gap-3">
        <h2 id="project-summary-heading" className="ui-title shrink-0" title={`Summary of ${projectName}`}>
          Summary
        </h2>
        {rows && (
          <span
            className="ui-chip ui-num"
            title={`Runs: ${visible.length}`}
            data-tip="How many runs this project holds"
          >
            {visible.length}
          </span>
        )}
        <div className="ml-auto flex min-w-0 items-center gap-2">
          <Select
            size="sm"
            aria-label="Show runs of"
            tip="Show only the runs of one analysis. Each analysis then gets columns for its own headline numbers."
            value={activeAnalysis}
            onValueChange={setAnalysis}
            groups={[{ items: analysisChoices }]}
            className="w-[220px] min-w-[140px] shrink"
          />
          <button
            type="button"
            className="ui-btn ui-btn-secondary ui-btn-sm"
            disabled={sorted.length === 0}
            onClick={() => downloadCsv(summaryCsv(sorted, (iso) => formatTime(iso)), summaryCsvName(projectName))}
            data-tip="Save the rows shown, in this order, as a CSV file for a spreadsheet"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            Download CSV
          </button>
          <button
            type="button"
            className="ui-icon-btn"
            onClick={onClose}
            aria-label="Close the summary"
            title="Close the summary"
            data-tip="Go back to what was open before"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </header>

      {error && (
        <div className="ui-card flex items-center gap-3 px-3 py-2.5" role="alert">
          <span className="min-w-0 flex-1 text-body text-alert">{error}</span>
          <button
            type="button"
            className="ui-btn ui-btn-ghost ui-btn-sm"
            onClick={() => void load()}
            data-tip="Load the list of runs again"
          >
            <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
            Try again
          </button>
        </div>
      )}

      {rows === null && !error ? (
        <div className="ui-card flex flex-col divide-y divide-rule" role="status" aria-label="Loading the runs">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex h-9 items-center gap-3 px-3">
              <div className="h-3 w-56 animate-pulse rounded bg-raised" />
              <div className="h-3 w-32 animate-pulse rounded bg-raised" />
            </div>
          ))}
        </div>
      ) : rows !== null && visible.length === 0 ? (
        <div className="ui-card px-4 py-10 text-center">
          <p className="text-body text-ink-2">No runs yet</p>
          <p className="ui-help mt-1">Runs appear here with their headline numbers once you start them.</p>
        </div>
      ) : rows !== null ? (
        <>
          <p className="ui-help">
            Runs shown: {sorted.length} of {visible.length}. Click a run to open it.
          </p>
          <div className="min-w-0 overflow-hidden rounded-lg border border-rule bg-panel">
            <div data-allow-hscroll className="min-w-0 overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead className="border-b border-rule bg-sunken">
                  <tr>
                    {columns.map((col) =>
                      col.sortable ? (
                        <SortHeader key={col.key} col={col} active={effectiveSort === col.key} dir={sortDir} onSort={sortBy} />
                      ) : (
                        <th key={col.key} scope="col" className="h-9 whitespace-nowrap px-3 text-label font-normal text-ink-2">
                          {col.label}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((run) => (
                    <SummaryRow
                      key={run.id}
                      run={run}
                      columns={columns}
                      onOpen={() => onOpenRun(run)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}

function SortHeader({
  col,
  active,
  dir,
  onSort,
}: {
  col: Column;
  active: boolean;
  dir: SortDir;
  onSort: (key: SummarySortKey) => void;
}) {
  const Icon = !active ? ArrowUpDown : dir === "asc" ? ArrowUp : ArrowDown;
  const full = col.unit ? `${col.label} (${col.unit})` : col.label;
  return (
    <th
      scope="col"
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}
      className="h-9 px-3 align-middle font-normal"
    >
      <button
        type="button"
        onClick={() => onSort(col.key)}
        title={`Sort by ${full}`}
        data-tip="Sort the runs by this column. Click again to reverse the order."
        className={cn(
          "group flex w-full min-w-0 items-center gap-1 whitespace-nowrap text-label",
          col.numeric && "justify-end",
          active ? "text-ink" : "text-ink-2 hover:text-ink",
        )}
      >
        <span className="min-w-0 max-w-[220px] truncate">
          {col.label}
          {col.unit && <span className="ui-num text-ink-3"> {col.unit}</span>}
        </span>
        <Icon
          aria-hidden="true"
          className={cn("h-3.5 w-3.5 shrink-0", active ? "text-ink" : "text-ink-3 opacity-60 group-hover:opacity-100")}
        />
      </button>
    </th>
  );
}

function SummaryRow({ run, columns, onOpen }: { run: SummaryRun; columns: Column[]; onOpen: () => void }) {
  const values = headlines(run);
  const byKey = new Map(values.map((h) => [h.key, h] as const));
  const finished = formatTime(run.finished_at);
  const status = statusLabel(run);

  const cell = (col: Column) => {
    switch (col.key) {
      case "name":
        return (
          <td key="name" className="max-w-[320px] px-3">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpen();
              }}
              className="block max-w-full truncate text-left text-body text-ink hover:underline"
              title={`Open ${run.name}`}
              data-tip="Open this run to see its plots and results"
            >
              {run.name}
            </button>
          </td>
        );
      case "input":
        return (
          <td key="input" className="max-w-[220px] px-3">
            <span className="block truncate text-body text-ink-2" title={run.input_label || undefined}>
              {run.input_label || "—"}
            </span>
          </td>
        );
      case "analysis": {
        const label = summaryAnalysisLabel(run.analysis);
        return (
          <td key="analysis" className="max-w-[240px] px-3">
            <span className="block truncate text-body text-ink-2" title={label}>
              {label}
            </span>
          </td>
        );
      }
      case "status":
        return (
          <td key="status" className="whitespace-nowrap px-3">
            <span
              className="inline-flex items-center gap-1.5 text-body text-ink-2"
              title={run.status === "error" && run.error_message ? run.error_message : status}
            >
              <span className={cn("ui-dot h-2 w-2", DOT[run.status] ?? "bg-ink-3")} aria-hidden="true" />
              {status}
            </span>
          </td>
        );
      case "finished":
        return (
          <td key="finished" className="ui-num whitespace-nowrap px-3 text-label text-ink-2" title={rowTime(run)}>
            {finished || "—"}
          </td>
        );
      case "mesh":
        return (
          <td key="mesh" className="whitespace-nowrap px-3 text-body text-ink-2">
            {meshLabel(run) || "—"}
          </td>
        );
      case "results":
        return (
          <td key="results" className="whitespace-nowrap px-3">
            {values.length === 0 ? (
              <span className="text-body text-ink-3">—</span>
            ) : (
              <span className="flex items-center gap-4">
                {values.map((h) => (
                  <span key={h.key} className="inline-flex items-baseline gap-1.5" title={`${h.label}: ${h.text}`}>
                    <span className="text-label text-ink-3">{h.label}</span>
                    <span className="ui-num text-body text-ink">{h.text}</span>
                  </span>
                ))}
              </span>
            )}
          </td>
        );
      default: {
        const h = byKey.get(col.key);
        return (
          <td key={col.key} className="ui-num whitespace-nowrap px-3 text-right text-body text-ink">
            {h ? (
              <span title={`${h.label}: ${h.text}`}>{h.value !== null && h.unit ? h.text.replace(` ${h.unit}`, "") : h.text}</span>
            ) : (
              <span className="text-ink-3">—</span>
            )}
          </td>
        );
      }
    }
  };

  return (
    <tr
      className="h-9 cursor-pointer border-b border-rule last:border-b-0 hover:bg-raised"
      onClick={onOpen}
      title={`Open ${run.name}`}
    >
      {columns.map(cell)}
    </tr>
  );
}
