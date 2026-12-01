/**
 * Stat strip at the top of the Batch Explorer: run count, each swept
 * parameter's range, and the batch's computed peak ranges.
 *
 * Every unit and label on this strip comes from `lib/units.ts` (for result
 * fields) or from the sweep axis itself (for parameters), so the strip can
 * never disagree with the results table about what a number is.
 */

import { useMemo } from "react";
import type { BatchRun, SweepParameter } from "@/types/project-files";
import { formatValue, resultField } from "@/lib/units";
import { displayLabel } from "@/components/ui/form-shell";

interface BatchSummaryBarProps {
  sweepAxes: SweepParameter[];
  /** All runs in the batch — used for the computed peak range cards. */
  runs?: BatchRun[];
}

function Stat({ label, value, unit, tip }: { label: string; value: string; unit: string; tip: string }) {
  const full = `${label}: ${value}${unit ? ` ${unit}` : ""}`;
  return (
    <div className="min-w-0 border-b border-r border-rule px-3 py-2" title={full} data-tip={tip}>
      <div className="truncate text-meta text-ink-3">{label}</div>
      <div className="mt-0.5 flex min-w-0 items-baseline gap-1 whitespace-nowrap">
        <span className="ui-num min-w-0 truncate text-body text-ink">{value}</span>
        {unit && <span className="ui-unit shrink-0">{unit}</span>}
      </div>
    </div>
  );
}

/** Min and max of a computed column across the batch, ignoring missing rows. */
function range(runs: BatchRun[], pick: (r: BatchRun) => number | undefined) {
  let min = Infinity;
  let max = -Infinity;
  for (const run of runs) {
    const v = pick(run);
    if (typeof v === "number" && Number.isFinite(v)) {
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  return min <= max ? { min, max } : null;
}

/** How many distinct values a swept key takes across the batch. */
function distinctCount(runs: BatchRun[], key: string): number {
  const seen = new Set<string>();
  for (const run of runs) {
    const raw: number | string | undefined = run.params[key];
    if (raw === undefined || raw === null) continue;
    const text = String(raw).trim();
    if (text) seen.add(text);
  }
  return seen.size;
}

export function BatchSummaryBar({ sweepAxes, runs = [] }: BatchSummaryBarProps) {
  const peakB = useMemo(() => range(runs, (r) => r.calc_peak_b_field), [runs]);
  const peakE = useMemo(() => range(runs, (r) => r.calc_peak_e_field), [runs]);
  const done = useMemo(() => runs.filter((r) => r.calc_status === "completed").length, [runs]);

  const bField = resultField("calc_peak_b_field");
  const eField = resultField("calc_peak_e_field");

  return (
    /* Cells draw their own right and bottom rules; the negative margins tuck
     * the last column's and last row's rules under the rounded frame. */
    <div className="min-w-0 overflow-hidden rounded-lg border border-rule bg-panel">
    <div className="-mb-px -mr-px grid min-w-0 grid-cols-[repeat(auto-fill,minmax(160px,1fr))]">
      <Stat
        label="Runs"
        value={String(runs.length)}
        unit={done > 0 && done < runs.length ? `${done} calculated` : ""}
        tip="Runs in the batch. When only some have been calculated, the number calculated is shown beside it."
      />
      {sweepAxes.map((axis) => {
        /* An axis with a real spread reads as a range. One with none - a
         * location batch's `wmm_date`, whose values are DD/MM/YYYY strings -
         * reads as how many distinct values the batch actually contains. */
        const hasRange =
          Number.isFinite(axis.min) && Number.isFinite(axis.max) && axis.max > axis.min;
        const distinct = hasRange ? 0 : distinctCount(runs, axis.key);
        return (
          <Stat
            key={axis.key}
            label={displayLabel(axis.label, axis.key)}
            value={
              hasRange
                ? `${formatValue(axis.min)} – ${formatValue(axis.max)}`
                : distinct > 0
                  ? `${distinct} value${distinct === 1 ? "" : "s"}`
                  : "—"
            }
            unit={hasRange ? axis.unit : ""}
            tip={
              hasRange
                ? "The lowest and highest value this parameter takes across the batch."
                : "How many different values this parameter takes across the batch."
            }
          />
        );
      })}

      {peakB && (
        <Stat
          label={bField.label}
          value={`${formatValue(peakB.min, "", bField.precision)} – ${formatValue(peakB.max, "", bField.precision)}`}
          unit={bField.unit}
          tip="The smallest and largest peak magnetic field among the calculated runs."
        />
      )}
      {peakE && (
        <Stat
          label={eField.label}
          value={`${formatValue(peakE.min, "", eField.precision)} – ${formatValue(peakE.max, "", eField.precision)}`}
          unit={eField.unit}
          tip="The smallest and largest peak electric field among the calculated runs."
        />
      )}
    </div>
    </div>
  );
}
