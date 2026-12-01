/**
 * Comparing two points of a route: the cross-sections and the profiles at
 * each, and what differs between them.
 *
 * Both points are drawn in one cross-section window on one mesh, so a map's
 * difference is taken node by node. The cable's own field is the same
 * everywhere along a route — only the Earth's field, the heading and the slope
 * change — so some plots do not differ at all; `isDifferent` tells them apart
 * and the comparison leaves those out.
 */

import {
  cableField,
  quantityFrom,
  sectionValues,
  type Conductor,
  type PreparedFrame,
  type RouteAt,
  type RouteQuantity,
  type SectionField,
} from "@/lib/route-field";
import { weightedQuantile } from "@/lib/plot-ops";
import { getUnitPrefs, unitConversion, type UnitPrefs } from "@/lib/unit-prefs";
import { sectionWindow, type Level, type SectionWindow } from "@/lib/route-explorer-plan";
import type { RouteExplorerInfo } from "@/types/runs";

/* ── The window both points are drawn in ── */

export interface CompareWindow {
  window: SectionWindow;
  /** The level the window is for: the sea surface needs water above both points. */
  level: Level;
  /** Why the level asked for could not be used, if it could not. */
  note: string | null;
}

/**
 * The cross-section window for both points: the level's own window, at the sea
 * surface sized for the deeper of the two. Without water above one of them the
 * sea surface cannot be compared, and the seabed window is used.
 */
export function compareWindow(level: Level, info: RouteExplorerInfo, a: RouteAt, b: RouteAt): CompareWindow {
  const seabedY = info.seabed_y_m;
  const ha = a.surfaceHeightM;
  const hb = b.surfaceHeightM;
  if (level === "surface" && ha !== null && hb !== null) {
    return {
      window: sectionWindow("surface", info.seabed_half_width_m, seabedY, Math.max(ha, hb)),
      level: "surface",
      note: null,
    };
  }
  const note =
    level === "surface"
      ? `${ha === null ? "A" : "B"} is on land, with no sea surface above it: the seabed is compared instead.`
      : null;
  return { window: sectionWindow("seabed", info.seabed_half_width_m, seabedY, null), level: "seabed", note };
}

/* ── Differences ── */

/**
 * Whether two sets of values really differ: the largest difference is more
 * than a part in 10⁹ of the largest value. Values equal to rounding — the
 * cable's own field at two points, say — do not.
 */
export function isDifferent(maxAbsDiff: number, maxAbs: number): boolean {
  if (!Number.isFinite(maxAbsDiff) || maxAbsDiff <= 0) return false;
  return maxAbsDiff > 1e-9 * Math.max(maxAbs, 1e-300);
}

export interface Compared<T> {
  a: T;
  b: T;
  diff: T;
  /** Largest |a − b| where both have a value. */
  maxAbsDiff: number;
  /** Largest |a| or |b|. */
  maxAbs: number;
  differs: boolean;
}

function difference(a: number | null, b: number | null): number | null {
  return a === null || b === null ? null : a - b;
}

/** One quantity's cross-section at both points on one mesh, and A − B node by node. */
export function compareMaps(
  field: SectionField,
  frameA: PreparedFrame,
  frameB: PreparedFrame,
  quantity: RouteQuantity,
): Compared<(number | null)[][]> {
  const a = sectionValues(field, frameA, quantity);
  const b = sectionValues(field, frameB, quantity);
  let maxAbsDiff = 0;
  let maxAbs = 0;
  const diff = a.map((row, j) =>
    row.map((va, i) => {
      const vb = b[j][i];
      if (va !== null) maxAbs = Math.max(maxAbs, Math.abs(va));
      if (vb !== null) maxAbs = Math.max(maxAbs, Math.abs(vb));
      const d = difference(va, vb);
      if (d !== null) maxAbsDiff = Math.max(maxAbsDiff, Math.abs(d));
      return d;
    }),
  );
  return { a, b, diff, maxAbsDiff, maxAbs, differs: isDifferent(maxAbsDiff, maxAbs) };
}

/** One quantity along a horizontal line across the cable, `y` m above its centre; null inside a conductor. */
export function profileAt(
  layout: Conductor[],
  currentA: number,
  frame: PreparedFrame,
  quantity: RouteQuantity,
  y: number,
  xs: number[],
): (number | null)[] {
  const value = quantityFrom(frame, quantity);
  return xs.map((x) => {
    const f = cableField(layout, currentA, x, y);
    if (!f) return null;
    const v = value(f[0], f[1]);
    return Number.isFinite(v) ? v : null;
  });
}

/**
 * One quantity across the cable at both points — each at its own level (the
 * sea surface is at a different height above the cable at each) — and A − B.
 */
export function compareProfiles(
  layout: Conductor[],
  currentA: number,
  quantity: RouteQuantity,
  xs: number[],
  pointA: { frame: PreparedFrame; y: number },
  pointB: { frame: PreparedFrame; y: number },
): Compared<(number | null)[]> {
  const a = profileAt(layout, currentA, pointA.frame, quantity, pointA.y, xs);
  const b = profileAt(layout, currentA, pointB.frame, quantity, pointB.y, xs);
  let maxAbsDiff = 0;
  let maxAbs = 0;
  const diff = a.map((va, i) => {
    const vb = b[i];
    if (va !== null) maxAbs = Math.max(maxAbs, Math.abs(va));
    if (vb !== null) maxAbs = Math.max(maxAbs, Math.abs(vb));
    const d = difference(va, vb);
    if (d !== null) maxAbsDiff = Math.max(maxAbsDiff, Math.abs(d));
    return d;
  });
  return { a, b, diff, maxAbsDiff, maxAbs, differs: isDifferent(maxAbsDiff, maxAbs) };
}

/* ── Colour ranges ── */

/**
 * Each node's share of the window: the area of its cell (between the
 * half-way rings, over one spoke step), 0 for a node outside the window. A
 * graded mesh puts most of its nodes next to the conductors, so a percentile
 * taken over nodes describes the mesh; weighted by area it describes the
 * picture. Flattened `spoke * nr + ring`, like the field.
 */
export function windowWeights(field: SectionField): Float64Array {
  const { mesh, window: w } = field;
  const { nr, nth, cx, cy, r, theta } = mesh;
  const dth = (2 * Math.PI) / nth;
  const ring = new Float64Array(nr);
  for (let i = 0; i < nr; i++) {
    const lo = i === 0 ? r[0] : (r[i - 1] + r[i]) / 2;
    const hi = i === nr - 1 ? r[nr - 1] : (r[i] + r[i + 1]) / 2;
    ring[i] = ((hi * hi - lo * lo) / 2) * dth;
  }
  const out = new Float64Array(nr * nth);
  for (let j = 0; j < nth; j++) {
    const c = Math.cos(theta[j]);
    const s = Math.sin(theta[j]);
    for (let i = 0, k = j * nr; i < nr; i++, k++) {
      const x = cx + r[i] * c;
      const y = cy + r[i] * s;
      out[k] = x >= w.x0 && x <= w.x1 && y >= w.y0 && y <= w.y1 ? ring[i] : 0;
    }
  }
  return out;
}

/** A map (or a profile) as one flat array, NaN where it has no value; `abs` takes sizes. */
function flatValues(values: (number | null)[][] | (number | null)[], abs = false): Float64Array {
  const flat = (values as (number | null)[] | (number | null)[][]).flat() as (number | null)[];
  const out = new Float64Array(flat.length);
  flat.forEach((v, k) => {
    out[k] = typeof v === "number" && Number.isFinite(v) ? (abs ? Math.abs(v) : v) : NaN;
  });
  return out;
}

function joined(a: ArrayLike<number>, b: ArrayLike<number>): Float64Array {
  const out = new Float64Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/**
 * Half the colour range for a difference map, centred on zero: the 98th
 * percentile of |A − B| — by area, with the map's `weights` — so the few
 * largest values right at the conductors do not wash out the rest. At least
 * the smallest non-zero difference.
 */
export function differenceRange(
  values: (number | null)[][] | (number | null)[],
  weights: ArrayLike<number> | null = null,
): number {
  const sizes = flatValues(values, true);
  const top = weightedQuantile(sizes, weights, 0.98);
  if (top === null) return 1;
  if (top > 0) return top;
  let largest = 0;
  for (const v of sizes) if (v > largest) largest = v;
  return largest || 1;
}

/**
 * A shared colour range for the maps at A and B, so one colour means one
 * value in both: from 0 (or the most negative value, mirrored) up to the
 * 98th percentile of both sets of values, by area with the mesh's `weights`.
 */
export function sharedRange(
  a: (number | null)[][],
  b: (number | null)[][],
  signed: boolean,
  weights: ArrayLike<number> | null = null,
): [number, number] {
  const both = weights ? joined(weights, weights) : null;
  if (signed) {
    const top = weightedQuantile(joined(flatValues(a, true), flatValues(b, true)), both, 0.98);
    if (top === null) return [0, 1];
    return top > 0 ? [-top, top] : [-1, 1];
  }
  const values = joined(flatValues(a), flatValues(b));
  const hi = weightedQuantile(values, both, 0.98);
  if (hi === null) return [0, 1];
  let lo = Infinity;
  for (const v of values) if (v < lo) lo = v;
  return [Math.min(0, lo), hi > lo ? hi : lo + 1];
}

/* ── The conditions at each point ── */

export interface PointSummary {
  distanceM: number;
  waterDepthM: number | null;
  headingDeg: number;
  slopeDeg: number;
  earthTotalNT: number;
  declinationDeg: number;
  inclinationDeg: number;
  /** Largest direction change along the seabed (°). */
  seabedMaxAngleDeg: number | null;
  /** Width of the seabed where the direction change passes the threshold (m). */
  seabedWidthM: number | null;
  /** Largest compass deviation, either way, at the sea surface (°). */
  surfaceMaxDeviationDeg: number | null;
  /** Largest field of the cable itself at the sea surface (nT). */
  surfaceCableFieldNT: number | null;
}

const DEG = 180 / Math.PI;

function largest(values: (number | null)[]): number | null {
  let best: number | null = null;
  for (const v of values) if (v !== null && (best === null || Math.abs(v) > Math.abs(best))) best = v;
  return best;
}

/** Where the size of a profile passes `level`: the width from the first such sample to the last. */
export function widthOver(xs: number[], values: (number | null)[], level: number): number | null {
  let from: number | null = null;
  let to: number | null = null;
  values.forEach((v, i) => {
    if (v === null || !(Math.abs(v) > level)) return;
    if (from === null) from = xs[i];
    to = xs[i];
  });
  return from === null || to === null ? null : to - from;
}

/** The conditions at a point, and what the cable does to the field there. */
export function pointSummary(
  at: RouteAt,
  info: RouteExplorerInfo,
  frame: PreparedFrame,
  xsSeabed: number[],
  xsSurface: number[],
): PointSummary {
  const layout = info.layout as Conductor[];
  const { earthN, earthE, earthD } = at.frame;
  const seabed = profileAt(layout, info.current_A, frame, "angle", info.seabed_y_m, xsSeabed);
  const h = at.surfaceHeightM;
  const deviation = h !== null ? profileAt(layout, info.current_A, frame, "deviation", h, xsSurface) : null;
  const cable = h !== null ? profileAt(layout, info.current_A, frame, "cable", h, xsSurface) : null;
  const maxAngle = largest(seabed);
  return {
    distanceM: at.distanceM,
    waterDepthM: at.waterDepthM,
    headingDeg: at.frame.bearingDeg,
    slopeDeg: at.frame.slopeDeg,
    earthTotalNT: Math.hypot(earthN, earthE, earthD),
    declinationDeg: Math.atan2(earthE, earthN) * DEG,
    inclinationDeg: Math.atan2(earthD, Math.hypot(earthN, earthE)) * DEG,
    seabedMaxAngleDeg: maxAngle,
    seabedWidthM: widthOver(xsSeabed, seabed, info.angle_threshold_deg ?? 1),
    surfaceMaxDeviationDeg: deviation ? largest(deviation) : null,
    surfaceCableFieldNT: cable ? largest(cable) : null,
  };
}

export interface ConditionRow {
  label: string;
  unit: string;
  a: number | null;
  b: number | null;
  /** A − B; for a bearing, the short way round. */
  diff: number | null;
}

/** A − B for bearings: the turn from B to A, between −180° and 180°. */
export function bearingDifference(a: number, b: number): number {
  return ((((a - b + 180) % 360) + 360) % 360) - 180;
}

/** The two points' conditions side by side, with A − B. */
/** The rows in the viewer's units: a field row's values, difference and unit converted. */
export function conditionRowsIn(rows: readonly ConditionRow[], prefs: UnitPrefs = getUnitPrefs()): ConditionRow[] {
  return rows.map((r) => {
    const c = unitConversion(r.unit, prefs);
    if (!c) return r;
    const k = (v: number | null) => (v === null ? null : v * c.factor);
    return { ...r, unit: c.unit, a: k(r.a), b: k(r.b), diff: k(r.diff) };
  });
}

export function conditionRows(a: PointSummary, b: PointSummary, thresholdDeg: number): ConditionRow[] {
  const row = (label: string, unit: string, va: number | null, vb: number | null, bearing = false): ConditionRow => ({
    label,
    unit,
    a: va,
    b: vb,
    diff: va === null || vb === null ? null : bearing ? bearingDifference(va, vb) : va - vb,
  });
  return [
    row("Distance along the route", "km", a.distanceM / 1000, b.distanceM / 1000),
    row("Water depth", "m", a.waterDepthM, b.waterDepthM),
    row("Cable heading", "°", a.headingDeg, b.headingDeg, true),
    row("Cable inclination", "°", a.slopeDeg, b.slopeDeg),
    row("Earth's field", "nT", a.earthTotalNT, b.earthTotalNT),
    row("Declination", "°", a.declinationDeg, b.declinationDeg, true),
    row("Inclination", "°", a.inclinationDeg, b.inclinationDeg),
    row("Largest direction change at the seabed", "°", a.seabedMaxAngleDeg, b.seabedMaxAngleDeg),
    row(`Seabed width with a direction change over ${thresholdDeg}°`, "m", a.seabedWidthM, b.seabedWidthM),
    row("Largest compass deviation at the sea surface", "°", a.surfaceMaxDeviationDeg, b.surfaceMaxDeviationDeg),
    row("Largest cable field at the sea surface", "nT", a.surfaceCableFieldNT, b.surfaceCableFieldNT),
  ].filter((r) => r.a !== null || r.b !== null);
}
