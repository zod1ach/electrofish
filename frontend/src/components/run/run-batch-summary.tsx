/**
 * Summary charts for a batch run.
 *
 * A metric picker chooses what the charts show: peak |B| first, then any
 * other result the members recorded and that changes across the batch
 * (`lib/batch-metrics.ts`). Batch runs stored before members recorded their
 * metrics offer the two peaks.
 *
 * Shape depends on the design and on how many parameters the batch swept:
 *   one at a time → a tornado chart with its elasticity table
 *                   (`RunBatchTornado`), and the metric against the % change of
 *                   each parameter, one line per parameter
 *   1 key   → line of the metric against that parameter
 *   2+ keys → multi-line (one line per value of the second key) plus a heatmap
 *             when every (key1, key2) cell has a value
 *   none    → (location batches) along the transect, and against run number
 */

import { useMemo, useState } from "react";
import { type PlotData } from "@/components/D3Plot";
import { RunPlotCard } from "@/components/run/run-plot-card";
import { RunBatchTornado } from "@/components/run/run-batch-tornado";
import { Select, toGroup } from "@/components/ui/select";
import { galleryCardHeight, plotGridColumns, useElementWidth } from "@/components/plot/use-element-width";
import { batchSweepParameters, isBatchSnapshot } from "@/lib/run-snapshot";
import { slug } from "@/lib/plot-ops";
import { displayValue } from "@/lib/unit-prefs";
import { displayUnit, readableNumber } from "@/lib/units";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";
import {
  metricField,
  metricLabelWithUnit,
  metricOptions,
  metricValue,
  type MetricPoint,
} from "@/lib/batch-metrics";
import {
  oatRole,
  sensitivityAxes,
  scaleTornado,
  tornadoData,
  type SensitivityAxis,
} from "@/lib/sensitivity";
import type {
  BatchSeriesPoint,
  BatchSummary,
  LocationSummary,
  LocationSummaryPoint,
  RunSnapshot,
} from "@/types/runs";

const ACCENT = "#CCFF00";
const SERIES_COLORS = [
  "#CCFF00",
  "#34d399",
  "#60a5fa",
  "#f59e0b",
  "#f472b6",
  "#a78bfa",
  "#22d3ee",
  "#fb7185",
];

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Ordered distinct numeric values of a swept key. */
function axisValues(series: BatchSeriesPoint[], key: string): number[] {
  const seen = new Set<number>();
  for (const point of series) {
    const n = toNumber(point.params?.[key]);
    if (n !== null) seen.add(n);
  }
  return [...seen].sort((a, b) => a - b);
}

function fmtAxisValue(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(4)));
}

function lineColour(metric: string): string {
  return metric === "peak_b" ? ACCENT : "#60a5fa";
}

/**
 * Build the chart of one metric. Returns null when nothing can be plotted.
 * `heatmap` asks for the 2-key grid instead of the multi-line.
 */
export function buildBatchChart(
  summary: BatchSummary,
  metric: string,
  labels: Record<string, string>,
  variant: "primary" | "heatmap" = "primary",
): PlotData | null {
  const series = (summary.series ?? []).filter((p) => metricValue(p, metric) !== null);
  if (series.length === 0) return null;

  const meta = metricField(metric);
  const zlabel = metricLabelWithUnit(metric);
  const keys = summary.swept_keys ?? [];
  const labelOf = (key: string) => labels[key] ?? key;

  /* ── 1 swept parameter ── */
  if (keys.length === 1) {
    const key = keys[0];
    const points = series
      .map((p) => ({ x: toNumber(p.params?.[key]), y: metricValue(p, metric)! }))
      .filter((p): p is { x: number; y: number } => p.x !== null)
      .sort((a, b) => a.x - b.x);
    if (points.length < 2) return null;
    if (variant === "heatmap") return null;
    return {
      type: "line",
      title: `${meta.label} vs ${labelOf(key)}`,
      xlabel: labelOf(key),
      ylabel: zlabel,
      x: points.map((p) => p.x),
      y: points.map((p) => p.y),
      color: lineColour(metric),
    };
  }

  /* ── 2 swept parameters ── */
  if (keys.length >= 2) {
    const [k1, k2] = keys;
    const xs = axisValues(series, k1);
    const ys = axisValues(series, k2);

    if (variant === "heatmap") {
      if (xs.length < 2 || ys.length < 2) return null;
      const grid: (number | null)[][] = ys.map(() => xs.map(() => null));
      let filled = 0;
      for (const point of series) {
        const x = toNumber(point.params?.[k1]);
        const y = toNumber(point.params?.[k2]);
        const z = metricValue(point, metric);
        if (x === null || y === null || z === null) continue;
        const col = xs.indexOf(x);
        const row = ys.indexOf(y);
        if (col < 0 || row < 0) continue;
        grid[row][col] = z;
        filled += 1;
      }
      if (filled < xs.length * ys.length) return null; // sparse grid — skip
      const values = grid.flat().filter((v): v is number => v !== null);
      return {
        type: "heatmap",
        title: `${meta.label} over ${labelOf(k1)} × ${labelOf(k2)}`,
        xlabel: labelOf(k1),
        ylabel: labelOf(k2),
        x: xs,
        y: ys,
        z: grid,
        zlabel,
        colorscale: "viridis",
        zmin: Math.min(...values),
        zmax: Math.max(...values),
      };
    }

    if (xs.length < 2 || ys.length === 0) return null;
    const lines = ys
      .map((yValue, i) => {
        const points = series
          .filter((p) => toNumber(p.params?.[k2]) === yValue)
          .map((p) => ({ x: toNumber(p.params?.[k1]), y: metricValue(p, metric)! }))
          .filter((p): p is { x: number; y: number } => p.x !== null)
          .sort((a, b) => a.x - b.x);
        return {
          x: points.map((p) => p.x),
          y: points.map((p) => p.y),
          label: `${labelOf(k2)} = ${fmtAxisValue(yValue)}`,
          color: SERIES_COLORS[i % SERIES_COLORS.length],
        };
      })
      .filter((s) => s.x.length > 1);
    if (lines.length === 0) return null;
    return {
      type: "multi_line",
      title: `${meta.label} vs ${labelOf(k1)}`,
      xlabel: labelOf(k1),
      ylabel: zlabel,
      series: lines,
    };
  }

  /* ── No swept parameters (location batches) — plot against run number ── */
  if (variant === "heatmap") return null;
  const points = series
    .map((p, i) => ({ x: p.run_number ?? i + 1, y: metricValue(p, metric)! }))
    .sort((a, b) => a.x - b.x);
  if (points.length < 2) return null;
  return {
    type: "line",
    title: `${meta.label} by run`,
    xlabel: "Run number",
    ylabel: zlabel,
    x: points.map((p) => p.x),
    y: points.map((p) => p.y),
    color: lineColour(metric),
  };
}

/* ── Location batches ──
 *
 * A location batch sweeps latitude/longitude (and optionally a set of WMM
 * dates) rather than a cable parameter, so `swept_keys` is empty and every
 * chart above bails out.
 *
 * The backend's `results.location_summary` holds the peaks against distance
 * along the transect (or against run number when the points carry no
 * distance), one series per WMM date, which is exactly the comparison a date
 * sweep is for. Any other metric is read from the member with the same run
 * number in `series`.
 */
export function buildLocationChart(
  location: LocationSummary,
  metric: string,
  members: readonly MetricPoint[] = [],
): PlotData | null {
  const meta = metricField(metric);
  const ylabel = metricLabelWithUnit(metric);
  const xKey = location.x_key === "run_number" ? "run_number" : "distance_km";
  const byRun = new Map<number, MetricPoint>();
  for (const member of members) {
    if (typeof member.run_number === "number") byRun.set(member.run_number, member);
  }
  const valueOf = (point: LocationSummaryPoint): number | null => {
    if (metric === "peak_b" || metric === "peak_e") return toNumber(point[metric]);
    const member = point.run_number !== null ? byRun.get(point.run_number) : undefined;
    return member ? metricValue(member, metric) : null;
  };

  const lines = (location.series ?? [])
    .map((series, i) => {
      const points = (series.points ?? [])
        .map((p) => ({ x: toNumber(p[xKey]), y: valueOf(p) }))
        .filter((p): p is { x: number; y: number } => p.x !== null && p.y !== null)
        .sort((a, b) => a.x - b.x);
      return {
        x: points.map((p) => p.x),
        y: points.map((p) => p.y),
        label: series.label || series.date || `Series ${i + 1}`,
        color: SERIES_COLORS[i % SERIES_COLORS.length],
      };
    })
    .filter((s) => s.x.length > 1);

  if (lines.length === 0) return null;

  const xlabel = location.x_label || (xKey === "run_number" ? "Run number" : "Distance (km)");

  // One date is the common case: a plain line reads better than a legend of one.
  if (lines.length === 1) {
    return {
      type: "line",
      title: `${meta.label} along the transect`,
      xlabel,
      ylabel,
      x: lines[0].x,
      y: lines[0].y,
      color: lineColour(metric),
    };
  }

  return {
    type: "multi_line",
    title: `${meta.label} along the transect by date`,
    xlabel,
    ylabel,
    series: lines,
  };
}

/* ── One at a time ──
 *
 * The metric against the change in each parameter, as a % of its base value:
 * every line passes through the base run at 0 %, and its slope there is the
 * parameter's elasticity scaled by the base metric. A parameter whose base is
 * 0 has no % change and is left out (its tornado bar still shows).
 */
export function buildSpiderChart(
  members: readonly MetricPoint[],
  axes: readonly SensitivityAxis[],
  metric: string,
): PlotData | null {
  const meta = metricField(metric);
  let base: number | null = null;
  for (const member of members) {
    const role = oatRole(member.params, axes);
    const value = metricValue(member, metric);
    if (role?.key === null && value !== null) {
      base = value;
      break;
    }
  }

  const lines = axes
    .filter((axis) => axis.base !== 0)
    .map((axis, i) => {
      const points: { x: number; y: number }[] = base !== null ? [{ x: 0, y: base }] : [];
      for (const member of members) {
        const role = oatRole(member.params, axes);
        const value = metricValue(member, metric);
        const p = toNumber(member.params?.[axis.key]);
        if (!role || role.key !== axis.key || value === null || p === null) continue;
        points.push({ x: ((p - axis.base) / Math.abs(axis.base)) * 100, y: value });
      }
      points.sort((a, b) => a.x - b.x);
      return {
        x: points.map((q) => q.x),
        y: points.map((q) => q.y),
        label: axis.label,
        // Lime is kept for selection and the cursor, so the lines start after it.
        color: SERIES_COLORS[1 + (i % (SERIES_COLORS.length - 1))],
      };
    })
    .filter((s) => s.x.length > 1);

  if (lines.length === 0) return null;
  return {
    type: "multi_line",
    title: `${meta.label} against the change in each parameter`,
    subtitle: "One parameter at a time, the rest at base",
    xlabel: "Change from the base value (%)",
    ylabel: metricLabelWithUnit(metric),
    series: lines,
  };
}

/* ── Component ── */

function Stat({ label, value, unit, tip }: { label: string; value: string; unit?: string; tip?: string }) {
  const full = unit ? `${value} ${unit}` : value;
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="ui-meta truncate" title={label} data-tip={tip}>
        {label}
      </span>
      <span className="ui-num truncate text-heading font-medium text-ink" title={full}>
        {value}
        {unit && <span className="ml-1 text-label font-normal text-ink-3">{unit}</span>}
      </span>
    </div>
  );
}

function fmtPeak(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return readableNumber(value, 5);
}

/** A peak |B| (stored in µT) in the viewer's unit, for a `Stat`. */
function peakStat(value: number | null | undefined): { value: string; unit: string } {
  const shown = typeof value === "number" ? displayValue(value, "µT").value : value;
  return { value: fmtPeak(shown), unit: displayValue(0, "µT").unit };
}

export interface RunBatchSummaryProps {
  summary: BatchSummary;
  snapshot: RunSnapshot | null;
  colorscale?: string;
  /** For the download filenames and the pop-out window title. */
  runName?: string;
}

export function RunBatchSummary({
  summary,
  snapshot: rawSnapshot,
  colorscale,
  runName = "batch",
}: RunBatchSummaryProps) {
  // Redraws when the viewer's units change.
  const prefs = useUnitPrefs();
  const [gridRef, gridWidth] = useElementWidth();
  const columns = plotGridColumns(gridWidth);
  const cardHeight = galleryCardHeight(gridWidth, columns);

  /* The design comes with the run's summary; runs whose summary predates it
   * fall back to the batch snapshot's sweep_config. */
  const axes = useMemo(
    () =>
      sensitivityAxes(summary) ??
      sensitivityAxes(isBatchSnapshot(rawSnapshot) ? rawSnapshot.sweep_config : null),
    [summary, rawSnapshot],
  );

  const labels = useMemo(() => {
    const out: Record<string, string> = {};
    for (const p of batchSweepParameters(rawSnapshot)) {
      out[p.key] = p.unit ? `${p.label} (${p.unit})` : p.label;
    }
    for (const a of axes ?? []) {
      if (!out[a.key]) out[a.key] = a.unit ? `${a.label} (${a.unit})` : a.label;
    }
    return out;
  }, [rawSnapshot, axes]);

  const location = summary.location_summary ?? null;
  const series = useMemo(() => summary.series ?? [], [summary.series]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- prefs: the option units follow the viewer's units
  const options = useMemo(() => metricOptions(series), [series, prefs]);
  const [picked, setPicked] = useState("peak_b");
  const metric = options.some((o) => o.key === picked) ? picked : (options[0]?.key ?? "peak_b");
  const field = metricField(metric, prefs);

  /* The tornado in the viewer's units: its values scaled, its % changes and
   * elasticities unchanged. */
  const tornado = useMemo(
    () => (axes ? scaleTornado(tornadoData(series, axes, metric), displayValue(1, field.unit, prefs).value) : null),
    [axes, series, metric, field.unit, prefs],
  );

  const charts = useMemo(() => {
    const out: PlotData[] = [];
    if (axes) {
      const spider = buildSpiderChart(series, axes, metric);
      if (spider) out.push(spider);
      return out;
    }
    // A location batch sweeps no parameter, so its chart comes from the
    // transect summary instead. Both are drawn when both exist.
    if (location) {
      const along = buildLocationChart(location, metric, series);
      if (along) out.push(along);
    }
    const primary = buildBatchChart(summary, metric, labels, "primary");
    if (primary) out.push(primary);
    const heat = buildBatchChart(summary, metric, labels, "heatmap");
    if (heat) out.push({ ...heat, colorscale: colorscale ?? heat.colorscale });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- prefs: a level metric's label names the level in the viewer's unit
  }, [axes, series, metric, location, summary, labels, colorscale, prefs]);

  const sweptKeys = summary.swept_keys ?? [];
  const sweptValue = location
    ? `Dates: ${location.series?.length ?? 0}; By ${location.x_key === "run_number" ? "run" : "distance"}`
    : sweptKeys.length
      ? sweptKeys.map((k) => (labels[k] ?? k).replace(/\s*\([^()]*\)$/, "")).join(", ")
      : "—";

  return (
    <div ref={gridRef} className="min-w-0 space-y-4">
      {/* Headline numbers */}
      <div className="ui-card grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-x-6 gap-y-3 px-4 py-3">
        <Stat label="Runs" value={String(summary.total ?? 0)} tip="How many runs this batch analysis covers." />
        <Stat label="Done" value={String(summary.done ?? 0)} tip="Runs that finished and have results." />
        <Stat
          label="Failed"
          value={String(summary.failed ?? 0)}
          tip="Runs that stopped with an error. The Results tab gives the reason for each."
        />
        {(summary.cancelled ?? 0) > 0 && (
          <Stat label="Cancelled" value={String(summary.cancelled)} tip="Runs not computed because the batch was stopped." />
        )}
        <Stat
          label="Peak |B| max"
          tip="The highest peak |B| of any run in the batch: the worst case across the sweep."
          {...peakStat(summary.peak_b_max)}
        />
        <Stat
          label="Peak |B| min"
          tip="The lowest peak |B| of any run in the batch: the best case across the sweep."
          {...peakStat(summary.peak_b_min)}
        />
        <Stat
          label={location ? "Transect" : axes ? "Varied one at a time" : "Swept"}
          value={sweptValue}
          tip={
            location
              ? "The batch follows a route at one or more dates. The charts plot results along it."
              : axes
                ? "Each parameter was changed alone, the others held at base, to show which matters most."
                : "The parameters changed between the runs of this batch."
          }
        />
      </div>

      {/* What the charts show */}
      {options.length > 1 && (
        <div className="flex min-w-0 items-center gap-3">
          <span className="ui-label shrink-0">Metric</span>
          <Select
            size="sm"
            className="w-[22rem] min-w-0 max-w-full"
            aria-label="Metric the charts show"
            tip="Choose which result the charts and the sensitivity table show for each run."
            value={metric}
            onValueChange={setPicked}
            groups={toGroup(
              options.map((o) => ({ value: o.key, label: o.unit ? `${o.label} (${o.unit})` : o.label })),
            )}
          />
        </div>
      )}

      {tornado && gridWidth > 0 && (
        <RunBatchTornado
          data={tornado}
          metricLabel={field.label}
          metricUnit={displayUnit(field.unit, prefs)}
          precision={field.precision ?? 4}
          runName={runName}
        />
      )}

      {/* Charts */}
      {charts.length === 0 ? (
        !tornado && (
          <p className="ui-card px-4 py-6 text-center text-body text-ink-3">
            Not enough successful runs to draw a summary chart.
          </p>
        )
      ) : (
        <div
          className="grid items-start gap-4"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {(gridWidth > 0 ? charts : []).map((chart, i) => (
            <RunPlotCard
              key={`${chart.title}-${i}`}
              plotKey={slug(chart.title) || `summary-${i + 1}`}
              plot={chart}
              runName={runName}
              cardHeight={cardHeight}
            />
          ))}
        </div>
      )}
    </div>
  );
}
