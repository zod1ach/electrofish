/**
 * Derived views in words and on the plot.
 *
 * A derived view is a slice, a threshold or a comparison made from one of a
 * run's plots, kept as a small recipe (`types/views.ts`) and computed again on
 * load (`lib/plot-ops.ts`). This module says what each one is, in the words
 * its card shows ("|B| along y = 0.25 m"), draws where a slice runs on its
 * source plot, turns a click on that plot into a slice position, and groups
 * the views under the plots they came from.
 *
 * Pure: no DOM.
 */

import type { PlotData, PlotGuide } from "@/components/plot/types";
import {
  circleRadiusBounds,
  fmtNum,
  gridCentre,
  heatmapExtent,
  rayLength,
  splitLabel,
} from "@/lib/plot-ops";
import { phraseCase } from "@/lib/text-case";
import { displayValue } from "@/lib/unit-prefs";
import type { Run, RunPlots } from "@/types/runs";
import type { SliceMode, SliceRecipe, ThresholdOp, ThresholdStats, ViewKind, ViewRecipe } from "@/types/views";

export type AnalyseTool = "slice" | "threshold" | "compare";

/** The tool a recipe is made with. */
export function toolOf(kind: ViewKind): AnalyseTool {
  if (kind === "slice") return "slice";
  if (kind === "threshold") return "threshold";
  return "compare";
}

/* ── In words ── */

export interface ViewDescription {
  /** Kind of view, for its badge. */
  kind: "Slice" | "Threshold" | "Overlay" | "Difference" | "Side by side";
  /** What the card shows. */
  title: string;
  /** One line of detail under it. */
  detail: string;
}

/** The short name of what a plot shows: "|B|", "Angle", else its title. */
export function quantityName(plot: PlotData | null | undefined, fallback: string): string {
  if (!plot) return fallback;
  const z = splitLabel(plot.zlabel).name;
  const y = splitLabel(plot.ylabel).name;
  return phraseCase(z || (plot.type === "heatmap" ? "" : y) || plot.title || fallback);
}

const withUnit = (value: number | undefined, unit: string) => `${fmtNum(value ?? 0)}${unit ? ` ${unit}` : ""}`;

/** Threshold tests in words. */
export const OP_WORDS: Record<ThresholdOp, string> = {
  ">": "above",
  ">=": "at or above",
  "<": "below",
  "<=": "at or below",
  between: "between",
};

/** What a recipe makes, as its card names it. */
export function describeView(
  recipe: ViewRecipe,
  plots: RunPlots,
  runName: string,
  otherRuns: Record<string, Run | null>,
): ViewDescription {
  const source = plots[recipe.source] ?? null;
  const name = quantityName(source, recipe.source);
  const sourceTitle = phraseCase(source?.title || recipe.source);
  const nameOf = (id: string) => otherRuns[id]?.name ?? "a run that is no longer available";
  const xUnit = source ? splitLabel(source.xlabel).unit : "";
  const yUnit = source ? splitLabel(source.ylabel).unit : "";

  switch (recipe.kind) {
    case "slice": {
      const samples = `${recipe.samples} samples`;
      switch (recipe.mode) {
        case "h":
          return { kind: "Slice", title: `${name} along y = ${withUnit(recipe.c, yUnit)}`, detail: `Horizontal line, ${samples}` };
        case "v":
          return { kind: "Slice", title: `${name} along x = ${withUnit(recipe.c, xUnit)}`, detail: `Vertical line, ${samples}` };
        case "ray":
          return {
            kind: "Slice",
            title: `${name} along a ray at ${fmtNum(recipe.theta ?? 0)}°`,
            detail: `From the centre outwards, ${samples}`,
          };
        case "circle":
          return {
            kind: "Slice",
            title: `${name} around a circle of radius ${withUnit(recipe.r, xUnit || "m")}`,
            detail: `Around the centre, ${samples}`,
          };
        case "segment":
          return {
            kind: "Slice",
            title: `${name} along a drawn line`,
            detail: `From (${fmtNum(recipe.x0 ?? 0)}, ${fmtNum(recipe.y0 ?? 0)}) to (${fmtNum(recipe.x1 ?? 0)}, ${fmtNum(
              recipe.y1 ?? 0,
            )})${xUnit ? ` ${xUnit}` : ""}, ${samples}`,
          };
      }
      break;
    }
    case "threshold": {
      // The recipe keeps its level in the plot's stored unit; it is said in the viewer's.
      const stored = source ? splitLabel(source.zlabel).unit : "";
      const shown = (v: number) => displayValue(v, stored).value;
      const unit = displayValue(0, stored).unit;
      const test =
        recipe.op === "between"
          ? `between ${fmtNum(shown(Math.min(recipe.value, recipe.upper ?? recipe.value)))} and ${withUnit(
              shown(Math.max(recipe.value, recipe.upper ?? recipe.value)),
              unit,
            )}`
          : `${OP_WORDS[recipe.op]} ${withUnit(shown(recipe.value), unit)}`;
      return { kind: "Threshold", title: `${name} ${test}`, detail: "Only the area that passes is coloured" };
    }
    case "compare-lines":
      return {
        kind: "Overlay",
        title: `${sourceTitle} in ${recipe.others.length + 1} runs`,
        detail: `${runName} with ${recipe.others.map(nameOf).join(", ")}`,
      };
    case "compare-diff":
      return { kind: "Difference", title: `${sourceTitle}, difference`, detail: `${runName} minus ${nameOf(recipe.other)}` };
    case "compare-side":
      return {
        kind: "Side by side",
        title: `${sourceTitle}, side by side`,
        detail: `${runName} and ${nameOf(recipe.other)} on one colour range`,
      };
  }
  return { kind: "Slice", title: sourceTitle, detail: "" };
}

/** A share of the map: "25.3 %", never "0.0 %" for a sliver nor "100.0 %" for nearly all. */
export function formatShare(share: number): string {
  if (!(share > 0)) return "0 %";
  if (share >= 1) return "100 %";
  const pct = share * 100;
  if (pct < 0.1) return "< 0.1 %";
  if (pct > 99.9) return "> 99.9 %";
  return `${pct.toFixed(1)} %`;
}

/**
 * The numbers under a threshold, as label and value: share, area, highest,
 * lowest. `unit` is the plot's stored unit; the values are shown in the
 * viewer's.
 */
export function thresholdFacts(stats: ThresholdStats, unit: string): [string, string][] {
  const value = (v: number | null) => {
    if (v === null) return "—";
    const shown = displayValue(v, unit);
    return `${fmtNum(shown.value, 5)}${shown.unit ? ` ${shown.unit}` : ""}`;
  };
  return [
    ["Share of the map", formatShare(stats.share)],
    ["Area", stats.areaM2 === null ? `${stats.cells.toLocaleString()} grid points` : `${fmtNum(stats.areaM2, 4)} m²`],
    ["Highest", value(stats.max)],
    ["Lowest", value(stats.min)],
  ];
}

/* ── On the plot ── */

export type { PlotGuide };

/** Where a slice samples its source map. */
export function sliceGuide(plot: PlotData, recipe: Pick<SliceRecipe, "mode" | "c" | "theta" | "r" | "x0" | "y0" | "x1" | "y1">): PlotGuide | null {
  const e = heatmapExtent(plot);
  if (!e) return null;
  const [x0, x1] = e.x;
  const [y0, y1] = e.y;
  const [cx, cy] = gridCentre(plot) ?? [(x0 + x1) / 2, (y0 + y1) / 2];
  switch (recipe.mode) {
    case "h":
      return { kind: "hline", y: Math.max(y0, Math.min(y1, recipe.c ?? 0)) };
    case "v":
      return { kind: "vline", x: Math.max(x0, Math.min(x1, recipe.c ?? 0)) };
    case "ray": {
      const theta = recipe.theta ?? 0;
      const length = rayLength(cx, cy, x0, x1, y0, y1, theta);
      const a = (theta * Math.PI) / 180;
      return { kind: "segment", x0: cx, y0: cy, x1: cx + length * Math.cos(a), y1: cy + length * Math.sin(a) };
    }
    case "circle":
      return { kind: "circle", cx, cy, r: Math.max(0, recipe.r ?? 1) };
    case "segment":
      return { kind: "segment", x0: recipe.x0 ?? 0, y0: recipe.y0 ?? 0, x1: recipe.x1 ?? 0, y1: recipe.y1 ?? 0 };
  }
}

/** The slice position a click at (x, y) on the source map sets, for each mode. */
export function slicePick(mode: SliceMode, x: number, y: number, plot: PlotData): Partial<SliceRecipe> {
  const e = heatmapExtent(plot);
  const [cx, cy] = gridCentre(plot) ?? (e ? [(e.x[0] + e.x[1]) / 2, (e.y[0] + e.y[1]) / 2] : [0, 0]);
  const round = (v: number) => Number(v.toPrecision(4));
  switch (mode) {
    case "h":
      return { c: round(y) };
    case "v":
      return { c: round(x) };
    case "ray": {
      let deg = (Math.atan2(y - cy, x - cx) * 180) / Math.PI;
      if (deg < 0) deg += 360;
      return { theta: Number(deg.toFixed(1)) };
    }
    case "circle": {
      const bounds = circleRadiusBounds(plot);
      const r = Math.hypot(x - cx, y - cy);
      return { r: round(bounds ? Math.min(Math.max(r, bounds.max * 1e-3), bounds.max) : r) };
    }
    case "segment":
      return {};
  }
}

/* ── Grouped by source ── */

export interface ViewGroup {
  source: string;
  views: ViewRecipe[];
}

/**
 * The views under the plots they came from: the groups in the order the plots
 * appear in the gallery, then any whose plot is gone; within a group, the
 * order they were made in.
 */
export function groupBySource(views: ViewRecipe[], plotOrder: string[]): ViewGroup[] {
  const groups = new Map<string, ViewRecipe[]>();
  for (const view of views) {
    const list = groups.get(view.source);
    if (list) list.push(view);
    else groups.set(view.source, [view]);
  }
  const rank = (source: string) => {
    const i = plotOrder.indexOf(source);
    return i < 0 ? plotOrder.length : i;
  };
  return [...groups.entries()]
    .map(([source, list]) => ({ source, views: list }))
    .sort((a, b) => rank(a.source) - rank(b.source));
}

/** `views` with the recipe `id` replaced by `next` (keeping its id and place). */
export function replaceView(views: ViewRecipe[], id: string, next: ViewRecipe): ViewRecipe[] {
  return views.map((view) => (view.id === id ? { ...next, id } : view));
}
