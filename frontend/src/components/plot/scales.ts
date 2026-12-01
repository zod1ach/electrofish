/**
 * Data extents, series normalisation and the scales the renderers draw with.
 *
 * Everything here is pure. The extents are the reducer's `base*` domains (the
 * 1x zoom level); the scale builders turn the *current* view domains into
 * pixel mappings. Log scales use the same interface —
 * `buildCartesianScales` reads `view.logX` / `view.logY`.
 */

import * as d3 from "d3";
import { ACCENT, isNum } from "./theme";
import type { NumScale } from "./ticks";
import type { DataExtents, LineSeries, PlotData, PolarSeries, ViewState } from "./types";

export type { NumScale };

/* ── Geometry ───────────────────────────────────────────────────────────── */

export interface PlotGeom {
  width: number;
  height: number;
  plotW: number;
  plotH: number;
  /** Plot-area origin in container pixels. */
  left: number;
  top: number;
}

/**
 * Centre and radius of the polar disc. The 30 px between the rim and the box
 * edge holds the 0°…330° labels.
 */
export function polarGeom(geom: PlotGeom) {
  return {
    R: Math.max(24, Math.min(geom.plotW, geom.plotH) / 2 - 30),
    cx: geom.left + geom.plotW / 2,
    cy: geom.top + geom.plotH / 2,
  };
}

/* ── Series normalisation ───────────────────────────────────────────────── */

/** The line series of a `line` / `multi_line` plot, single series included. */
export function lineSeriesOf(data: PlotData): LineSeries[] {
  if (data.type === "multi_line" && data.series) return data.series;
  if (data.x && data.y) {
    return [{ x: data.x, y: data.y, label: "", color: data.color ?? ACCENT }];
  }
  return [];
}

/** The curves of a `polar` plot, single series included. */
export function polarSeriesOf(data: PlotData): PolarSeries[] {
  if (data.polarSeries && data.polarSeries.length) return data.polarSeries;
  const theta = data.theta ?? data.x ?? [];
  const radii = data.r ?? data.y ?? [];
  if (theta.length && radii.length) {
    return [{ theta, r: radii, label: "", color: data.color ?? ACCENT }];
  }
  return [];
}

/* ── Data extents ───────────────────────────────────────────────────────── */

const UNIT: [number, number] = [0, 1];

/**
 * The full extent of a plot in data units — the reducer's `base*` domains.
 *
 * The line y extent carries 6 % padding at each end; the polar radial extent
 * pads the value range by 6 % too, without crossing zero for positive data
 * (`rLo` / `rHi`).
 *
 * `hidden` drops legend-hidden series from the auto domain. It is
 * empty on first render, so the default view is unchanged.
 */
export function dataExtents(data: PlotData, hidden: number[] = []): DataExtents {
  const visible = <T,>(list: T[]): T[] =>
    hidden.length ? list.filter((_, i) => !hidden.includes(i)) : list;
  return dataExtentsInner(data, visible);
}

function dataExtentsInner(
  data: PlotData,
  visible: <T>(list: T[]) => T[],
): DataExtents {
  if (data.type === "heatmap" && data.x && data.y) {
    const xs = data.x;
    const ys = data.y as number[];
    if (xs.length >= 2 && ys.length >= 2) {
      return {
        x: [xs[0], xs[xs.length - 1]],
        y: [ys[0], ys[ys.length - 1]],
        r: UNIT,
      };
    }
    return { x: UNIT, y: UNIT, r: UNIT };
  }

  if (data.type === "polar") {
    const list = visible(polarSeriesOf(data));
    let vMin = Infinity;
    let vMax = -Infinity;
    for (const s of list) {
      for (const v of s.r) {
        if (!isNum(v)) continue;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
      }
    }
    if (vMin === Infinity) return { x: UNIT, y: UNIT, r: UNIT };
    const pad = ((vMax - vMin) || Math.abs(vMax) || 1) * 0.06;
    const rLo = vMin > 0 ? Math.max(0, vMin - pad) : Math.min(0, vMin - pad);
    const rHi = vMax + pad > rLo ? vMax + pad : rLo + 1;
    return { x: UNIT, y: UNIT, r: [rLo, rHi] };
  }

  const list = visible(lineSeriesOf(data));
  const allX = list.flatMap((s) => s.x).filter(isNum);
  const allY = list.flatMap((s) => s.y).filter(isNum);
  if (!allX.length || !allY.length) return { x: UNIT, y: UNIT, r: UNIT };
  const [xMin, xMax] = d3.extent(allX) as [number, number];
  let [yMin, yMax] = d3.extent(allY) as [number, number];
  if (data.y_range && isNum(data.y_range[0]) && isNum(data.y_range[1])) {
    yMin = Math.min(yMin, data.y_range[0]);
    yMax = Math.max(yMax, data.y_range[1]);
  }
  const yPad = (yMax - yMin) * 0.06 || Math.abs(yMax) * 0.06 || 1;
  return { x: [xMin, xMax], y: [yMin - yPad, yMax + yPad], r: UNIT };
}

/* ── Scale builders ─────────────────────────────────────────────────────── */

export interface CartesianScales {
  x: NumScale;
  y: NumScale;
  logX: boolean;
  logY: boolean;
}

/** Positive floors for log axes — the smallest usable value on each axis. */
export interface LogFloors {
  x: number;
  y: number;
  r: number;
}

/**
 * The smallest strictly positive sample on each axis, used as the low end of a
 * log domain when the view's own low end is ≤ 0.
 */
export function logFloors(data: PlotData, hidden: number[] = []): LogFloors {
  const keep = <T,>(list: T[]) => (hidden.length ? list.filter((_, i) => !hidden.includes(i)) : list);
  let fx = Infinity;
  let fy = Infinity;
  let fr = Infinity;

  for (const s of keep(lineSeriesOf(data))) {
    for (const v of s.x) if (isNum(v) && v > 0 && v < fx) fx = v;
    for (const v of s.y) if (isNum(v) && v > 0 && v < fy) fy = v;
  }
  for (const s of keep(polarSeriesOf(data))) {
    for (const v of s.r) if (isNum(v) && v > 0 && v < fr) fr = v;
  }
  if (data.type === "heatmap") {
    for (const v of data.x ?? []) if (isNum(v) && v > 0 && v < fx) fx = v;
    for (const v of (data.y ?? []) as number[]) if (isNum(v) && v > 0 && v < fy) fy = v;
  }
  return {
    x: Number.isFinite(fx) ? fx : 1e-6,
    y: Number.isFinite(fy) ? fy : 1e-6,
    r: Number.isFinite(fr) ? fr : 1e-6,
  };
}

/**
 * Whether a line plot opens with a log y axis: a field magnitude (a y label
 * starting with `|`) whose plotted values are all positive and span two
 * decades or more. Every field-against-distance plot near a cable is one — on
 * a linear axis it is a cliff at the cable and a flat line everywhere else.
 * The log y button still switches either way.
 */
export function prefersLogY(data: PlotData): boolean {
  if (data.type !== "line" && data.type !== "multi_line") return false;
  if (!(data.ylabel ?? "").trim().startsWith("|")) return false;
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of lineSeriesOf(data)) {
    for (const v of s.y) {
      if (!isNum(v)) continue;
      if (v <= 0) return false;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  return Number.isFinite(lo) && hi / lo >= 100;
}

/** How many plotted values a log axis would drop, for the button tooltip. */
export function nonPositiveCount(
  data: PlotData,
  axis: "x" | "y" | "r",
  hidden: number[] = [],
): number {
  const keep = <T,>(list: T[]) => (hidden.length ? list.filter((_, i) => !hidden.includes(i)) : list);
  let n = 0;
  if (axis === "r") {
    for (const s of keep(polarSeriesOf(data))) for (const v of s.r) if (isNum(v) && v <= 0) n++;
    return n;
  }
  for (const s of keep(lineSeriesOf(data))) {
    for (const v of axis === "x" ? s.x : s.y) if (isNum(v) && v <= 0) n++;
  }
  return n;
}

/** True when every finite sample on `axis` is > 0 (this gates Log X / Log r). */
export function allPositive(data: PlotData, axis: "x" | "r"): boolean {
  const values =
    axis === "r"
      ? polarSeriesOf(data).flatMap((s) => s.r)
      : lineSeriesOf(data).flatMap((s) => s.x);
  let any = false;
  for (const v of values) {
    if (!isNum(v)) continue;
    any = true;
    if (v <= 0) return false;
  }
  return any;
}

/** A domain safe for `d3.scaleLog`: both ends strictly positive and ordered. */
function logDomain(d: [number, number], floor: number): [number, number] {
  const hi = d[1] > 0 ? d[1] : floor * 10;
  const lo = d[0] > 0 ? d[0] : Math.min(floor, hi / 10);
  return lo < hi ? [lo, hi] : [hi / 10, hi];
}

/**
 * Pixel scales for the current cartesian view. Ranges are plot-local
 * (`[0, plotW]` / `[plotH, 0]`) — callers add
 * `geom.left` / `geom.top`.
 */
export function buildCartesianScales(
  view: ViewState,
  plotW: number,
  plotH: number,
  floors?: LogFloors,
): CartesianScales {
  const fx = floors?.x ?? 1e-6;
  const fy = floors?.y ?? 1e-6;
  return {
    x: view.logX
      ? d3.scaleLog(logDomain(view.xDomain, fx), [0, plotW])
      : d3.scaleLinear(view.xDomain, [0, plotW]),
    y: view.logY
      ? d3.scaleLog(logDomain(view.yDomain, fy), [plotH, 0])
      : d3.scaleLinear(view.yDomain, [plotH, 0]),
    logX: view.logX,
    logY: view.logY,
  };
}

/** Radial scale for the current polar view. */
export function buildPolarScales(view: ViewState, R: number, floors?: LogFloors) {
  const fr = floors?.r ?? 1e-6;
  return {
    r: view.logR
      ? (d3.scaleLog(logDomain(view.rDomain, fr), [0, R]) as NumScale)
      : (d3.scaleLinear(view.rDomain, [0, R]) as NumScale),
  };
}

/* ── Screen ↔ data helpers ──────────────────────────────────────────────── */

/** Data units → container pixel. */
export function toPixel(
  geom: PlotGeom,
  scales: CartesianScales,
  x: number,
  y: number,
): { px: number; py: number } {
  return { px: geom.left + scales.x(x), py: geom.top + scales.y(y) };
}
