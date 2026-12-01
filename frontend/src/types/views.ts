/**
 * Derived-view recipes for the Plot Tools.
 *
 * A *recipe* is the small, serialisable description of a tool application
 * (slice / threshold / compare). Recipes — not the resulting data — are what
 * gets persisted in the `runs.views` JSON column; the frontend recomputes each
 * view from the stored plots with `lib/plot-ops.ts` on load.
 *
 * Pure types plus two tiny constant arrays: no runtime dependencies.
 */

import type { PlotData } from "@/components/D3Plot";

/* ── Enumerations ── */

/**
 * Slice mode: horizontal (y = c), vertical (x = c), ray from centre, circle of
 * radius r — or `segment`, a line drawn on the plot with the Measure tool.
 */
export type SliceMode = "h" | "v" | "ray" | "circle" | "segment";

export type ThresholdOp = ">" | ">=" | "<" | "<=" | "between";

export type ViewKind =
  | "slice"
  | "threshold"
  | "compare-lines"
  | "compare-diff"
  | "compare-side";

/** Maximum number of recipes the backend will store for one run. */
export const MAX_VIEWS = 50;

/* ── Recipes ── */

/**
 * Slice of a heatmap.
 * - `h`  uses `c` as the y position, `v` uses `c` as the x position,
 * - `ray` uses `theta` (degrees, 0 = +x, counter-clockwise),
 * - `circle` uses `r` (metres from the grid centre) and yields a polar plot.
 */
export interface SliceRecipe {
  id: string;
  kind: "slice";
  /** Plot key in the current run. */
  source: string;
  mode: SliceMode;
  c?: number;
  theta?: number;
  r?: number;
  /** `segment`: the drawn line's end points, in data units. */
  x0?: number;
  y0?: number;
  x1?: number;
  y1?: number;
  samples: number;
}

/** Mask of a heatmap: cells failing the test become null. */
export interface ThresholdRecipe {
  id: string;
  kind: "threshold";
  source: string;
  op: ThresholdOp;
  value: number;
  /** Upper bound, only for `between`. */
  upper?: number;
}

/** Overlay of the same plot key across several runs. */
export interface CompareLinesRecipe {
  id: string;
  kind: "compare-lines";
  source: string;
  /** Run ids of the other runs, in overlay order (up to 5 — 6 series total). */
  others: string[];
}

/** Difference heatmap: this run minus the other run, same grid required. */
export interface CompareDiffRecipe {
  id: string;
  kind: "compare-diff";
  source: string;
  /** Run id. */
  other: string;
}

/** Two cards rendered together on a shared colour range. */
export interface CompareSideRecipe {
  id: string;
  kind: "compare-side";
  source: string;
  /** Run id. */
  other: string;
}

export type ViewRecipe =
  | SliceRecipe
  | ThresholdRecipe
  | CompareLinesRecipe
  | CompareDiffRecipe
  | CompareSideRecipe;

/* ── Computed output ── */

/** Footer numbers for a threshold card. */
export interface ThresholdStats {
  /** Values passing the test, in the window. */
  cells: number;
  /** Values in the window (not those inside a cable, nor a polar mesh's margin). */
  total: number;
  /** The passing share of the map, 0–1, by area. */
  share: number;
  /** Passing area in m², or null when the axes are not in metres. */
  areaM2: number | null;
  /** Extrema inside the mask. */
  max: number | null;
  min: number | null;
}

/**
 * A recipe plus what it currently evaluates to.
 *
 * `plot` is null when the view cannot be computed (missing source plot, a
 * compare target that no longer exists, incompatible grids); `error` then
 * carries the message to show on the card.
 *
 * `secondary` is only used by `compare-side`, which renders two plots.
 */
export interface DerivedView {
  recipe: ViewRecipe;
  plot: PlotData | null;
  secondary?: PlotData | null;
  stats?: ThresholdStats;
  error?: string;
}

/* ── Guards ── */
