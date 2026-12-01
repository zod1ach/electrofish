/**
 * Plot operations — the maths behind the Plot Tools (slice, threshold, compare,
 * polar view, CSV export).
 *
 * Every function here is a pure transform of `PlotData` values: no React, no d3,
 * no DOM. (`downloadCsv` is the single exception — it has to touch the document
 * to trigger a browser download.) That keeps the tools testable outside a
 * browser and lets the UI layer recompute derived views cheaply on every load.
 *
 * Conventions used throughout:
 * - Heatmaps are `z[row][col]` with `row ↔ y`, `col ↔ x`, both axis arrays
 *   ascending — or on a graded polar mesh (`mesh: "polar"`,
 *   `z[i_theta][i_r]`, see `polar-mesh.ts`). Every operation here accepts
 *   both; `heatmapGrid` alone is grid-only. `null` means "no value" (e.g.
 *   inside the cable) and must stay null through every operation — never 0.
 * - Angles are degrees, θ = 0 at +x (east), increasing counter-clockwise, so
 *   `x = cx + r·cos θ`, `y = cy + r·sin θ` (matches the backend convention).
 */

import type { PlotData } from "@/components/D3Plot";
import type { SliceRecipe, ThresholdRecipe, ThresholdStats } from "@/types/views";
import { isPolarMesh, polarGrid, samplePolar, shownAreas } from "./polar-mesh";

/* ── Palette ─────────────────────────────────────────────────────────────── */

/** Same accent as `D3Plot` / the backend plot helpers. */
export const ACCENT = "#CCFF00";

/** Overlay series colours, up to the 6-series overlay cap. */
export const SERIES_COLORS: readonly string[] = [
  "#CCFF00",
  "#60a5fa",
  "#f472b6",
  "#fbbf24",
  "#a78bfa",
  "#34d399",
];

/** Diverging scale used by difference heatmaps. */
export const DIFF_COLORSCALE = "RdBu_r";

/* ── Recipe input shapes ─────────────────────────────────────────────────── */

/** What `sliceHeatmap` needs — a full `SliceRecipe` satisfies it. */
export type SliceSpec = Pick<SliceRecipe, "mode"> &
  Partial<Pick<SliceRecipe, "c" | "theta" | "r" | "samples" | "x0" | "y0" | "x1" | "y1">>;

/** What `thresholdHeatmap` needs — a full `ThresholdRecipe` satisfies it. */
export type ThresholdSpec = Pick<ThresholdRecipe, "op" | "value"> &
  Partial<Pick<ThresholdRecipe, "upper">>;

/** Default / clamp bounds for the samples field. */
export const SAMPLES_DEFAULT = 200;
export const SAMPLES_MIN = 2;
export const SAMPLES_MAX = 2000;

/* ── Small helpers ───────────────────────────────────────────────────────── */

function isNum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Compact number for titles and chips: no trailing zeros, sane precision. */
export function fmtNum(value: number, precision = 6): string {
  if (!Number.isFinite(value)) return "—";
  if (value !== 0 && (Math.abs(value) >= 1e5 || Math.abs(value) < 1e-4)) {
    return value.toExponential(3);
  }
  return String(Number(value.toPrecision(precision)));
}

/** `"|B| (µT)"` → `{ name: "|B|", unit: "µT" }`. */
export function splitLabel(label: string | undefined): { name: string; unit: string } {
  const text = (label ?? "").trim();
  const match = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(text);
  if (match) return { name: match[1].trim(), unit: match[2].trim() };
  return { name: text, unit: "" };
}

/** Filename-safe slug, same rule as the Plots tab PNG export. */
export function slug(text: string): string {
  return text.replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "plot";
}

/** Unique-enough id for a new derived view. */
let viewSeq = 0;
export function newViewId(): string {
  viewSeq += 1;
  return `v${Date.now().toString(36)}${viewSeq.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function clampSamples(samples: number | undefined): number {
  const n = Math.round(Number(samples ?? SAMPLES_DEFAULT));
  if (!Number.isFinite(n)) return SAMPLES_DEFAULT;
  return Math.max(SAMPLES_MIN, Math.min(SAMPLES_MAX, n));
}

/** `n` evenly spaced values from `a` to `b` inclusive. */
function linspace(a: number, b: number, n: number): number[] {
  if (n <= 1) return [a];
  const out = new Array<number>(n);
  const step = (b - a) / (n - 1);
  for (let i = 0; i < n; i++) out[i] = a + i * step;
  return out;
}

/* ── Grid access ─────────────────────────────────────────────────────────── */

export interface HeatmapGrid {
  /** Column coordinates, ascending. */
  xs: number[];
  /** Row coordinates, ascending. */
  ys: number[];
  /** `z[row][col]`. */
  z: (number | null)[][];
  ncols: number;
  nrows: number;
}

/**
 * Validated view of a rectangular-grid heatmap, or null when the plot is not
 * one (a polar-mesh map included — use `heatmapExtent` / `heatmapZ` /
 * `sampleBilinear`, which accept both).
 */
export function heatmapGrid(plot: PlotData | null | undefined): HeatmapGrid | null {
  if (!plot || plot.type !== "heatmap" || isPolarMesh(plot)) return null;
  const xs = (plot.x ?? []) as number[];
  const ys = (plot.y ?? []) as number[];
  const z = plot.z;
  if (!Array.isArray(xs) || !Array.isArray(ys) || !Array.isArray(z)) return null;
  if (xs.length < 2 || ys.length < 2 || z.length !== ys.length) return null;
  return { xs, ys, z, ncols: xs.length, nrows: ys.length };
}

/** Index of the cell containing `v` in the ascending array `arr`, or -1 if outside. */
function cellIndex(arr: number[], v: number): number {
  const n = arr.length;
  if (!isNum(v) || v < arr[0] || v > arr[n - 1]) return -1;
  // Binary search for the last index with arr[i] <= v.
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (arr[mid] <= v) lo = mid;
    else hi = mid - 1;
  }
  return Math.min(lo, n - 2);
}

/** The x / y range a heatmap covers (grid ends, or the polar mesh's window). */
export function heatmapExtent(
  plot: PlotData | null | undefined,
): { x: [number, number]; y: [number, number] } | null {
  const pg = polarGrid(plot);
  if (pg) return { x: pg.x, y: pg.y };
  const g = heatmapGrid(plot);
  if (!g) return null;
  return { x: [g.xs[0], g.xs[g.ncols - 1]], y: [g.ys[0], g.ys[g.nrows - 1]] };
}

/** The value array of a heatmap of either kind, or null. */
export function heatmapZ(plot: PlotData | null | undefined): (number | null)[][] | null {
  const pg = polarGrid(plot);
  if (pg) return pg.z;
  return heatmapGrid(plot)?.z ?? null;
}

/**
 * The cable axis: the polar mesh's centre, or the centre of a grid window
 * (the symmetric cross sections are centred on the cable).
 */
export function gridCentre(plot: PlotData): [number, number] | null {
  const pg = polarGrid(plot);
  if (pg) return [pg.cx, pg.cy];
  const e = heatmapExtent(plot);
  if (!e) return null;
  return [(e.x[0] + e.x[1]) / 2, (e.y[0] + e.y[1]) / 2];
}

/** Round to 3 significant figures — the precision the radius field offers. */
function round3(value: number): number {
  return Number(value.toPrecision(3));
}

/**
 * Radius bounds for a circle (azimuthal) slice of a heatmap.
 *
 * `max` is the largest radius whose whole circle stays inside the window: the
 * smaller of the two half-extents measured from the grid centre. `default` is
 * half of that, rounded to 3 s.f. — deliberately *not* the window edge, where
 * the bilinear sample straddles the last cell and its interpolation noise
 * swamps the physical azimuthal ripple.
 *
 * Returns null when the plot is not a usable grid or the window is degenerate.
 */
export function circleRadiusBounds(
  plot: PlotData | null | undefined,
): { max: number; default: number } | null {
  const e = heatmapExtent(plot);
  const centre = plot ? gridCentre(plot) : null;
  if (!e || !centre) return null;
  const [cx, cy] = centre;
  const ex = Math.min(Math.abs(e.x[0] - cx), Math.abs(e.x[1] - cx));
  const ey = Math.min(Math.abs(e.y[0] - cy), Math.abs(e.y[1] - cy));
  const max = Math.min(ex, ey);
  if (!isNum(max) || max <= 0) return null;
  return { max, default: round3(max / 2) };
}

/**
 * Bilinear sample of a heatmap at world coordinates (x, y).
 *
 * Returns null when the point falls outside the grid **or** when any of the
 * four surrounding samples is null/non-finite — a hole in the data must stay a
 * hole, it must never be smeared into a plausible-looking number. A polar
 * mesh is interpolated in its own (r, θ) coordinates.
 */
export function sampleBilinear(
  plot: PlotData | null | undefined,
  x: number,
  y: number,
): number | null {
  const pg = polarGrid(plot);
  if (pg) return samplePolar(pg, x, y);
  const g = heatmapGrid(plot);
  if (!g) return null;

  const i = cellIndex(g.xs, x);
  const j = cellIndex(g.ys, y);
  if (i < 0 || j < 0) return null;

  const x0 = g.xs[i];
  const x1 = g.xs[i + 1];
  const y0 = g.ys[j];
  const y1 = g.ys[j + 1];
  const tx = x1 === x0 ? 0 : (x - x0) / (x1 - x0);
  const ty = y1 === y0 ? 0 : (y - y0) / (y1 - y0);

  const row0 = g.z[j];
  const row1 = g.z[j + 1];
  if (!row0 || !row1) return null;

  const z00 = row0[i];
  const z01 = row0[i + 1];
  const z10 = row1[i];
  const z11 = row1[i + 1];
  if (!isNum(z00) || !isNum(z01) || !isNum(z10) || !isNum(z11)) return null;

  const bottom = z00 + (z01 - z00) * tx;
  const top = z10 + (z11 - z10) * tx;
  return bottom + (top - bottom) * ty;
}

/** Distance from (cx, cy) to the edge of the grid window along `thetaDeg`. */
export function rayLength(
  cx: number,
  cy: number,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  thetaDeg: number,
): number {
  const a = (thetaDeg * Math.PI) / 180;
  const dx = Math.cos(a);
  const dy = Math.sin(a);
  let tMax = Infinity;
  if (Math.abs(dx) > 1e-12) tMax = Math.min(tMax, (dx > 0 ? x1 - cx : x0 - cx) / dx);
  if (Math.abs(dy) > 1e-12) tMax = Math.min(tMax, (dy > 0 ? y1 - cy : y0 - cy) / dy);
  return Number.isFinite(tMax) ? Math.max(0, tMax) : 0;
}

/* ── Slice ───────────────────────────────────────────────────────────────── */

/** Points along a drawn segment: distance from the start and the x/y of each sample. */
export function segmentPoints(
  spec: Pick<SliceSpec, "x0" | "y0" | "x1" | "y1" | "samples">,
): { d: number[]; xs: number[]; ys: number[] } {
  const samples = clampSamples(spec.samples);
  const [ax, ay, bx, by] = [spec.x0 ?? 0, spec.y0 ?? 0, spec.x1 ?? 0, spec.y1 ?? 0].map(Number);
  const length = Math.hypot(bx - ax, by - ay);
  const t = linspace(0, 1, samples);
  return {
    d: t.map((f) => f * length),
    xs: t.map((f) => ax + f * (bx - ax)),
    ys: t.map((f) => ay + f * (by - ay)),
  };
}

/**
 * CSV of a heatmap sampled along a drawn segment: one row per sample with its
 * position, distance from the start of the line and the value there.
 */
export function segmentToCsv(
  plot: PlotData,
  spec: Pick<SliceSpec, "x0" | "y0" | "x1" | "y1" | "samples">,
): string {
  const { d, xs, ys } = segmentPoints(spec);
  const xUnit = splitLabel(plot.xlabel).unit;
  const header = [
    csvField(plot.xlabel || "x"),
    csvField(plot.ylabel || "y"),
    csvField(xUnit ? `Distance along line (${xUnit})` : "Distance along line"),
    csvField(plot.zlabel ?? "Value"),
  ].join(",");
  const lines = [header];
  for (let i = 0; i < d.length; i++) {
    lines.push(`${csvNum(xs[i])},${csvNum(ys[i])},${csvNum(d[i])},${csvNum(sampleBilinear(plot, xs[i], ys[i]))}`);
  }
  return lines.join("\n");
}

/**
 * Slice a heatmap into a line (h / v / ray) or a polar plot (circle).
 *
 * Positions are clamped into the grid window. Samples that miss the data
 * (outside the grid, or next to a null) become null, which the renderers draw
 * as gaps.
 */
export function sliceHeatmap(plot: PlotData, spec: SliceSpec): PlotData {
  const extent = heatmapExtent(plot);
  const samples = clampSamples(spec.samples);
  const zlabel = plot.zlabel ?? "Value";
  const base: PlotData = {
    type: "line",
    title: plot.title,
    xlabel: plot.xlabel,
    ylabel: zlabel,
    color: plot.color ?? ACCENT,
    x: [],
    y: [],
  };
  if (!extent) return base;

  const [x0, x1] = extent.x;
  const [y0, y1] = extent.y;
  const xUnit = splitLabel(plot.xlabel).unit;
  const yUnit = splitLabel(plot.ylabel).unit;

  if (spec.mode === "h") {
    const c = Math.max(y0, Math.min(y1, Number(spec.c ?? 0)));
    const xsOut = linspace(x0, x1, samples);
    return {
      ...base,
      x: xsOut,
      y: xsOut.map((xi) => sampleBilinear(plot, xi, c)),
      xlabel: plot.xlabel,
      title: `${plot.title}: Slice at y = ${fmtNum(c)}${yUnit ? ` ${yUnit}` : ""}`,
    };
  }

  if (spec.mode === "v") {
    const c = Math.max(x0, Math.min(x1, Number(spec.c ?? 0)));
    const ysOut = linspace(y0, y1, samples);
    return {
      ...base,
      x: ysOut,
      y: ysOut.map((yi) => sampleBilinear(plot, c, yi)),
      xlabel: plot.ylabel,
      title: `${plot.title}: Slice at x = ${fmtNum(c)}${xUnit ? ` ${xUnit}` : ""}`,
    };
  }

  if (spec.mode === "segment") {
    const { d, xs, ys } = segmentPoints(spec);
    return {
      ...base,
      x: d,
      y: d.map((_, i) => sampleBilinear(plot, xs[i], ys[i])),
      xlabel: xUnit ? `Distance along line (${xUnit})` : "Distance along line",
      title: `${plot.title}: Along a drawn line`,
      subtitle:
        `from (${fmtNum(spec.x0 ?? 0)}, ${fmtNum(spec.y0 ?? 0)}) to ` +
        `(${fmtNum(spec.x1 ?? 0)}, ${fmtNum(spec.y1 ?? 0)})${xUnit ? ` ${xUnit}` : ""}`,
    };
  }

  const [cx, cy] = gridCentre(plot) ?? [(x0 + x1) / 2, (y0 + y1) / 2];

  if (spec.mode === "ray") {
    const theta = Number(spec.theta ?? 0);
    const a = (theta * Math.PI) / 180;
    const rMax = rayLength(cx, cy, x0, x1, y0, y1, theta);
    const rs = linspace(0, rMax, samples);
    return {
      ...base,
      x: rs,
      y: rs.map((r) => sampleBilinear(plot, cx + r * Math.cos(a), cy + r * Math.sin(a))),
      xlabel: xUnit ? `r (${xUnit})` : "r",
      title: `${plot.title}: Ray from the centre at θ = ${fmtNum(theta)}°`,
    };
  }

  /* circle → polar; θ from 0 inclusive to 360 exclusive */
  const rr = Math.max(0, Number(spec.r ?? 1));
  const step = 360 / samples;
  const theta: number[] = new Array(samples);
  const values: (number | null)[] = new Array(samples);
  for (let k = 0; k < samples; k++) {
    const deg = k * step;
    const a = (deg * Math.PI) / 180;
    theta[k] = deg;
    values[k] = sampleBilinear(plot, cx + rr * Math.cos(a), cy + rr * Math.sin(a));
  }
  return {
    type: "polar",
    title: `${plot.title}: Around the centre at r = ${fmtNum(rr)} m`,
    subtitle: `r = ${fmtNum(rr)} m from cable axis`,
    xlabel: "θ (°)",
    ylabel: zlabel,
    rlabel: zlabel,
    color: plot.color ?? ACCENT,
    theta,
    r: values,
    // Legacy keys so the Linear toggle and CSV export work without a branch.
    x: theta,
    y: values,
  };
}

/* ── Threshold ───────────────────────────────────────────────────────────── */

const QUANTILE_BINS = 4096;

/**
 * The value below which a share `q` of the weight lies; NaN values and
 * weights ≤ 0 are skipped, and no weights weigh every value alike. A histogram
 * finds the bin the quantile falls in, then only that bin's values are sorted,
 * so a mesh of a few hundred thousand nodes stays quick.
 */
export function weightedQuantile(values: ArrayLike<number>, weights: ArrayLike<number> | null, q: number): number | null {
  const n = values.length;
  const weightOf = (k: number) => (weights ? weights[k] : 1);
  let lo = Infinity;
  let hi = -Infinity;
  let total = 0;
  for (let k = 0; k < n; k++) {
    const v = values[k];
    const w = weightOf(k);
    if (!Number.isFinite(v) || !(w > 0)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
    total += w;
  }
  if (!(total > 0)) return null;
  if (hi === lo) return lo;
  const target = Math.min(1, Math.max(0, q)) * total;
  const scale = QUANTILE_BINS / (hi - lo);
  const binOf = (v: number) => Math.min(QUANTILE_BINS - 1, Math.floor((v - lo) * scale));
  const bins = new Float64Array(QUANTILE_BINS);
  for (let k = 0; k < n; k++) {
    const v = values[k];
    const w = weightOf(k);
    if (Number.isFinite(v) && w > 0) bins[binOf(v)] += w;
  }
  let before = 0;
  let bin = QUANTILE_BINS - 1;
  for (let b = 0; b < QUANTILE_BINS; b++) {
    if (before + bins[b] >= target) {
      bin = b;
      break;
    }
    before += bins[b];
  }
  const inBin: [number, number][] = [];
  for (let k = 0; k < n; k++) {
    const v = values[k];
    const w = weightOf(k);
    if (Number.isFinite(v) && w > 0 && binOf(v) === bin) inBin.push([v, w]);
  }
  inBin.sort((p, s) => p[0] - s[0]);
  let acc = before;
  for (const [v, w] of inBin) {
    acc += w;
    if (acc >= target) return v;
  }
  return inBin.length ? inBin[inBin.length - 1][0] : hi;
}

/**
 * The value below which a share `q` of the map lies, by area: a graded polar
 * mesh puts most of its nodes next to the conductors, so a share of the nodes
 * would describe the mesh rather than the picture.
 */
export function mapQuantile(plot: PlotData | null | undefined, q: number): number | null {
  const z = heatmapZ(plot);
  if (!z || !plot) return null;
  const ncols = z[0]?.length ?? 0;
  const values = new Float64Array(z.length * ncols);
  z.forEach((row, i) => {
    for (let j = 0; j < ncols; j++) {
      const v = row?.[j];
      values[i * ncols + j] = isNum(v) ? v : NaN;
    }
  });
  const pg = polarGrid(plot);
  return weightedQuantile(values, pg ? shownAreas(pg) : null, q);
}

function opText(spec: ThresholdSpec, unit: string): string {
  const suffix = unit ? ` ${unit}` : "";
  if (spec.op === "between") {
    return `between ${fmtNum(spec.value)} and ${fmtNum(spec.upper ?? spec.value)}${suffix}`;
  }
  return `${spec.op} ${fmtNum(spec.value)}${suffix}`;
}

function passes(value: number, spec: ThresholdSpec): boolean {
  const upper = spec.upper ?? spec.value;
  switch (spec.op) {
    case ">":
      return value > spec.value;
    case ">=":
      return value >= spec.value;
    case "<":
      return value < spec.value;
    case "<=":
      return value <= spec.value;
    case "between":
      return value >= Math.min(spec.value, upper) && value <= Math.max(spec.value, upper);
  }
}

/**
 * Mask a heatmap: cells failing the test become null (drawn transparent).
 *
 * The colour scale and range are kept so the masked card is directly
 * comparable with the source; contours are dropped because they would trace
 * the mask boundary rather than the field.
 */
export function thresholdHeatmap(
  plot: PlotData,
  spec: ThresholdSpec,
): { plot: PlotData; stats: ThresholdStats } {
  const z = heatmapZ(plot);
  const pg = polarGrid(plot);
  const g = heatmapGrid(plot);
  const { name, unit } = splitLabel(plot.zlabel);
  const title = `${plot.title}: Where ${name || "the value"} ${opText(spec, unit)}`;

  if (!z) {
    return {
      plot: { ...plot, title, contour_levels: undefined },
      stats: { cells: 0, total: 0, share: 0, areaM2: null, max: null, min: null },
    };
  }

  const nrows = z.length;
  const ncols = z[0]?.length ?? 0;
  // What each value shows of the map: a polar node its area in the window,
  // a grid cell the same as every other.
  const weights = pg ? shownAreas(pg) : null;
  const masked: (number | null)[][] = new Array(nrows);
  let cells = 0;
  let total = 0;
  let passing = 0;
  let shown = 0;
  let max: number | null = null;
  let min: number | null = null;

  for (let row = 0; row < nrows; row++) {
    const src = z[row] ?? [];
    const out: (number | null)[] = new Array(ncols);
    for (let col = 0; col < ncols; col++) {
      const v = src[col];
      const w = weights ? weights[row * ncols + col] : 1;
      const counted = isNum(v) && w > 0;
      if (counted) {
        total += 1;
        shown += w;
      }
      if (isNum(v) && passes(v, spec)) {
        // A margin node keeps its value, so the edge of the map still draws.
        out[col] = v;
        if (!counted) continue;
        cells += 1;
        passing += w;
        if (max === null || v > max) max = v;
        if (min === null || v < min) min = v;
      } else {
        out[col] = null;
      }
    }
    masked[row] = out;
  }

  // Area only means something when both axes are metres.
  const inMetres =
    splitLabel(plot.xlabel).unit === "m" && splitLabel(plot.ylabel).unit === "m";
  let areaM2: number | null = null;
  if (inMetres && weights) {
    areaM2 = passing;
  } else if (inMetres && g) {
    const dx = (g.xs[g.ncols - 1] - g.xs[0]) / (g.ncols - 1);
    const dy = (g.ys[g.nrows - 1] - g.ys[0]) / (g.nrows - 1);
    areaM2 = Math.abs(dx * dy) * cells;
  }

  return {
    plot: { ...plot, title, z: masked, contour_levels: undefined },
    stats: { cells, total, share: shown > 0 ? passing / shown : 0, areaM2, max, min },
  };
}

/* ── Compare ─────────────────────────────────────────────────────────────── */

export interface OverlayInput {
  plot: PlotData;
  label: string;
  color?: string;
}

/** Values of a line-ish plot, whichever key they live under. */
function lineValues(plot: PlotData): { x: number[]; y: (number | null)[] } {
  const x = (plot.theta ?? plot.x ?? []) as number[];
  const y = (plot.r ?? plot.y ?? []) as (number | null)[];
  return { x, y };
}

/**
 * Overlay the same plot across runs.
 *
 * Polar inputs (all of them) produce a multi-series polar plot; anything else
 * produces a `multi_line`. Capped at 6 series.
 */
export function overlayLines(inputs: OverlayInput[]): PlotData {
  const list = inputs.filter((i) => i && i.plot).slice(0, SERIES_COLORS.length);
  const first = list[0]?.plot;
  const allPolar = list.length > 0 && list.every((i) => i.plot.type === "polar");

  const title = first ? `${first.title}: Comparison` : "Comparison";

  if (allPolar && first) {
    return {
      type: "polar",
      title,
      subtitle: first.subtitle,
      xlabel: first.xlabel || "θ (°)",
      ylabel: first.rlabel ?? first.ylabel,
      rlabel: first.rlabel ?? first.ylabel,
      polarSeries: list.map((item, i) => {
        const { x, y } = lineValues(item.plot);
        return {
          theta: x,
          r: y,
          label: item.label,
          color: item.color ?? SERIES_COLORS[i % SERIES_COLORS.length],
        };
      }),
    };
  }

  return {
    type: "multi_line",
    title,
    subtitle: first?.subtitle,
    xlabel: first?.xlabel ?? "",
    ylabel: first?.ylabel ?? "",
    series: list.map((item, i) => {
      const { x, y } = lineValues(item.plot);
      return {
        x,
        y,
        label: item.label,
        color: item.color ?? SERIES_COLORS[i % SERIES_COLORS.length],
      };
    }),
  };
}

const GRID_TOL = 1e-9;

function sameAxis(a: number[] | undefined, b: number[] | undefined): boolean {
  if (!a || !b || a.length !== b.length || a.length === 0) return false;
  return (
    Math.abs(a[0] - b[0]) <= GRID_TOL && Math.abs(a[a.length - 1] - b[b.length - 1]) <= GRID_TOL
  );
}

/** Every element equal within 1e-9 — a graded mesh's rings, not just its ends. */
function sameEvery(a: number[] | undefined, b: number[] | undefined): boolean {
  if (!a || !b || a.length !== b.length || a.length === 0) return false;
  for (let i = 0; i < a.length; i++) if (!(Math.abs(a[i] - b[i]) <= GRID_TOL)) return false;
  return true;
}

/**
 * True when two heatmaps share a grid — same axis lengths and endpoints within
 * 1e-9, which pins a uniform grid. A polar mesh is graded, so
 * there every ring radius must match. The UI uses this to enable the
 * Difference option.
 */
export function sameGrid(a: PlotData | null | undefined, b: PlotData | null | undefined): boolean {
  const pa = polarGrid(a);
  const pb = polarGrid(b);
  if (pa || pb) {
    if (!pa || !pb) return false;
    return (
      Math.abs(pa.cx - pb.cx) <= GRID_TOL &&
      Math.abs(pa.cy - pb.cy) <= GRID_TOL &&
      sameEvery(pa.r, pb.r) &&
      sameAxis(pa.thetaDeg, pb.thetaDeg) &&
      sameAxis(pa.x, pb.x) &&
      sameAxis(pa.y, pb.y)
    );
  }
  const ga = heatmapGrid(a);
  const gb = heatmapGrid(b);
  if (!ga || !gb) return false;
  return sameAxis(ga.xs, gb.xs) && sameAxis(ga.ys, gb.ys);
}

/** Min / max of the finite values of a heatmap (falls back to zmin/zmax). */
export function zExtent(plot: PlotData): [number, number] | null {
  const z = heatmapZ(plot);
  if (!z) {
    return isNum(plot.zmin) && isNum(plot.zmax) ? [plot.zmin, plot.zmax] : null;
  }
  let lo = Infinity;
  let hi = -Infinity;
  for (const row of z) {
    for (const v of row ?? []) {
      if (!isNum(v)) continue;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  if (lo === Infinity) return isNum(plot.zmin) && isNum(plot.zmax) ? [plot.zmin, plot.zmax] : null;
  return [lo, hi];
}

/**
 * Difference heatmap `a − b` on a diverging scale centred on zero.
 * Returns null when the grids differ.
 */
export function diffHeatmaps(
  a: PlotData,
  b: PlotData,
  labels?: { a: string; b: string },
): PlotData | null {
  const za = heatmapZ(a);
  const zb = heatmapZ(b);
  if (!za || !zb || !sameGrid(a, b)) return null;
  const nrows = za.length;
  const ncols = za[0]?.length ?? 0;

  const out: (number | null)[][] = new Array(nrows);
  let peak = 0;
  for (let row = 0; row < nrows; row++) {
    const ra = za[row] ?? [];
    const rb = zb[row] ?? [];
    const line: (number | null)[] = new Array(ncols);
    for (let col = 0; col < ncols; col++) {
      const va = ra[col];
      const vb = rb[col];
      if (!isNum(va) || !isNum(vb)) {
        line[col] = null;
        continue;
      }
      const d = va - vb;
      line[col] = d;
      if (Math.abs(d) > peak) peak = Math.abs(d);
    }
    out[row] = line;
  }

  const m = peak > 0 ? peak : 1;
  const { name, unit } = splitLabel(a.zlabel);
  const suffix = labels ? ` (${labels.a} − ${labels.b})` : "";
  return {
    type: "heatmap",
    title: `${a.title}: Difference${suffix}`,
    xlabel: a.xlabel,
    ylabel: a.ylabel,
    zlabel: `Δ ${name || "value"}${unit ? ` (${unit})` : ""}`,
    x: a.x,
    y: a.y,
    mesh: a.mesh,
    polar_mesh: a.polar_mesh,
    z: out,
    zmin: -m,
    zmax: m,
    colorscale: DIFF_COLORSCALE,
    contour_levels: undefined,
    shapes: a.shapes,
  };
}

/**
 * True when a difference heatmap carries no real difference.
 *
 * Every non-null cell must be exactly 0, or below 1e-12 × the largest |z| of
 * the source heatmap — the float noise floor of a subtraction at that
 * magnitude. An all-null difference is *not* "no difference": there is simply
 * nothing to compare, so it returns false.
 */
export function isZeroDifference(
  diff: PlotData | null | undefined,
  source: PlotData | null | undefined,
): boolean {
  const zd = heatmapZ(diff);
  if (!zd) return false;

  const extent = source ? zExtent(source) : null;
  const scale = extent ? Math.max(Math.abs(extent[0]), Math.abs(extent[1])) : 0;
  const tol = isNum(scale) && scale > 0 ? 1e-12 * scale : 0;

  let seen = false;
  for (const row of zd) {
    for (const v of row ?? []) {
      if (v === null || v === undefined) continue;
      if (!isNum(v)) return false;
      if (Math.abs(v) > tol) return false;
      seen = true;
    }
  }
  return seen;
}

/** Two heatmaps re-ranged onto a shared colour scale, for side-by-side cards. */
export function sharedRange(a: PlotData, b: PlotData): [PlotData, PlotData] {
  const ea = zExtent(a);
  const eb = zExtent(b);
  if (!ea || !eb) return [a, b];
  const zmin = Math.min(ea[0], eb[0]);
  const zmax = Math.max(ea[1], eb[1]);
  const span = zmax === zmin ? { zmin, zmax: zmin + 1 } : { zmin, zmax };
  return [
    { ...a, ...span },
    { ...b, ...span },
  ];
}

/* ── Polar / linear toggle ───────────────────────────────────────────────── */

/** True when the plot can be shown on a polar axis. */
export function isPolarCapable(plot: PlotData | null | undefined): boolean {
  if (!plot) return false;
  if (plot.type === "polar") return true;
  if (plot.type !== "line" && plot.type !== "multi_line") return false;
  return (plot.xlabel ?? "").trim().startsWith("θ");
}

/** Polar (or an older θ line) → the linear renderer, θ on the x-axis. */
export function toLinear(plot: PlotData): PlotData {
  if (plot.type !== "polar") return plot;
  const rlabel = plot.rlabel ?? plot.ylabel;
  if (plot.polarSeries && plot.polarSeries.length) {
    return {
      ...plot,
      type: "multi_line",
      xlabel: plot.xlabel || "θ (°)",
      ylabel: rlabel,
      series: plot.polarSeries.map((s) => ({
        x: s.theta,
        y: s.r,
        label: s.label,
        color: s.color,
      })),
    };
  }
  const { x, y } = lineValues(plot);
  return {
    ...plot,
    type: "line",
    x,
    y,
    xlabel: plot.xlabel || "θ (°)",
    ylabel: rlabel,
  };
}

/**
 * A θ line → polar. Used for stored runs whose angular profile is a plain
 * line plot, and for the Polar half of the toggle.
 */
export function toPolar(plot: PlotData): PlotData {
  if (plot.type === "polar") return plot;
  if (plot.type === "multi_line") {
    return {
      ...plot,
      type: "polar",
      rlabel: plot.rlabel ?? plot.ylabel,
      polarSeries: (plot.series ?? []).map((s) => ({
        theta: s.x,
        r: s.y,
        label: s.label,
        color: s.color,
      })),
    };
  }
  const { x, y } = lineValues(plot);
  return {
    ...plot,
    type: "polar",
    theta: x,
    r: y,
    rlabel: plot.rlabel ?? plot.ylabel,
    color: plot.color ?? ACCENT,
  };
}

/* ── Export ──────────────────────────────────────────────────────────────── */

function csvField(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function csvNum(value: number | null | undefined): string {
  return isNum(value) ? String(value) : "";
}

/**
 * CSV text for any plot type.
 *
 * - heatmap → long format `x,y,z`, one row per grid cell (nulls blank); a
 *   polar mesh → `x,y,r,theta_deg,z`, one row per node inside the window
 * - line → `x,y`
 * - multi_line → `x` plus one column per series, over the union of the x values
 * - polar → `theta_deg` plus the radial column(s)
 *
 * The first line names the axis labels. No BOM here — `downloadCsv` adds one.
 */
export function plotToCsv(plot: PlotData): string {
  const lines: string[] = [];

  const pg = polarGrid(plot);
  if (pg) {
    // Long format over the mesh nodes: position, the node's (r, θ), value.
    lines.push(
      [
        csvField(plot.xlabel),
        csvField(plot.ylabel),
        csvField("r from mesh centre (m)"),
        csvField("theta_deg"),
        csvField(plot.zlabel ?? "z"),
      ].join(","),
    );
    for (let j = 0; j < pg.nth; j++) {
      const src = pg.z[j] ?? [];
      const a = (pg.thetaDeg[j] * Math.PI) / 180;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      for (let i = 0; i < pg.nr; i++) {
        const v = src[i];
        if (!isNum(v)) continue; // outside the window: not part of the map
        const r = pg.r[i];
        lines.push(
          `${csvNum(pg.cx + r * c)},${csvNum(pg.cy + r * s)},${csvNum(r)},${csvNum(pg.thetaDeg[j])},${csvNum(v)}`,
        );
      }
    }
    return lines.join("\n");
  }

  if (plot.type === "heatmap") {
    const g = heatmapGrid(plot);
    lines.push(
      [csvField(plot.xlabel), csvField(plot.ylabel), csvField(plot.zlabel ?? "z")].join(","),
    );
    if (g) {
      for (let row = 0; row < g.nrows; row++) {
        const src = g.z[row] ?? [];
        for (let col = 0; col < g.ncols; col++) {
          lines.push(`${csvNum(g.xs[col])},${csvNum(g.ys[row])},${csvNum(src[col])}`);
        }
      }
    }
    return lines.join("\n");
  }

  const multi =
    plot.type === "multi_line"
      ? (plot.series ?? []).map((s) => ({ x: s.x, y: s.y, label: s.label }))
      : plot.type === "polar" && plot.polarSeries && plot.polarSeries.length
        ? plot.polarSeries.map((s) => ({ x: s.theta, y: s.r, label: s.label }))
        : null;

  const firstCol =
    plot.type === "polar" ? "theta_deg" : plot.xlabel || "x";

  if (multi) {
    lines.push([csvField(firstCol), ...multi.map((s) => csvField(s.label))].join(","));
    // Union of every series' x values so ragged overlays still line up.
    const xsSet = new Set<number>();
    for (const s of multi) for (const v of s.x ?? []) if (isNum(v)) xsSet.add(v);
    const xs = Array.from(xsSet).sort((a, b) => a - b);
    const maps = multi.map((s) => {
      const m = new Map<number, number | null>();
      (s.x ?? []).forEach((xv, i) => {
        if (isNum(xv)) m.set(xv, (s.y ?? [])[i] ?? null);
      });
      return m;
    });
    for (const xv of xs) {
      lines.push([csvNum(xv), ...maps.map((m) => csvNum(m.get(xv) ?? null))].join(","));
    }
    return lines.join("\n");
  }

  const { x, y } = lineValues(plot);
  const valueLabel = plot.type === "polar" ? (plot.rlabel ?? plot.ylabel ?? "r") : plot.ylabel || "y";
  lines.push([csvField(firstCol), csvField(valueLabel)].join(","));
  for (let i = 0; i < x.length; i++) lines.push(`${csvNum(x[i])},${csvNum(y[i] ?? null)}`);
  return lines.join("\n");
}

/** `<run name>-<plot key>.csv`. */
export function csvFilename(runName: string, plotKey: string): string {
  return `${slug(runName)}-${slug(plotKey)}.csv`;
}

/**
 * Trigger a CSV download. The one DOM-touching function in this module;
 * a UTF-8 BOM is prepended so Excel renders µ, θ and Δ correctly.
 */
export function downloadCsv(text: string, filename: string): void {
  const name = filename.toLowerCase().endsWith(".csv") ? filename : `${filename}.csv`;
  const blob = new Blob([`﻿${text}`], { type: "text/csv;charset=utf-8;" });
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
