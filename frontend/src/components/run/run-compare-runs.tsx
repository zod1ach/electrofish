/**
 * Side-by-side comparison of two runs.
 *
 * Answers "why is this one 12 % higher?" without opening two runs in turn and
 * reading numbers off the screen. This lays run A and run B beside each other
 * in one table — input parameters, run options and headline results — with
 * every differing row marked and the absolute and percentage change in a
 * third column. (Differences are marked in the caution colour, not the signal
 * lime, which is reserved for action and selection.)
 *
 * Read-only and cheap: the only request it makes is `getRunCached`, which the
 * compare *views* already warmed, so picking a run that was compared earlier in
 * the session costs nothing.
 *
 * Batch runs are out of scope here: their "results" is a summary of many
 * members rather than one set of headline numbers, and the Results tab already
 * tabulates those.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { middleEllipsis } from "@/components/plot/format";
import { Select, toGroup, type SelectItemDef } from "@/components/ui/select";
import { getAnalysis } from "@/lib/analyses";
import { getRunCached, listRuns } from "@/lib/runs";
import { batchFixedParams, isBatchSnapshot, labelledParams } from "@/lib/run-snapshot";
import { formatResult, resultField } from "@/lib/units";
import { formatDuration } from "@/components/run/run-bar";
import type { Run, RunSummary, SingleRunResults } from "@/types/runs";

/* ── Row model ── */

interface CompareRow {
  key: string;
  label: string;
  /** Formatted for display. */
  a: string;
  b: string;
  /** Raw numbers when both sides parsed, for the delta column. */
  aNum: number | null;
  bNum: number | null;
  differs: boolean;
}

interface CompareGroup {
  title: string;
  rows: CompareRow[];
}

function asNumber(text: string): number | null {
  // Display strings carry a unit ("1.235 µT"); the leading number is the value.
  const match = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(text.trim());
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : null;
}

function makeRow(
  key: string,
  label: string,
  a: string,
  b: string,
  numeric = true,
): CompareRow {
  const aNum = numeric ? asNumber(a) : null;
  const bNum = numeric ? asNumber(b) : null;
  return { key, label, a, b, aNum, bNum, differs: a !== b };
}

/** `"+1.235 (+5.2%)"`, or a dash when a delta is meaningless. */
function deltaText(row: CompareRow): string {
  if (!row.differs) return "";
  if (row.aNum === null || row.bNum === null) return "changed";
  const diff = row.bNum - row.aNum;
  const sign = diff > 0 ? "+" : "";
  const abs = `${sign}${Number(diff.toPrecision(4))}`;
  if (row.aNum === 0) return `${abs} (from 0)`;
  const pct = (100 * diff) / Math.abs(row.aNum);
  return `${abs} (${sign}${pct.toFixed(pct >= 10 || pct <= -10 ? 0 : 1)}%)`;
}

/* ── Group builders ── */

function paramRows(a: Run, b: Run): CompareRow[] {
  const read = (run: Run): Map<string, { label: string; text: string }> => {
    const snapshot = run.input_snapshot;
    if (!snapshot) return new Map();
    const params = isBatchSnapshot(snapshot)
      ? batchFixedParams(snapshot)
      : labelledParams(snapshot);
    return new Map(
      params.map((p) => [p.key, { label: p.label, text: p.unit ? `${p.value} ${p.unit}` : p.value }]),
    );
  };
  const ma = read(a);
  const mb = read(b);
  const keys = [...new Set([...ma.keys(), ...mb.keys()])];
  return keys.map((key) =>
    makeRow(key, ma.get(key)?.label ?? mb.get(key)?.label ?? key, ma.get(key)?.text ?? "—", mb.get(key)?.text ?? "—"),
  );
}

function optionText(value: unknown): string {
  if (value === undefined || value === null) return "—";
  if (Array.isArray(value)) return `${value.length} Selected`;
  const text = String(value);
  return text === "" ? "Auto (backend default)" : text;
}

function optionRows(a: Run, b: Run): CompareRow[] {
  const oa = a.options ?? {};
  const ob = b.options ?? {};
  const keys = [...new Set([...Object.keys(oa), ...Object.keys(ob)])].sort();
  return keys
    .filter((key) => key !== "subset")
    .map((key) => makeRow(key, key, optionText(oa[key]), optionText(ob[key])));
}

/** Keys that are not a single comparable number. */
const RESULT_SKIP = new Set([
  "points",
  "b_norm_definition",
  "distance_to_level_uT",
  "location_summary",
  "summary_kind",
]);

function resultRows(a: Run, b: Run): CompareRow[] {
  const ra = (a.results ?? {}) as SingleRunResults;
  const rb = (b.results ?? {}) as SingleRunResults;
  const keys = [...new Set([...Object.keys(ra), ...Object.keys(rb)])].filter(
    (key) => !RESULT_SKIP.has(key),
  );
  return keys.map((key) =>
    makeRow(
      key,
      resultField(key).label,
      key in ra ? formatResult(key, ra[key]).text : "—",
      key in rb ? formatResult(key, rb[key]).text : "—",
    ),
  );
}

function metaRows(a: Run, b: Run): CompareRow[] {
  const when = (run: Run) => {
    const date = new Date(run.finished_at ?? run.created_at);
    return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
  };
  return [
    makeRow("analysis", "Analysis", a.analysis, b.analysis),
    makeRow("input", "Input", a.input_label, b.input_label),
    makeRow("status", "Status", a.status, b.status),
    // A date string starts with digits but is not a quantity: no delta.
    makeRow("when", "Finished", when(a), when(b), false),
    makeRow(
      "duration",
      "Duration",
      a.duration_ms == null ? "—" : formatDuration(a.duration_ms),
      b.duration_ms == null ? "—" : formatDuration(b.duration_ms),
    ),
    makeRow("endpoint", "Endpoint", a.endpoint ?? "—", b.endpoint ?? "—"),
  ];
}

/* ── Table ── */

function GroupTable({
  group,
  nameA,
  nameB,
  onlyDiffs,
}: {
  group: CompareGroup;
  nameA: string;
  nameB: string;
  onlyDiffs: boolean;
}) {
  const rows = onlyDiffs ? group.rows.filter((r) => r.differs) : group.rows;
  if (rows.length === 0) return null;

  const head = "px-4 py-2 text-label font-medium text-ink-2 whitespace-nowrap";
  return (
    <div className="space-y-2">
      <h3 className="ui-label" title={group.title}>
        {group.title}
      </h3>
      <div className="ui-card overflow-x-auto" data-allow-hscroll="">
        <table className="w-full min-w-[640px] table-fixed text-left">
          <colgroup>
            <col className="w-[26%]" />
            <col className="w-[27%]" />
            <col className="w-[27%]" />
            <col className="w-[20%]" />
          </colgroup>
          <thead>
            <tr className="border-b border-rule">
              <th className={head}>
                <span className="block truncate" title="Field">
                  Field
                </span>
              </th>
              <th className={head}>
                <span className="block truncate" title={`A: ${nameA}`}>
                  A: {middleEllipsis(nameA, 28)}
                </span>
              </th>
              <th className={head}>
                <span className="block truncate" title={`B: ${nameB}`}>
                  B: {middleEllipsis(nameB, 28)}
                </span>
              </th>
              <th className={head}>
                <span
                  className="block truncate"
                  title="Change (B − A)"
                  data-tip="How run B differs from run A. Numbers show the difference and the change in per cent."
                >
                  Change (B − A)
                </span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.key}
                className={cn("border-b border-rule last:border-0", row.differs && "bg-raised/40")}
              >
                <th scope="row" className="px-4 py-2 text-body font-normal text-ink-2">
                  <span className="flex min-w-0 items-center gap-2" title={`${row.label} (${row.key})`}>
                    <span
                      aria-hidden
                      className={cn("ui-dot", row.differs ? "bg-caution" : "bg-transparent")}
                    />
                    <span className="min-w-0 truncate">{row.label}</span>
                  </span>
                </th>
                <td className="px-4 py-2">
                  <span className="ui-num block truncate text-body text-ink" title={row.a}>
                    {row.a}
                  </span>
                </td>
                <td className="px-4 py-2">
                  <span className="ui-num block truncate text-body text-ink" title={row.b}>
                    {row.b}
                  </span>
                </td>
                <td className="px-4 py-2">
                  <span
                    className="ui-num block truncate text-label text-caution"
                    title={deltaText(row) || undefined}
                  >
                    {deltaText(row)}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ── View ── */

export interface RunCompareRunsProps {
  projectId: string;
  /** Preselected run A — normally the one currently open. */
  initialRunId?: string | null;
  /** Avoids a request when the workspace already has the list. */
  runs?: RunSummary[];
  onClose: () => void;
}

export function RunCompareRuns({
  projectId,
  initialRunId = null,
  runs,
  onClose,
}: RunCompareRunsProps) {
  const [candidates, setCandidates] = useState<RunSummary[] | null>(runs ?? null);
  const [listError, setListError] = useState<string | null>(null);
  const [idA, setIdA] = useState<string>(initialRunId ?? "");
  const [idB, setIdB] = useState<string>("");
  const [loaded, setLoaded] = useState<Record<string, Run | null>>({});
  const [loading, setLoading] = useState(false);
  const [onlyDiffs, setOnlyDiffs] = useState(false);

  /* Escape closes, like the other full-screen views. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (runs) {
      setCandidates(runs);
      return;
    }
    let cancelled = false;
    listRuns(projectId)
      .then((rows) => {
        if (!cancelled) setCandidates(rows);
      })
      .catch((e: unknown) => {
        if (!cancelled) setListError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, runs]);

  /** Finished single runs only — a batch has no headline result set. */
  const usable = useMemo(
    () => (candidates ?? []).filter((row) => row.status === "done" && row.input_kind !== "batch"),
    [candidates],
  );

  const load = useCallback(
    async (ids: string[]) => {
      const missing = ids.filter((id) => id && !(id in loaded));
      if (missing.length === 0) return;
      setLoading(true);
      const pairs = await Promise.all(
        missing.map(async (id) => {
          try {
            return [id, await getRunCached(projectId, id)] as const;
          } catch {
            return [id, null] as const;
          }
        }),
      );
      setLoaded((prev) => {
        const next = { ...prev };
        for (const [id, value] of pairs) next[id] = value;
        return next;
      });
      setLoading(false);
    },
    [projectId, loaded],
  );

  useEffect(() => {
    void load([idA, idB].filter(Boolean));
    // `load` closes over `loaded`, which changes as runs arrive; keying on the
    // ids alone keeps this to one fetch per pick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idA, idB]);

  const runA = idA ? (loaded[idA] ?? null) : null;
  const runB = idB ? (loaded[idB] ?? null) : null;

  const itemsA: SelectItemDef[] = usable.map((row) => ({
    value: row.id,
    label: row.name,
    description: row.analysis,
    disabled: row.id === idB,
  }));

  /* B is restricted to the same analysis: comparing a WMM grid with a cable
     cross-section would line up nothing but the grid size. */
  const itemsB: SelectItemDef[] = usable
    .filter((row) => !runA || row.analysis === runA.analysis)
    .map((row) => ({
      value: row.id,
      label: row.name,
      description: row.analysis,
      disabled: row.id === idA,
    }));

  const groups: CompareGroup[] = useMemo(() => {
    if (!runA || !runB) return [];
    return [
      { title: "Run", rows: metaRows(runA, runB) },
      { title: "Input parameters", rows: paramRows(runA, runB) },
      { title: "Options", rows: optionRows(runA, runB) },
      { title: "Results", rows: resultRows(runA, runB) },
    ];
  }, [runA, runB]);

  const diffCount = groups.reduce(
    (total, group) => total + group.rows.filter((r) => r.differs).length,
    0,
  );

  const missingPick =
    (idA !== "" && idA in loaded && loaded[idA] === null) ||
    (idB !== "" && idB in loaded && loaded[idB] === null);

  // Portalled to <body>: an animated (transformed) ancestor would otherwise
  // become the containing block of this `fixed` layer and shift it.
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Compare runs"
      className="fixed inset-0 z-[130] flex flex-col bg-abyss"
    >
      {/* Header */}
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-rule bg-panel px-5">
        <h2 className="ui-title" title="Compare runs">
          Compare runs
        </h2>
        {runA && runB && (
          <span className="ui-chip ui-num" data-tip="How many settings and results differ between the two runs. They are marked with a dot.">
            {diffCount} field{diffCount === 1 ? "" : "s"} differ
          </span>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {runA && runB && (
            <button
              type="button"
              onClick={() => setOnlyDiffs((v) => !v)}
              aria-pressed={onlyDiffs}
              data-tip="Hide the rows where both runs agree, so only what differs is listed."
              className={cn(
                "ui-btn ui-btn-sm ui-btn-secondary",
                onlyDiffs && "border-signal/40 bg-signal/10 text-signal hover:bg-signal/15",
              )}
            >
              Differences only
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="Close comparison"
            title="Close"
            data-tip="Close the comparison and go back to the run."
            data-tip-keys="Esc"
            className="ui-icon-btn h-8 w-8"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto max-w-[1200px] space-y-6 px-5 py-5">
          {listError && (
            <p className="rounded-md border border-alert/40 bg-alert/5 px-3 py-2 text-body text-alert">
              Could not load the runs: {listError}
            </p>
          )}

          <div className="grid max-w-[46rem] grid-cols-2 gap-4">
            <Select
              id="compare-runs-a"
              label="Run A"
              tip="Choose the first run. Run B is then limited to runs of the same analysis."
              placeholder={candidates === null ? "Loading…" : "Pick a run…"}
              value={idA}
              onValueChange={setIdA}
              groups={toGroup(itemsA)}
              disabled={candidates === null || itemsA.length === 0}
              hint={
                candidates !== null && itemsA.length === 0
                  ? "No finished single runs in this project yet"
                  : undefined
              }
            />
            <Select
              id="compare-runs-b"
              label="Run B"
              tip="Choose the run to compare with run A. The change column shows B minus A."
              placeholder={idA ? "Pick a run…" : "Pick run A first"}
              value={idB}
              onValueChange={setIdB}
              groups={toGroup(itemsB)}
              disabled={!idA || itemsB.length === 0}
              hint={
                idA && itemsB.length === 0
                  ? "No other finished run uses this analysis"
                  : runA
                    ? `Limited to ${getAnalysis(runA.analysis)?.label ?? runA.analysis} runs`
                    : undefined
              }
            />
          </div>

          {loading && (
            <p className="flex items-center gap-2 text-body text-ink-2">
              <Loader2 className="h-4 w-4 animate-spin text-ink-3" />
              Loading the runs…
            </p>
          )}

          {missingPick && !loading && (
            <p className="rounded-md border border-alert/40 bg-alert/5 px-3 py-2 text-body text-alert">
              One of those runs could not be loaded — it may have been deleted.
            </p>
          )}

          {!loading && runA && runB && (
            <div className="space-y-5">
              {groups.map((group) => (
                <GroupTable
                  key={group.title}
                  group={group}
                  nameA={runA.name}
                  nameB={runB.name}
                  onlyDiffs={onlyDiffs}
                />
              ))}
              {onlyDiffs && diffCount === 0 && (
                <p className="ui-card px-4 py-6 text-center text-body text-ink-3">
                  These two runs are identical in every field compared here.
                </p>
              )}
            </div>
          )}

          {!loading && (!runA || !runB) && !listError && (
            <p className="ui-card px-4 py-6 text-center text-body text-ink-3">
              Pick two finished runs of the same analysis to see their parameters, options and
              results side by side.
            </p>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
