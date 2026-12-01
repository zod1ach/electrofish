/**
 * Heatmap colour mapping — settings, the log-colour transform and the memoised
 * colour ramp.
 *
 * Kept out of `render-heatmap.ts` because three places need the same answers:
 * the rasteriser, the colour bar in `axes.ts`, and the hovered-value marker the
 * overlay draws. Everything here is pure.
 *
 * **The ramp.** Calling the d3 interpolator once per pixel and parsing the
 * returned CSS string with `d3.color` would be fine if the image were built
 * once per plot, but the colour panel and the Log colour toggle change the
 * raster key interactively, so a 200x200 grid would re-parse 40 000 colour
 * strings per change. The ramp precomputes the
 * interpolator into a byte table once per interpolator (a `WeakMap`, so an
 * unused colormap is collectable) and the rasteriser becomes three array reads.
 *
 * Two details make the table faithful to within ±1 in RGB, which a naive
 * "sample at `i / (N - 1)`" table is not (that one is out by 5 on `inferno`):
 *
 *  - **Sample bucket centres, look up by bucket.** `viridis`, `inferno`,
 *    `magma` and `plasma` are `d3-scale-chromatic`'s `ramp(scheme)`, i.e. step
 *    functions over a 256-colour scheme. Sampling at `(i + 0.5) / N` keeps
 *    every entry strictly inside one of d3's own steps, so the table is not
 *    an approximation of those maps at all — it reproduces them exactly.
 *  - **N = 1024.** `cividis` is a closed-form polynomial and `RdBu_r` /
 *    `RdYlBu_r` are colour-space splines, so for those the table *is* an
 *    approximation and the error is the half-bucket slope. 256 entries leave
 *    the reversed diverging maps out by 2; 1024 bring every map to ≤ 1.
 *
 * Measured over 5001 points per map: 0 for viridis/inferno/magma/plasma, 1 for
 * cividis/RdBu_r/RdYlBu_r. The table is 3 KB.
 */

import * as d3 from "d3";
import { heatmapGrid, heatmapZ } from "@/lib/plot-ops";
import { polarGrid } from "@/lib/polar-mesh";
import { PALETTE_STEP, TWO_SIDED, interpolatorFor, isNum } from "./theme";
import type { PlotData, ViewState } from "./types";

export const RAMP_STEPS = 1024;

const rampCache = new WeakMap<(t: number) => string, Uint8ClampedArray>();

/** `[r,g,b, r,g,b, …]` — one entry per bucket, sampled at the bucket centre. */
export function colorRamp(interp: (t: number) => string): Uint8ClampedArray {
  const hit = rampCache.get(interp);
  if (hit) return hit;
  const ramp = new Uint8ClampedArray(RAMP_STEPS * 3);
  for (let i = 0; i < RAMP_STEPS; i++) {
    const c = d3.color(interp((i + 0.5) / RAMP_STEPS))?.rgb();
    ramp[i * 3] = c ? c.r : 0;
    ramp[i * 3 + 1] = c ? c.g : 0;
    ramp[i * 3 + 2] = c ? c.b : 0;
  }
  rampCache.set(interp, ramp);
  return ramp;
}

/** Table index for `t ∈ [0, 1]` — d3's own bucket for that `t`. */
export function rampIndex(t: number): number {
  const i = Math.floor(t * RAMP_STEPS);
  return i < 0 ? 0 : i > RAMP_STEPS - 1 ? RAMP_STEPS - 1 : i;
}

/* ── Colour settings ────────────────────────────────────────────────────── */

/** The most decades an automatic log colour bar spans. */
export const LOG_COLOUR_SPAN = 4;
/** A field-magnitude map spanning at least this many decades opens in log colour. */
export const LOG_COLOUR_DECADES = 2;

/**
 * Whether a map opens with log colour.
 *
 * Field magnitudes (`|B|`, `|E|`, `|ΔB|` — a z label starting with `|`) fall
 * off by orders of magnitude away from a cable, so on a linear scale nearly the
 * whole map shares the bottom colour and only the ring next to the cable shows.
 * Those maps open in log colour when they span two decades or more; anything
 * signed or bounded (angles, ratios, deviations, elevation) stays linear. The
 * Log colour button still switches either way.
 */
export function prefersLogColor(data: PlotData): boolean {
  if (data.type !== "heatmap") return false;
  if (!(data.zlabel ?? "").trim().startsWith("|")) return false;
  const top = data.zmax;
  if (typeof top !== "number" || !(top > 0)) return false;
  const floor = positiveZMin(data);
  return floor > 0 && top / floor >= 10 ** LOG_COLOUR_DECADES;
}

/**
 * Contour levels for a log colour bar: 1, 2 and 5 of each decade strictly
 * inside `(lo, hi)`, thinned to whole decades when that would be more than
 * `max` lines.
 */
export function logContourLevels(lo: number, hi: number, max = 12): number[] {
  if (!(lo > 0) || !(hi > lo)) return [];
  const out: number[] = [];
  for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
    for (const m of [1, 2, 5]) {
      const v = Number((m * 10 ** e).toPrecision(12));
      if (v > lo && v < hi) out.push(v);
    }
  }
  if (out.length <= max) return out;
  const decades = out.filter((v) => Math.abs(v / 10 ** Math.floor(Math.log10(v) + 1e-9) - 1) < 1e-6);
  return decades.length >= 2 ? decades : out.slice(0, max);
}

export interface ColorSettings {
  name: string;
  zmin: number;
  zmax: number;
  /** Log colour is on **and** a positive range exists to map onto. */
  log: boolean;
  /** Positive lower bound used by the log mapping (≥ `zmin`). */
  logMin: number;
  /**
   * The value pinned to the middle of a two-sided palette when the range
   * spans it — sea level on a relief map, zero on a signed map. Each side of
   * it then fills its own half of the palette, so a colour always means the
   * same side.
   */
  mid: number | null;
  /**
   * The part of the palette a linear range uses: all of it, or one half when
   * the whole range lies on one side of the palette's middle value (an area
   * that is all sea is drawn in the sea colours only).
   */
  tSpan: [number, number];
  interp: (t: number) => string;
}

/** The last palette position below the middle: the top of a range that lies wholly below it. */
export const BELOW_MID = 0.5 - 0.5 / RAMP_STEPS;

/**
 * The value a two-sided palette centres on: the map's own `zmid`, else zero
 * for a range that runs from negative to positive. Null for any other palette.
 */
function centreOf(data: PlotData, name: string, zmin: number, zmax: number): number | null {
  if (!TWO_SIDED.has(name)) return null;
  if (isNum(data.zmid)) return data.zmid;
  return zmin < 0 && zmax > 0 ? 0 : null;
}

const positiveMinCache = new WeakMap<PlotData, number>();

/** Smallest strictly positive `z` in the grid — the log colour bar's floor. */
export function positiveZMin(data: PlotData): number {
  const hit = positiveMinCache.get(data);
  if (hit !== undefined) return hit;
  const z = heatmapZ(data);
  let min = Infinity;
  if (z) {
    for (const row of z) {
      for (const v of row) {
        if (typeof v === "number" && Number.isFinite(v) && v > 0 && v < min) min = v;
      }
    }
  }
  const out = Number.isFinite(min) ? min : 1;
  positiveMinCache.set(data, out);
  return out;
}

/** Effective colour settings: the view's overrides win over the backend's. */
export function colorSettings(data: PlotData, view: ViewState): ColorSettings {
  const name = view.colorscale ?? data.colorscale ?? "viridis";
  const range = view.colorRange ?? [data.zmin ?? 0, data.zmax ?? 1];
  const zmin = range[0];
  const zmax = range[1];

  // A log colour bar needs a positive floor. A Min the user typed wins when it
  // is positive; otherwise the data's smallest positive value, but never more
  // than LOG_COLOUR_SPAN decades below the top: a few near-zero values far
  // from the cable would otherwise stretch the bar and wash out the rest.
  const userMin = view.colorRange?.[0];
  const dataMin = zmin > 0 ? zmin : positiveZMin(data);
  let logMin =
    userMin !== undefined && userMin > 0 ? userMin : Math.max(dataMin, zmax / 10 ** LOG_COLOUR_SPAN);
  if (!(logMin > 0) || logMin >= zmax) logMin = zmax > 0 ? zmax / 10 ** LOG_COLOUR_SPAN : 1;

  const log = view.logColor && zmax > 0;
  const centre = log ? null : centreOf(data, name, zmin, zmax);
  let mid: number | null = null;
  let tSpan: [number, number] = [0, 1];
  if (centre !== null) {
    if (zmin < centre && centre < zmax) mid = centre;
    else tSpan = zmax <= centre ? [0, BELOW_MID] : [0.5, 1];
  }

  return {
    name,
    zmin,
    zmax,
    log,
    logMin,
    mid,
    tSpan,
    interp: interpolatorFor(name),
  };
}

/** Cache key for the raster: anything that changes a pixel's colour. */
export function colorKey(s: ColorSettings): string {
  const mapping = s.log ? `log:${s.logMin}` : s.mid !== null ? `mid:${s.mid}` : `lin:${s.tSpan.join(",")}`;
  return `${s.name}|${s.zmin}|${s.zmax}|${mapping}`;
}

/**
 * Value → ramp position in [0, 1], or `null` when the value cannot be shown
 * (log colour with `v ≤ 0` — those pixels render transparent).
 */
export function valueToT(value: number, s: ColorSettings): number | null {
  if (!Number.isFinite(value)) return null;
  if (s.log) {
    if (value <= 0) return null;
    const lo = Math.log10(s.logMin);
    const hi = Math.log10(s.zmax);
    const span = hi - lo || 1;
    return Math.max(0, Math.min(1, (Math.log10(value) - lo) / span));
  }
  if (s.mid !== null) {
    const m = s.mid;
    const t = value < m ? (0.5 * (value - s.zmin)) / (m - s.zmin) : 0.5 + (0.5 * (value - m)) / (s.zmax - m);
    return Math.max(0, Math.min(1, t));
  }
  const span = s.zmax - s.zmin || 1;
  const u = Math.max(0, Math.min(1, (value - s.zmin) / span));
  return s.tSpan[0] + (s.tSpan[1] - s.tSpan[0]) * u;
}

/** The colour-bar axis scale for these settings (bottom = 0 px, top = `h`). */
export function colorbarScale(
  s: ColorSettings,
  h: number,
): d3.ScaleContinuousNumeric<number, number> {
  if (s.log) return d3.scaleLog([s.logMin, s.zmax], [h, 0]);
  if (s.mid !== null) return d3.scaleLinear([s.zmin, s.mid, s.zmax], [h, h / 2, 0]);
  return d3.scaleLinear([s.zmin, s.zmax], [h, 0]);
}

/**
 * The colour bar's gradient, bottom (offset 0) to top (1). A palette that
 * steps (relief at sea level) gets two stops at the same offset there, so the
 * bar shows the step as sharply as the map does.
 */
export function colorbarStops(s: ColorSettings, n = 64): { offset: number; color: string }[] {
  // Bar position p is palette position t = p on a log bar or either side of
  // `mid`; on a plain linear bar it maps onto `tSpan`.
  const [t0, t1] = s.log || s.mid !== null ? [0, 1] : s.tSpan;
  const stops: { offset: number; t: number }[] = [];
  for (let i = 0; i <= n; i++) stops.push({ offset: i / n, t: t0 + ((t1 - t0) * i) / n });
  const step = PALETTE_STEP[s.name];
  if (step !== undefined && t1 > t0) {
    const at = (step - t0) / (t1 - t0);
    if (at > 0 && at < 1) {
      const kept = stops.filter((stop) => stop.offset !== at);
      kept.push({ offset: at, t: step - 1e-9 }, { offset: at, t: step });
      kept.sort((a, b) => a.offset - b.offset || a.t - b.t);
      return kept.map((stop) => ({ offset: stop.offset, color: s.interp(stop.t) }));
    }
  }
  return stops.map((stop) => ({ offset: stop.offset, color: s.interp(stop.t) }));
}

/* ── Auto ranges for the colour panel ───────────────────────────────────── */

/** Full data extent of `z` — the `Auto (data)` button. */
export function autoRangeData(data: PlotData): [number, number] | null {
  return extentOver(data, null);
}

/** Extent of `z` inside the current view — the `Auto (view)` button. */
export function autoRangeView(data: PlotData, view: ViewState): [number, number] | null {
  return extentOver(data, [view.xDomain, view.yDomain]);
}

function extentOver(
  data: PlotData,
  window: [[number, number], [number, number]] | null,
): [number, number] | null {
  const pg = polarGrid(data);
  const grid = pg ? null : heatmapGrid(data);
  if (!pg && !grid) return null;
  const [xd, yd] = window ?? [
    [-Infinity, Infinity] as [number, number],
    [-Infinity, Infinity] as [number, number],
  ];
  const xLo = Math.min(xd[0], xd[1]);
  const xHi = Math.max(xd[0], xd[1]);
  const yLo = Math.min(yd[0], yd[1]);
  const yHi = Math.max(yd[0], yd[1]);

  let min = Infinity;
  let max = -Infinity;
  if (pg) {
    // Every mesh node whose position falls in the window.
    for (let j = 0; j < pg.nth; j++) {
      const a = (pg.thetaDeg[j] * Math.PI) / 180;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      const row = pg.z[j] ?? [];
      for (let i = 0; i < pg.nr; i++) {
        const v = row[i];
        if (typeof v !== "number" || !Number.isFinite(v)) continue;
        const xv = pg.cx + pg.r[i] * c;
        const yv = pg.cy + pg.r[i] * s;
        if (xv < xLo || xv > xHi || yv < yLo || yv > yHi) continue;
        if (v < min) min = v;
        if (v > max) max = v;
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
    return [min, max === min ? min + 1 : max];
  }
  if (!grid) return null;
  for (let j = 0; j < grid.nrows; j++) {
    const yv = grid.ys[j];
    if (yv < yLo || yv > yHi) continue;
    const row = grid.z[j];
    for (let i = 0; i < grid.ncols; i++) {
      const xv = grid.xs[i];
      if (xv < xLo || xv > xHi) continue;
      const v = row[i];
      if (typeof v !== "number" || !Number.isFinite(v)) continue;
      if (v < min) min = v;
      if (v > max) max = v;
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  return [min, max === min ? min + 1 : max];
}
