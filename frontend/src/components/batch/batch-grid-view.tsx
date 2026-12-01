/**
 * 2D heatmap grid for batch runs when exactly 2 unpinned params remain.
 * Axes = the 2 unfixed params, cell value = peak B-field or run number.
 *
 * Kept as an HTML grid (not the plot engine) because every cell is a control:
 * click opens that run's file, right-click toggles it in the selection.
 */

import { useMemo } from "react";
import { interpolateViridis } from "d3";
import type { BatchRun, SweepParameter } from "@/types/project-files";
import { displayUnit, formatNumberIn, formatValue, resultField } from "@/lib/units";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";
import { cn } from "@/lib/utils";
import { GestureHints } from "@/components/ui/gesture-hints";
import { gestureHint } from "@/lib/gesture-hints";
import { displayLabel } from "@/components/ui/form-shell";

/* The cell value is `calc_peak_b_field` - stored in MICROTESLA. Label and
 * precision come from `lib/units.ts` so this legend and the results table
 * always agree. */
const PEAK_B = resultField("calc_peak_b_field");

interface BatchGridViewProps {
  runs: BatchRun[];
  sweepAxes: SweepParameter[];
  unpinnedKeys: string[];
  onOpenRun: (run: BatchRun) => void;
  selectedIds: Set<string>;
  onToggleSelect: (fileId: string) => void;
}

/** Perceptual sequential scale (viridis), t in [0, 1]. */
const colourAt = (t: number) => interpolateViridis(Math.max(0, Math.min(1, t)));
/** Viridis turns light past ~0.6, where dark text reads better. */
const inkOn = (t: number) => (t > 0.6 ? "text-signal-ink" : "text-ink");

export function BatchGridView({
  runs,
  sweepAxes,
  unpinnedKeys,
  onOpenRun,
  selectedIds,
  onToggleSelect,
}: BatchGridViewProps) {
  // Hooks must be called unconditionally (Rules of Hooks)
  const prefs = useUnitPrefs();
  const [xKey, yKey] = unpinnedKeys.length === 2 ? unpinnedKeys : ["", ""];
  const xAxis = sweepAxes.find((a) => a.key === xKey);
  const yAxis = sweepAxes.find((a) => a.key === yKey);

  const { xValues, yValues, grid, minVal, maxVal } = useMemo(() => {
    if (unpinnedKeys.length !== 2) {
      return { xValues: [] as number[], yValues: [] as number[], grid: [] as (BatchRun | null)[][], minVal: Infinity, maxVal: -Infinity };
    }

    const xSet = new Set<number>();
    const ySet = new Set<number>();

    for (const run of runs) {
      if (run.params[xKey] !== undefined) xSet.add(run.params[xKey]);
      if (run.params[yKey] !== undefined) ySet.add(run.params[yKey]);
    }

    const xVals = Array.from(xSet).sort((a, b) => a - b);
    const yVals = Array.from(ySet).sort((a, b) => a - b);

    const g: (BatchRun | null)[][] = yVals.map(() => xVals.map(() => null));
    let minV = Infinity;
    let maxV = -Infinity;

    for (const run of runs) {
      const xi = xVals.indexOf(run.params[xKey]);
      const yi = yVals.indexOf(run.params[yKey]);
      if (xi >= 0 && yi >= 0) {
        g[yi][xi] = run;
        const bField = run.calc_peak_b_field;
        if (bField != null) {
          if (bField < minV) minV = bField;
          if (bField > maxV) maxV = bField;
        }
      }
    }

    return { xValues: xVals, yValues: yVals, grid: g, minVal: minV, maxVal: maxV };
    // `unpinnedKeys.length` cannot change without `xKey`/`yKey` changing too:
    // they are `unpinnedKeys` when the length is exactly 2 and `""` otherwise.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runs, xKey, yKey]);

  const range = maxVal - minVal || 1;

  // Guard AFTER hooks
  if (unpinnedKeys.length !== 2) {
    return (
      <div className="flex items-center justify-center py-12 text-body text-ink-3">
        Pin all but two parameters to see the grid
      </div>
    );
  }

  const xName = displayLabel(xAxis?.label ?? xKey, xKey);
  const yName = displayLabel(yAxis?.label ?? yKey, yKey);
  const xFull = `${xName}${xAxis?.unit ? ` (${xAxis.unit})` : ""}`;
  const yFull = `${yName}${yAxis?.unit ? ` (${yAxis.unit})` : ""}`;
  const hasValues = minVal !== Infinity;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="min-w-0 overflow-hidden rounded-lg border border-rule bg-panel">
        <div data-allow-hscroll className="min-w-0 overflow-x-auto p-3">
          <table className="border-separate border-spacing-1">
            <thead>
              <tr>
                <th scope="col" className="p-0" />
                <th
                  scope="colgroup"
                  colSpan={xValues.length}
                  className="pb-1 text-left text-label font-medium text-ink-2"
                >
                  <span
                    className="block max-w-[480px] truncate"
                    title={`Columns: ${xFull}`}
                    data-tip="Each column is one value of this parameter, rising to the right."
                  >
                    {xName}
                    {xAxis?.unit && <span className="ui-num font-normal text-ink-3"> {xAxis.unit}</span>}
                    <span aria-hidden="true" className="text-ink-3"> →</span>
                  </span>
                </th>
              </tr>
              <tr>
                <th scope="col" className="pr-2 text-right align-bottom text-label font-medium text-ink-2">
                  <span
                    className="block max-w-[140px] truncate"
                    title={`Rows: ${yFull}`}
                    data-tip="Each row is one value of this parameter, rising downwards."
                  >
                    {yName}
                    {yAxis?.unit && <span className="ui-num font-normal text-ink-3"> {yAxis.unit}</span>}
                    <span aria-hidden="true" className="text-ink-3"> ↓</span>
                  </span>
                </th>
                {xValues.map((xv) => (
                  <th
                    key={xv}
                    scope="col"
                    className="ui-num min-w-[64px] whitespace-nowrap px-1 pb-1 text-center text-meta font-normal text-ink-2"
                  >
                    {formatValue(xv)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {yValues.map((yv, yi) => (
                <tr key={yv}>
                  {/* Y-axis value */}
                  <th scope="row" className="ui-num whitespace-nowrap pr-2 text-right text-meta font-normal text-ink-2">
                    {formatValue(yv)}
                  </th>
                  {/* Cells */}
                  {xValues.map((xv, xi) => {
                    const run = grid[yi][xi];
                    const bField = run?.calc_peak_b_field;
                    const t = bField != null ? (bField - minVal) / range : 0.5;
                    const isSelected = run ? selectedIds.has(run.file_id) : false;

                    return (
                      <td key={`${xv}-${yv}`} className="p-0">
                        <button
                          type="button"
                          disabled={!run}
                          onClick={() => {
                            if (run) onOpenRun(run);
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            if (run) onToggleSelect(run.file_id);
                          }}
                          aria-pressed={run ? isSelected : undefined}
                          className={cn(
                            "ui-num flex h-10 w-full min-w-[64px] items-center justify-center rounded-[4px] px-1 text-meta",
                            bField != null ? inkOn(t) : "bg-raised text-ink-3",
                            isSelected
                              ? "ring-2 ring-signal ring-offset-2 ring-offset-panel"
                              : run && "hover:ring-1 hover:ring-ink-2",
                            "disabled:cursor-default disabled:opacity-100",
                          )}
                          style={bField != null ? { backgroundColor: colourAt(t) } : undefined}
                          title={
                            run
                              ? `Run ${run.run_number}\n${xName} = ${formatValue(xv)}, ${yName} = ${formatValue(yv)}\n${PEAK_B.label}: ${formatValue(bField, PEAK_B.unit, PEAK_B.precision, prefs)}`
                              : "No run"
                          }
                          data-tip={
                            run
                              ? "Click to open this run's file. Right-click to add it to the selection or remove it."
                              : "No run in the batch, or none passing the filters, has this pair of values."
                          }
                        >
                          {bField != null
                            ? formatNumberIn(bField, PEAK_B.unit, 3, prefs)
                            : run
                              ? `#${run.run_number}`
                              : ""}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Legend + how to use */}
      <div className="flex min-w-0 items-center justify-between gap-4">
        {hasValues ? (
          <div
            className="flex min-w-0 items-center gap-2 text-meta"
            data-tip="Cell colours run from the lowest peak magnetic field in the grid (dark) to the highest (yellow)."
          >
            <span className="truncate text-ink-3" title={`${PEAK_B.label} (${displayUnit(PEAK_B.unit, prefs)})`}>
              {PEAK_B.label} <span className="ui-num">{displayUnit(PEAK_B.unit, prefs)}</span>
            </span>
            <span className="ui-num shrink-0 text-ink-2">{formatNumberIn(minVal, PEAK_B.unit, 3, prefs)}</span>
            <span
              aria-hidden="true"
              className="h-2 w-32 shrink-0 rounded-full"
              style={{
                background: `linear-gradient(to right, ${[0, 0.25, 0.5, 0.75, 1].map(colourAt).join(", ")})`,
              }}
            />
            <span className="ui-num shrink-0 text-ink-2">{formatNumberIn(maxVal, PEAK_B.unit, 3, prefs)}</span>
          </div>
        ) : (
          <span className="text-meta text-ink-3">No results yet: cells show the run number</span>
        )}
        <GestureHints
          className="ml-auto w-auto flex-none"
          hints={[gestureHint("Click", "Open a run", 1), gestureHint("Right-click", "Select", 2)]}
        />
      </div>
    </div>
  );
}
