/**
 * Heatmap renderer.
 *
 * Two kinds of map arrive:
 *
 * **Rectangular grid** (`x`, `y`, `z[row][col]`). Performance contract: the
 * colour image is rasterised **once** per `(data, colorscale,
 * colour range, log colour)` into an offscreen canvas at native grid
 * resolution and kept in a `WeakMap` keyed on the data object. Every view
 * change only computes the visible sub-rectangle in grid-index space and
 * `drawImage`s it — no per-pixel work per frame.
 *
 * **Graded polar mesh** (`mesh: "polar"`, see `lib/polar-mesh.ts`). The mesh is
 * very fine at the cable surface and coarse far out, so no single bitmap of it
 * is sharp everywhere. Instead the *view* is rasterised at screen resolution:
 * every device pixel samples the mesh (bilinear in r, θ), so neither mesh
 * cells nor bitmap pixels ever show, at any zoom. That costs ~0.1 s, too much
 * per pan frame, so while the view moves the last exact raster is redrawn
 * transformed (with a coarser whole-window raster under it once one exists)
 * and `renderHeatmap` reports `pendingExact`; the plot then calls
 * `settlePolarRaster` once the view has been still for a moment and redraws.
 *
 * Contours are computed once per data and only re-projected: `d3.contours`
 * polygons on a grid, open marching-squares segments on a polar mesh (whose
 * index grid has the θ = 0 seam inside the map, where closed polygons would
 * draw a false line — see `polarContourSegments`).
 */

import * as d3 from "d3";
import { heatmapGrid } from "@/lib/plot-ops";
import {
  inHole,
  isolineHoleValue,
  polarContourSegments,
  polarGrid,
  polarIsolineSegments,
  ringIndex,
  type PolarGrid,
} from "@/lib/polar-mesh";
import { drawAxes, drawColorbar, drawGrid } from "./axes";
import {
  colorKey,
  colorRamp,
  colorSettings,
  logContourLevels,
  rampIndex,
  valueToT,
  type ColorSettings,
} from "./color";
import { cleanContourLevels } from "./contour-levels";
import { chainSegments, gridContourLines, placeContourLabels, type LevelLines } from "./contour-labels";
import type { PlotLayout } from "./layout";
import { fmtTick } from "./ticks";
import { FONT_MONO, FONT_SANS, HEAT_GRID_COL, MAP_MARK, MAP_OVERLAY, PLOT_BG, TICK_FONT_PX, TOKENS, monoWidth } from "./theme";
import { isMapShape, type CoreShape, type MapShape, type PlotData, type ViewState } from "./types";

export { colorSettings };

type Svg = d3.Selection<SVGSVGElement, unknown, null, undefined>;

/* ── Raster cache (grid maps) ───────────────────────────────────────────── */

interface Raster {
  canvas: HTMLCanvasElement;
  ncols: number;
  nrows: number;
}

const rasterCache = new WeakMap<PlotData, Map<string, Raster>>();
const contourCache = new WeakMap<PlotData, Map<string, d3.ContourMultiPolygon[]>>();
const isolineCache = new WeakMap<PlotData, d3.ContourMultiPolygon[]>();
/** Polar maps: world-space segments `[x0, y0, x1, y1, …]`, one list per level. */
const polarContourCache = new WeakMap<PlotData, Map<string, number[][]>>();
const polarIsolineCache = new WeakMap<PlotData, number[][]>();

/** One contour polygon per `data.isolines` entry, at that entry's level (grid maps). */
export function getIsolines(data: PlotData): d3.ContourMultiPolygon[] {
  const hit = isolineCache.get(data);
  if (hit) return hit;
  const out: d3.ContourMultiPolygon[] = [];
  const grid = heatmapGrid(data);
  for (const iso of data.isolines ?? []) {
    const z = iso.z;
    if (!z || !Number.isFinite(iso.level)) continue;
    const above = isolineHoleValue(iso.level);
    if (!grid || z.length !== grid.nrows || (z[0]?.length ?? 0) !== grid.ncols) continue;
    const { ncols, nrows } = grid;
    const flat: number[] = new Array(nrows * ncols);
    for (let row = 0; row < nrows; row++) {
      for (let col = 0; col < ncols; col++) {
        const v = z[row][col];
        flat[row * ncols + col] = v == null || !Number.isFinite(v) ? above : v;
      }
    }
    out.push(...d3.contours().size([ncols, nrows]).thresholds([iso.level])(flat));
  }
  isolineCache.set(data, out);
  return out;
}

/** Isoline segments of a polar map, one list per `data.isolines` entry. */
export function getPolarIsolines(data: PlotData, g: PolarGrid): number[][] {
  const hit = polarIsolineCache.get(data);
  if (hit) return hit;
  const out: number[][] = [];
  for (const iso of data.isolines ?? []) {
    const z = iso.z;
    if (!z || !Number.isFinite(iso.level)) continue;
    if (z.length !== g.nth || (z[0]?.length ?? 0) !== g.nr) continue;
    out.push(polarIsolineSegments(g, z, iso.level));
  }
  polarIsolineCache.set(data, out);
  return out;
}

/**
 * The levels a map's contours are drawn at. Custom levels (the view's
 * `contourLevels`) are drawn exactly as given — a level outside the data
 * simply draws nothing. Otherwise automatic: evenly spaced across the
 * backend's levels on a linear bar, 1-2-5 per decade on a log bar (linear
 * levels would all crowd into the ring next to the cable), round levels that
 * include the middle value on a two-sided palette. Null: no contours.
 */
export function contourLevelsFor(
  data: PlotData,
  settings: ColorSettings,
  custom: readonly number[] | null = null,
): number[] | null {
  if (custom) {
    const levels = cleanContourLevels(custom);
    return levels.length ? levels : null;
  }
  return contourThresholds(data, settings);
}

function contourThresholds(data: PlotData, settings: ColorSettings): number[] | null {
  const levels = data.contour_levels;
  if (!levels || levels.length <= 2) return null;
  if (settings.mid !== null) {
    // Round levels that include the middle value: the coastline on a relief
    // map, the no-change line on a signed one.
    const nice = d3.ticks(settings.zmin, settings.zmax, 10).filter((v) => v > settings.zmin && v < settings.zmax);
    return nice.length >= 2 ? nice : thresholdsOf(levels);
  }
  if (!settings.log) return thresholdsOf(levels);
  const log = logContourLevels(settings.logMin, settings.zmax);
  return log.length >= 2 ? log : thresholdsOf(levels);
}

/** Contour segments of a polar map, one list per level of `contourLevelsFor`. */
export function getPolarContours(
  data: PlotData,
  g: PolarGrid,
  settings: ColorSettings,
  custom: readonly number[] | null = null,
): number[][] | null {
  const thresholds = contourLevelsFor(data, settings, custom);
  if (!thresholds) return null;
  const key = thresholds.join(",");
  let byKey = polarContourCache.get(data);
  if (!byKey) {
    byKey = new Map();
    polarContourCache.set(data, byKey);
  }
  const hit = byKey.get(key);
  if (hit) return hit;
  // Cells with a masked corner (a conductor, or beyond the window) are
  // skipped: no line is drawn round a hole.
  const out = thresholds.map((level) => polarContourSegments(g, g.z, level));
  byKey.set(key, out);
  return out;
}

/** One SVG path through every segment, projected with the current scales. */
function segmentPath(layout: PlotLayout, segs: number[]): string {
  const { geom, scales } = layout;
  const parts: string[] = [];
  for (let k = 0; k + 3 < segs.length; k += 4) {
    const x0 = geom.left + scales.x(segs[k]);
    const y0 = geom.top + scales.y(segs[k + 1]);
    const x1 = geom.left + scales.x(segs[k + 2]);
    const y1 = geom.top + scales.y(segs[k + 3]);
    parts.push(`M${x0.toFixed(1)},${y0.toFixed(1)}L${x1.toFixed(1)},${y1.toFixed(1)}`);
  }
  return parts.join("");
}

/**
 * The offscreen colour image of a grid map, built on first use.
 *
 * Exported so a caller (or a test) can force the expensive path and time it
 * against the `drawImage` path of `renderHeatmap`.
 */
export function getRaster(data: PlotData, view: ViewState): Raster | null {
  const grid = heatmapGrid(data);
  if (!grid) return null;

  const settings = colorSettings(data, view);
  const key = colorKey(settings);
  let byKey = rasterCache.get(data);
  if (!byKey) {
    byKey = new Map();
    rasterCache.set(data, byKey);
  }
  const hit = byKey.get(key);
  if (hit) return hit;

  const { ncols, nrows, z } = grid;
  const ramp = colorRamp(settings.interp);

  const canvas = document.createElement("canvas");
  canvas.width = ncols;
  canvas.height = nrows;
  const offCtx = canvas.getContext("2d")!;
  const img = offCtx.createImageData(ncols, nrows);

  // The image is built once per (data, colour settings) and then only blitted.
  // Those settings are interactive (colour panel, Log colour), so rather than
  // a per-pixel `interpolator(t)` + CSS parse each pixel is a lookup in the
  // memoised 1024-entry ramp — see `color.ts` for why that stays within ±1 in
  // RGB of the exact interpolator.
  for (let row = 0; row < nrows; row++) {
    // Flip: canvas row 0 = top = highest y; data row 0 = lowest y
    const dataRow = nrows - 1 - row;
    const src = z[dataRow];
    for (let col = 0; col < ncols; col++) {
      const val = src[col];
      const idx = (row * ncols + col) * 4;
      if (val === null || val === undefined) {
        img.data[idx + 3] = 0; // transparent → shows PLOT_BG through canvas
        continue;
      }
      const t = valueToT(val, settings);
      if (t === null) {
        // Log colour: values ≤ 0 have no place on the bar.
        img.data[idx + 3] = 0;
        continue;
      }
      const k = rampIndex(t) * 3;
      img.data[idx] = ramp[k];
      img.data[idx + 1] = ramp[k + 1];
      img.data[idx + 2] = ramp[k + 2];
      img.data[idx + 3] = 255;
    }
  }
  offCtx.putImageData(img, 0, 0);

  const raster: Raster = { canvas, ncols, nrows };
  byKey.set(key, raster);
  return raster;
}

/** Evenly spaced contour thresholds across the backend's level range. */
function thresholdsOf(levels: number[]): number[] {
  const nLevels = Math.min(12, levels.length);
  return d3
    .range(nLevels)
    .map((i) => levels[0] + (i / (nLevels - 1)) * (levels[levels.length - 1] - levels[0]));
}

/** Contour polygons of a grid map (index space), one per level of `contourLevelsFor`. */
export function getContours(
  data: PlotData,
  settings: ColorSettings,
  custom: readonly number[] | null = null,
): d3.ContourMultiPolygon[] | null {
  const thresholds = contourLevelsFor(data, settings, custom);
  if (!thresholds) return null;
  const key = thresholds.join(",");
  let byKey = contourCache.get(data);
  if (!byKey) {
    byKey = new Map();
    contourCache.set(data, byKey);
  }
  const hit = byKey.get(key);
  if (hit) return hit;

  const grid = heatmapGrid(data);
  if (!grid) return null;
  const { ncols, nrows, z } = grid;
  // Flatten z in data order (row 0 = ys[0] = bottom of plot)
  const flatZ: number[] = new Array(nrows * ncols);
  for (let row = 0; row < nrows; row++) {
    for (let col = 0; col < ncols; col++) flatZ[row * ncols + col] = z[row][col] ?? 0;
  }
  const paths = d3.contours().size([ncols, nrows]).thresholds(thresholds)(flatZ);
  byKey.set(key, paths);
  return paths;
}

/* ── Polar mesh rasters ─────────────────────────────────────────────────── */

/** Pixel budget of one exact view raster (≈ 1600 × 1000 device px). */
const MAX_VIEW_PIXELS = 1.6e6;
/** Longest side of the whole-window raster drawn under a moving view. */
const BASE_RASTER_SIDE = 1024;

interface PolarRaster {
  canvas: HTMLCanvasElement;
  /** The data-space rectangle the canvas covers. */
  x: [number, number];
  y: [number, number];
  /** Colour settings it was drawn with. */
  color: string;
  /** Exact-view key; "" for the whole-window base raster. */
  key: string;
}

const polarExact = new WeakMap<PlotData, PolarRaster>();
const polarBase = new WeakMap<PlotData, PolarRaster>();

const packedRampCache = new WeakMap<Uint8ClampedArray, Int32Array>();
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/**
 * The colour ramp as opaque 32-bit pixels, in this machine's byte order.
 * Int32 rather than Uint32: an opaque pixel has its top bit set, which a
 * Uint32Array hands back as a heap double and slows the hot loop by half.
 */
function packedRamp(ramp: Uint8ClampedArray): Int32Array {
  const hit = packedRampCache.get(ramp);
  if (hit) return hit;
  const out = new Int32Array(ramp.length / 3);
  for (let i = 0; i < out.length; i++) {
    const [r, g, b] = [ramp[i * 3], ramp[i * 3 + 1], ramp[i * 3 + 2]];
    out[i] = LITTLE_ENDIAN ? (255 << 24) | (b << 16) | (g << 8) | r : (r << 24) | (g << 16) | (b << 8) | 255;
  }
  packedRampCache.set(ramp, out);
  return out;
}

/**
 * Paint `w × h` pixels covering `[x0, x1] × [y0, y1]` (top row = y1) by
 * sampling the mesh at every pixel centre. The hot loop inlines
 * `samplePolar` (one sqrt, one atan2, a ring search that usually hits the
 * previous pixel's ring) and `valueToT`, and writes whole 32-bit pixels.
 */
export function rasterisePolar(
  g: PolarGrid,
  settings: ColorSettings,
  x: [number, number],
  y: [number, number],
  w: number,
  h: number,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(w, h);
  const pixels = new Int32Array(img.data.buffer);
  const ramp = packedRamp(colorRamp(settings.interp));
  const steps = ramp.length;
  // valueToT and rampIndex, inlined: bucket = ⌊base + (f(v) − lo) · k⌋, with
  // f = log10 for log colour, kept within the buckets of `tSpan`; or, with a
  // middle value, one slope either side of it.
  const log = settings.log;
  const mid = settings.mid;
  const lo = log ? Math.log10(settings.logMin) : settings.zmin;
  const span = (log ? Math.log10(settings.zmax) : settings.zmax) - lo || 1;
  const [t0, t1] = log ? [0, 1] : settings.tSpan;
  const base = t0 * steps;
  const k = ((t1 - t0) * steps) / span;
  const bMin = rampIndex(t0);
  const bMax = rampIndex(t1);
  const kBelow = mid !== null ? (0.5 * steps) / (mid - settings.zmin) : 0;
  const kAbove = mid !== null ? (0.5 * steps) / (settings.zmax - mid) : 0;
  const rad2step = 180 / Math.PI / g.dTheta;
  const nth = g.nth;
  const rMin = g.r[0];
  const rMax = g.r[g.nr - 1];
  const [wx0, wx1] = g.x;
  const [wy0, wy1] = g.y;
  const holes = g.holes.length > 0;
  const sx = (x[1] - x[0]) / w;
  const sy = (y[1] - y[0]) / h;

  let lastI = 0;
  for (let py = 0; py < h; py++) {
    const yv = y[1] - (py + 0.5) * sy;
    if (yv < wy0 || yv > wy1) continue;
    const dy = yv - g.cy;
    for (let px = 0; px < w; px++) {
      const xv = x[0] + (px + 0.5) * sx;
      if (xv < wx0 || xv > wx1) continue;
      const dx = xv - g.cx;
      const rr = Math.sqrt(dx * dx + dy * dy);
      if (rr < rMin || rr > rMax) continue;
      if (holes && inHole(g, xv, yv)) continue;
      // Neighbouring pixels sit in the same or the next ring: try that first.
      let i = lastI;
      if (!(g.r[i] <= rr && rr <= g.r[i + 1])) {
        i = ringIndex(g.r, rr);
        if (i < 0) continue;
      }
      lastI = i;
      let f = Math.atan2(dy, dx) * rad2step;
      if (f < 0) f += nth;
      let j = Math.floor(f);
      const tt = f - j;
      if (j >= nth) j -= nth;
      const j1 = j + 1 === nth ? 0 : j + 1;
      const a = g.z[j];
      const b = g.z[j1];
      const z00 = a[i];
      const z01 = a[i + 1];
      const z10 = b[i];
      const z11 = b[i + 1];
      if (z00 == null || z01 == null || z10 == null || z11 == null) continue;
      const r0 = g.r[i];
      const tr = (rr - r0) / (g.r[i + 1] - r0);
      const inner = z00 + (z01 - z00) * tr;
      const outer = z10 + (z11 - z10) * tr;
      const v = inner + (outer - inner) * tt;
      if (log && !(v > 0)) continue; // log colour: no place for v ≤ 0
      let bucket =
        mid === null
          ? Math.floor(base + ((log ? Math.log10(v) : v) - lo) * k)
          : v < mid
            ? Math.floor((v - settings.zmin) * kBelow)
            : Math.floor(0.5 * steps + (v - mid) * kAbove);
      if (!(bucket >= bMin)) bucket = bMin; // also catches NaN
      else if (bucket > bMax) bucket = bMax;
      pixels[py * w + px] = ramp[bucket];
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Device-pixel size of the exact raster for the current plot frame. */
function exactSize(layout: PlotLayout, dpr: number): [number, number] {
  const { plotW, plotH } = layout.geom;
  const k = Math.min(dpr, Math.sqrt(MAX_VIEW_PIXELS / Math.max(1, plotW * plotH)));
  return [Math.max(1, Math.round(plotW * k)), Math.max(1, Math.round(plotH * k))];
}

function exactKey(view: ViewState, layout: PlotLayout, dpr: number, color: string): string {
  const [w, h] = exactSize(layout, dpr);
  return [view.xDomain[0], view.xDomain[1], view.yDomain[0], view.yDomain[1], w, h, color].join("|");
}

function buildExact(
  g: PolarGrid,
  data: PlotData,
  view: ViewState,
  layout: PlotLayout,
  dpr: number,
): PolarRaster {
  const settings = colorSettings(data, view);
  const color = colorKey(settings);
  const [w, h] = exactSize(layout, dpr);
  const x: [number, number] = [view.xDomain[0], view.xDomain[1]];
  const y: [number, number] = [view.yDomain[0], view.yDomain[1]];
  const raster: PolarRaster = {
    canvas: rasterisePolar(g, settings, x, y, w, h),
    x,
    y,
    color,
    key: exactKey(view, layout, dpr, color),
  };
  polarExact.set(data, raster);
  return raster;
}

/**
 * Build the exact raster for the current view (and, once the view has left
 * its default, the whole-window raster that fills the edges of a pan).
 * Called by the plot when the view has been still for a moment.
 */
export function settlePolarRaster(data: PlotData, view: ViewState, layout: PlotLayout, dpr: number): void {
  const g = polarGrid(data);
  if (!g) return;
  const color = colorKey(colorSettings(data, view));
  const exact = polarExact.get(data);
  if (!exact || exact.key !== exactKey(view, layout, dpr, color)) buildExact(g, data, view, layout, dpr);
  const base = polarBase.get(data);
  const zoomed =
    view.xDomain[0] !== view.baseX[0] ||
    view.xDomain[1] !== view.baseX[1] ||
    view.yDomain[0] !== view.baseY[0] ||
    view.yDomain[1] !== view.baseY[1];
  if (zoomed && (!base || base.color !== color)) {
    const spanX = g.x[1] - g.x[0];
    const spanY = g.y[1] - g.y[0];
    const scale = BASE_RASTER_SIDE / Math.max(spanX, spanY);
    const w = Math.max(1, Math.round(spanX * scale));
    const h = Math.max(1, Math.round(spanY * scale));
    polarBase.set(data, {
      canvas: rasterisePolar(g, colorSettings(data, view), g.x, g.y, w, h),
      x: g.x,
      y: g.y,
      color,
      key: "",
    });
  }
}

/** Draw a polar raster wherever its data rectangle lands in the current view. */
function blitPolar(ctx: CanvasRenderingContext2D, layout: PlotLayout, raster: PolarRaster): void {
  const { geom, scales } = layout;
  const left = geom.left + scales.x(raster.x[0]);
  const right = geom.left + scales.x(raster.x[1]);
  const top = geom.top + scales.y(raster.y[1]);
  const bottom = geom.top + scales.y(raster.y[0]);
  if (!(right > left) || !(bottom > top)) return;
  ctx.drawImage(raster.canvas, 0, 0, raster.canvas.width, raster.canvas.height, left, top, right - left, bottom - top);
}

/**
 * Paint a polar map. Returns true when what was drawn is a transformed
 * preview and an exact raster should follow (`settlePolarRaster`).
 */
function drawPolarMap(
  ctx: CanvasRenderingContext2D,
  layout: PlotLayout,
  data: PlotData,
  view: ViewState,
  g: PolarGrid,
): boolean {
  const { geom } = layout;
  const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  const color = colorKey(colorSettings(data, view));
  const key = exactKey(view, layout, dpr, color);
  let exact = polarExact.get(data);

  ctx.save();
  ctx.beginPath();
  ctx.rect(geom.left, geom.top, geom.plotW, geom.plotH);
  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  let pending = false;
  if (!exact) {
    // First paint: there is nothing to preview from, and the PNG exporter
    // must never get a blank map — draw it exactly, now.
    exact = buildExact(g, data, view, layout, dpr);
  }
  if (exact.key === key) {
    blitPolar(ctx, layout, exact);
  } else {
    const base = polarBase.get(data);
    if (base && base.color === color) blitPolar(ctx, layout, base);
    if (exact.color === color) blitPolar(ctx, layout, exact);
    pending = true;
  }
  ctx.restore();
  return pending;
}

/* ── Visible sub-rectangle ──────────────────────────────────────────────── */

interface Span {
  s0: number;
  s1: number;
  d0: number;
  d1: number;
}

/** Clip a source span to `[lo, hi]`, moving the destination span with it. */
function clipSpan(s0: number, s1: number, d0: number, d1: number, lo: number, hi: number): Span | null {
  if (!(s1 > s0)) return null;
  const k = (d1 - d0) / (s1 - s0);
  const ns0 = Math.max(s0, lo);
  const ns1 = Math.min(s1, hi);
  if (!(ns1 > ns0)) return null;
  return { s0: ns0, s1: ns1, d0: d0 + (ns0 - s0) * k, d1: d0 + (ns1 - s0) * k };
}

/* ── Shapes ─────────────────────────────────────────────────────────────── */

/** Conductor-core palette: one quiet tint per phase, never the signal lime. */
const CORE_FILL = TOKENS.raised;
const CORE_STROKE = TOKENS.ink;

function drawCores(g: d3.Selection<SVGGElement, unknown, null, undefined>, layout: PlotLayout, cores: CoreShape[]) {
  const { geom, scales } = layout;
  for (const core of cores) {
    if (![core.cx, core.cy, core.r].every(Number.isFinite)) continue;
    const px = geom.left + scales.x(core.cx);
    const py = geom.top + scales.y(core.cy);
    const rx = Math.abs(scales.x(core.cx + core.r) - scales.x(core.cx));
    const ry = Math.abs(scales.y(core.cy) - scales.y(core.cy + core.r));
    g.append("ellipse")
      .attr("class", "core")
      .attr("cx", px)
      .attr("cy", py)
      .attr("rx", rx)
      .attr("ry", ry)
      .attr("fill", CORE_FILL)
      .attr("stroke", CORE_STROKE)
      .attr("stroke-opacity", 0.9)
      .attr("stroke-width", 1.25);
    if (!core.label) continue;
    // Inside the core when it is big enough to hold the text, else beside it.
    const inside = Math.min(rx, ry) >= 9;
    g.append("text")
      .attr("x", inside ? px : px + rx + 3)
      .attr("y", inside ? py : py - ry - 2)
      .attr("text-anchor", inside ? "middle" : "start")
      .attr("dominant-baseline", inside ? "central" : "auto")
      .attr("fill", TOKENS.ink)
      .attr("font-size", "11px")
      .attr("font-family", FONT_SANS)
      .text(core.label);
  }
}

/* ── Map annotations ────────────────────────────────────────────────────── */

/** The two ends of a heading tick through `(px, py)`, `half` px each way (screen y down). */
export function headingTick(px: number, py: number, headingDeg: number, half: number): [number, number, number, number] {
  const b = (headingDeg * Math.PI) / 180;
  const dx = Math.sin(b) * half;
  const dy = -Math.cos(b) * half;
  return [px - dx, py - dy, px + dx, py + dy];
}

/** Routes over a dark casing, areas as dashed outlines, markers as ringed dots, labels haloed. */
function drawMapShapes(svg: Svg, layout: PlotLayout, shapes: MapShape[], clipId: string): void {
  const { geom, scales } = layout;
  const X = (x: number) => geom.left + scales.x(x);
  const Y = (y: number) => geom.top + scales.y(y);
  const look = MAP_OVERLAY;
  const g = svg.append("g").attr("class", "map-shapes").attr("clip-path", `url(#${clipId})`);
  const labels: { x: number; y: number; text: string; anchor: "start" | "middle" }[] = [];

  for (const s of shapes) {
    if (s.type === "rect") {
      if (![s.x0, s.y0, s.x1, s.y1].every(Number.isFinite)) continue;
      const x = Math.min(X(s.x0), X(s.x1));
      const y = Math.min(Y(s.y0), Y(s.y1));
      const w = Math.abs(X(s.x1) - X(s.x0));
      const h = Math.abs(Y(s.y1) - Y(s.y0));
      for (const [stroke, width] of [
        [look.casing, MAP_MARK.areaWidth + 2],
        [look.area, MAP_MARK.areaWidth],
      ] as const) {
        g.append("rect")
          .attr("x", x)
          .attr("y", y)
          .attr("width", w)
          .attr("height", h)
          .attr("fill", "none")
          .attr("stroke", stroke)
          .attr("stroke-opacity", stroke === look.casing ? 0.6 : 1)
          .attr("stroke-width", width)
          .attr("stroke-dasharray", "7 4");
      }
      if (s.label) labels.push({ x: x + 6, y: y - 6 < geom.top + 12 ? y + 16 : y - 6, text: s.label, anchor: "start" });
    } else if (s.type === "polyline") {
      const pts = s.points.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
      if (pts.length < 2) continue;
      const d = d3.line()(pts.map(([x, y]) => [X(x), Y(y)]));
      if (!d) continue;
      const route = s.role !== "outline";
      g.append("path")
        .attr("d", d)
        .attr("fill", "none")
        .attr("stroke", look.casing)
        .attr("stroke-width", route ? MAP_MARK.casingWidth : MAP_MARK.areaWidth + 2)
        .attr("stroke-linejoin", "round")
        .attr("stroke-linecap", "round");
      g.append("path")
        .attr("d", d)
        .attr("fill", "none")
        .attr("stroke", route ? look.route : look.area)
        .attr("stroke-width", route ? MAP_MARK.routeWidth : MAP_MARK.areaWidth)
        .attr("stroke-dasharray", route ? null : "7 4")
        .attr("stroke-linejoin", "round")
        .attr("stroke-linecap", "round");
      if (s.label) {
        const mid = pts[Math.floor(pts.length / 2)];
        labels.push({ x: X(mid[0]) + 8, y: Y(mid[1]) - 8, text: s.label, anchor: "start" });
      }
    } else {
      if (!Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
      const px = X(s.x);
      const py = Y(s.y);
      const symbol = s.symbol ?? "dot";
      const r = symbol === "dot" ? MAP_MARK.dotRadius : MAP_MARK.cableRadius;
      if (symbol === "cable" && s.heading !== undefined && Number.isFinite(s.heading)) {
        const [x0, y0, x1, y1] = headingTick(px, py, s.heading, MAP_MARK.headingHalf);
        for (const [stroke, width] of [
          [look.casing, MAP_MARK.routeWidth + 2.5],
          [look.route, MAP_MARK.routeWidth],
        ] as const) {
          g.append("line")
            .attr("x1", x0)
            .attr("y1", y0)
            .attr("x2", x1)
            .attr("y2", y1)
            .attr("stroke", stroke)
            .attr("stroke-width", width)
            .attr("stroke-linecap", "round");
        }
      }
      g.append("circle")
        .attr("cx", px)
        .attr("cy", py)
        .attr("r", r)
        .attr("fill", symbol === "pin" ? look.ring : look.marker)
        .attr("stroke", symbol === "pin" ? look.marker : look.ring)
        .attr("stroke-width", MAP_MARK.ringWidth);
      if (symbol !== "dot") {
        g.append("circle").attr("cx", px).attr("cy", py).attr("r", 1.6).attr("fill", symbol === "pin" ? look.marker : look.ring);
      }
      if (s.label) labels.push({ x: px + r + 4, y: py - r - 2, text: s.label, anchor: "start" });
    }
  }

  // Labels last, over every line, on a halo so they read on sea and land.
  for (const l of labels) {
    for (const halo of [true, false]) {
      g.append("text")
        .attr("x", l.x)
        .attr("y", l.y)
        .attr("text-anchor", l.anchor)
        .attr("fill", halo ? "none" : look.label)
        .attr("stroke", halo ? look.halo : null)
        .attr("stroke-width", halo ? 3 : null)
        .attr("stroke-linejoin", "round")
        .attr("font-size", `${MAP_MARK.labelPx}px`)
        .attr("font-family", FONT_SANS)
        .text(l.text);
    }
  }
}

/* ── Contour labels ─────────────────────────────────────────────────────── */

const LABEL_PX = TICK_FONT_PX;

/** Each level's value on its line, in small mono text on a dark halo. */
function drawContourLabels(svg: Svg, layout: PlotLayout, levels: LevelLines[], clipId: string): void {
  const { geom } = layout;
  const placed = placeContourLabels(
    levels,
    { x: geom.left, y: geom.top, w: geom.plotW, h: geom.plotH },
    (text) => monoWidth(text, LABEL_PX),
    LABEL_PX,
  );
  if (!placed.length) return;
  const g = svg.append("g").attr("class", "contour-labels").attr("clip-path", `url(#${clipId})`);
  for (const label of placed) {
    g.append("text")
      .attr("transform", `translate(${label.x.toFixed(1)},${label.y.toFixed(1)}) rotate(${((label.angle * 180) / Math.PI).toFixed(1)})`)
      .attr("text-anchor", "middle")
      .attr("dominant-baseline", "central")
      .attr("font-family", FONT_MONO)
      .attr("font-size", `${LABEL_PX}px`)
      .attr("fill", TOKENS.ink)
      .attr("stroke", TOKENS.abyss)
      .attr("stroke-opacity", 0.85)
      .attr("stroke-width", 3)
      .attr("stroke-linejoin", "round")
      .attr("paint-order", "stroke")
      .text(label.text);
  }
}

/* ── Render ─────────────────────────────────────────────────────────────── */

/**
 * Draw a heatmap. Returns `{ pendingExact: true }` when a polar map was drawn
 * as a moving-view preview and the caller should run `settlePolarRaster`
 * once the view is still, then redraw.
 */
export function renderHeatmap(
  ctx: CanvasRenderingContext2D,
  svg: Svg,
  layout: PlotLayout,
  data: PlotData,
  view: ViewState,
  clipId: string,
): { pendingExact: boolean } {
  const pg = polarGrid(data);
  const grid = pg ? null : heatmapGrid(data);
  if (!pg && !grid) return { pendingExact: false };
  const { geom, scales } = layout;
  const { plotW, plotH } = geom;
  const xScale = scales.x;
  const yScale = scales.y;

  /* ── Colour image ────────────────────────────────────────────────────── */
  let pendingExact = false;
  if (pg) {
    pendingExact = drawPolarMap(ctx, layout, data, view, pg);
  } else if (grid) {
    const { xs, ys, ncols, nrows } = grid;
    const raster = getRaster(data, view);
    if (raster) {
      const spanX = xs[ncols - 1] - xs[0];
      const spanY = ys[nrows - 1] - ys[0];
      // Image column u ∈ [0, ncols] maps linearly onto [xs[0], xs[ncols-1]];
      // image row v ∈ [0, nrows] maps onto [ys[nrows-1], ys[0]] (top-down).
      const u = (x: number) => ((x - xs[0]) / spanX) * ncols;
      const v = (y: number) => ((ys[nrows - 1] - y) / spanY) * nrows;

      const sx = clipSpan(u(view.xDomain[0]), u(view.xDomain[1]), geom.left, geom.left + plotW, 0, ncols);
      const sy = clipSpan(v(view.yDomain[1]), v(view.yDomain[0]), geom.top, geom.top + plotH, 0, nrows);

      if (sx && sy) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(geom.left, geom.top, plotW, plotH);
        ctx.clip();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(
          raster.canvas,
          sx.s0,
          sy.s0,
          sx.s1 - sx.s0,
          sy.s1 - sy.s0,
          sx.d0,
          sy.d0,
          sx.d1 - sx.d0,
          sy.d1 - sy.d0,
        );
        ctx.restore();
      }
    }
  }

  /* ── Grid lines: faint, so they never read as bars across the data ───── */
  drawGrid(svg, geom, scales, layout.xTicks, layout.yTicks, HEAT_GRID_COL);

  /* Cached grid contour polygons live in index space; this maps them to pixels. */
  const pathGen = grid
    ? d3.geoPath().projection(
        d3.geoTransform({
          point(col: number, row: number) {
            const xv = grid.xs[0] + (col / grid.ncols) * (grid.xs[grid.ncols - 1] - grid.xs[0]);
            const yv = grid.ys[0] + (row / grid.nrows) * (grid.ys[grid.nrows - 1] - grid.ys[0]);
            this.stream.point(geom.left + xScale(xv), geom.top + yScale(yv));
          },
        }),
      )
    : null;

  /* ── Contour lines — cached, re-projected per view ───────────────────── */
  const CONTOUR_STROKE = "rgba(255,255,255,0.38)";
  if (view.contours) {
    const gContour = svg.append("g").attr("class", "contours").attr("clip-path", `url(#${clipId})`);
    const settings = colorSettings(data, view);
    const levels = contourLevelsFor(data, settings, view.contourLevels) ?? [];
    const labelled: LevelLines[] = [];
    const toPx = (x: number, y: number): [number, number] => [geom.left + xScale(x), geom.top + yScale(y)];
    if (pg) {
      (getPolarContours(data, pg, settings, view.contourLevels) ?? []).forEach((segs, i) => {
        if (!segs.length) return;
        gContour
          .append("path")
          .attr("d", segmentPath(layout, segs))
          .attr("fill", "none")
          .attr("stroke", CONTOUR_STROKE)
          .attr("stroke-width", 0.9)
          .attr("stroke-linecap", "round");
        if (view.contourLabels) labelled.push({ level: levels[i], text: fmtTick(levels[i]), lines: chainSegments(segs, toPx) });
      });
    } else if (pathGen && grid) {
      for (const path of getContours(data, settings, view.contourLevels) ?? []) {
        gContour
          .append("path")
          .datum(path)
          .attr("d", pathGen)
          .attr("fill", "none")
          .attr("stroke", CONTOUR_STROKE)
          .attr("stroke-width", 0.9)
          .attr("stroke-linejoin", "round");
        if (view.contourLabels && path.coordinates.length) {
          labelled.push({
            level: path.value,
            text: fmtTick(path.value),
            lines: gridContourLines(path, grid.ncols, grid.nrows, (col, row) =>
              toPx(
                grid.xs[0] + (col / grid.ncols) * (grid.xs[grid.ncols - 1] - grid.xs[0]),
                grid.ys[0] + (row / grid.nrows) * (grid.ys[grid.nrows - 1] - grid.ys[0]),
              ),
            ),
          });
        }
      }
    }
    if (labelled.length) drawContourLabels(svg, layout, labelled, clipId);
  }

  /* ── Isolines of a second quantity (always shown, not a view toggle) ─── */
  if (data.isolines?.length) {
    const gIso = svg.append("g").attr("class", "isolines").attr("clip-path", `url(#${clipId})`);
    if (pg) {
      for (const segs of getPolarIsolines(data, pg)) {
        if (!segs.length) continue;
        gIso
          .append("path")
          .attr("d", segmentPath(layout, segs))
          .attr("fill", "none")
          .attr("stroke", TOKENS.ink)
          .attr("stroke-width", 1.75)
          .attr("stroke-linecap", "round");
      }
    } else if (pathGen) {
      for (const path of getIsolines(data)) {
        gIso
          .append("path")
          .datum(path)
          .attr("d", pathGen)
          .attr("fill", "none")
          .attr("stroke", TOKENS.ink)
          .attr("stroke-width", 1.75)
          .attr("stroke-linejoin", "round");
      }
    }
  }

  /* ── Seabed lines (buried cable) ─────────────────────────────────────── */
  const hlines = (data.shapes ?? []).filter((s) => s.type === "hline");
  if (hlines.length) {
    const gLines = svg.append("g").attr("class", "hlines").attr("clip-path", `url(#${clipId})`);
    hlines.forEach((s) => {
      if (s.type !== "hline" || !Number.isFinite(s.y)) return;
      const py = geom.top + yScale(s.y);
      gLines
        .append("line")
        .attr("x1", geom.left)
        .attr("x2", geom.left + geom.plotW)
        .attr("y1", py)
        .attr("y2", py)
        .attr("stroke", TOKENS.caution)
        .attr("stroke-width", 1.5)
        .attr("stroke-dasharray", "6 4");
      if (s.label) {
        gLines
          .append("text")
          .attr("x", geom.left + 8)
          .attr("y", py - 6)
          .attr("fill", TOKENS.caution)
          .attr("font-size", "11px")
          .attr("font-family", FONT_SANS)
          .text(s.label);
      }
    });
  }

  /* ── Cable / conductor boundary shapes, then the cores inside them ───── */
  const circles = (data.shapes ?? []).filter((s) => s.type === "circle");
  const cores = (data.shapes ?? []).filter((s): s is CoreShape => s.type === "core");
  if (circles.length || cores.length) {
    const gShapes = svg.append("g").attr("class", "shapes").attr("clip-path", `url(#${clipId})`);
    circles.forEach((s) => {
      if (s.type !== "circle") return;
      const px = geom.left + xScale(s.cx);
      const py = geom.top + yScale(s.cy);
      const rxPx = Math.abs(xScale(s.cx + s.r) - xScale(s.cx));
      const ryPx = Math.abs(yScale(s.cy) - yScale(s.cy + s.r));

      // Filled disc over the hole in the map (no field is computed inside)
      gShapes.append("ellipse").attr("cx", px).attr("cy", py).attr("rx", rxPx).attr("ry", ryPx).attr("fill", PLOT_BG);

      // Boundary ring
      gShapes
        .append("ellipse")
        .attr("cx", px)
        .attr("cy", py)
        .attr("rx", rxPx)
        .attr("ry", ryPx)
        .attr("fill", "none")
        .attr("stroke", TOKENS.ink)
        .attr("stroke-opacity", 0.8)
        .attr("stroke-width", 1.5);

      // With cores drawn they show what is inside the disc; otherwise a dot
      // marks the conductor's axis.
      if (cores.length) return;
      gShapes
        .append("circle")
        .attr("cx", px)
        .attr("cy", py)
        .attr("r", Math.min(2, Math.max(1, Math.min(rxPx, ryPx) * 0.35)))
        .attr("fill", TOKENS.ink2);
    });
    if (cores.length) drawCores(gShapes, layout, cores);
  }

  /* ── Map annotations: routes, areas and markers ──────────────────────── */
  const mapShapes = (data.shapes ?? []).filter(isMapShape);
  if (mapShapes.length) drawMapShapes(svg, layout, mapShapes, clipId);

  /* ── Axes, labels ────────────────────────────────────────────────────── */
  drawAxes(svg, geom, scales, layout.xTicks, layout.yTicks, data);

  /* ── Colour bar ──────────────────────────────────────────────────────── */
  drawColorbar(svg, geom, colorSettings(data, view), data.zlabel ?? "", layout.cbTicks);

  return { pendingExact };
}
