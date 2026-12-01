/**
 * Geometry for the true-scale close-up of a point on a route, kept free of
 * WebGL so it can be tested.
 *
 * The close-up is drawn in the cable frame, in metres, with no exaggeration:
 * X across the cable (to the right, looking along the route), Y up, and Z back
 * along the route, so a camera in front (+Z) looks along the route with the
 * cross-section facing it, the same way round as the 2D panel.
 *
 * The cross-section face is the explorer's graded polar mesh itself, as
 * triangles: a cell is drawn when its four corners have values, the rule the
 * 2D map uses, and each node carries its place on the colour bar as a texture
 * coordinate into the colour ramp. The face stays sharp however close the
 * camera comes, and moving along the route only rewrites those coordinates.
 */

import type { PolarMeshSpec } from "@/components/D3Plot";
import { cableField, quantityFrom, type Conductor, type PreparedFrame, type RouteQuantity } from "@/lib/route-field";

const DEG = Math.PI / 180;

export interface Box2 {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/* ── The cross-section face ── */

/** Node positions (z = 0) and the triangles of every cell with four valued corners inside or across the window. */
export function polarFaceMesh(
  spec: PolarMeshSpec,
  z: (number | null)[][],
  window: Box2,
): { positions: Float32Array; index: Uint32Array } {
  const [cx, cy] = spec.center;
  const nr = spec.r.length;
  const nth = spec.theta.length;
  const positions = new Float32Array(nr * nth * 3);
  const xs = new Float64Array(nr * nth);
  const ys = new Float64Array(nr * nth);
  for (let j = 0; j < nth; j++) {
    const c = Math.cos(spec.theta[j] * DEG);
    const s = Math.sin(spec.theta[j] * DEG);
    for (let i = 0; i < nr; i++) {
      const k = j * nr + i;
      xs[k] = cx + spec.r[i] * c;
      ys[k] = cy + spec.r[i] * s;
      positions[k * 3] = xs[k];
      positions[k * 3 + 1] = ys[k];
    }
  }
  const out: number[] = [];
  for (let j = 0; j < nth; j++) {
    const j1 = j + 1 === nth ? 0 : j + 1;
    const a = z[j];
    const b = z[j1];
    if (!a || !b) continue;
    for (let i = 0; i < nr - 1; i++) {
      if (a[i] == null || a[i + 1] == null || b[i] == null || b[i + 1] == null) continue;
      const k00 = j * nr + i;
      const k01 = k00 + 1;
      const k10 = j1 * nr + i;
      const k11 = k10 + 1;
      // Leave out cells wholly beyond one edge of the window.
      const corners = [k00, k01, k10, k11];
      if (corners.every((k) => xs[k] < window.x0)) continue;
      if (corners.every((k) => xs[k] > window.x1)) continue;
      if (corners.every((k) => ys[k] < window.y0)) continue;
      if (corners.every((k) => ys[k] > window.y1)) continue;
      out.push(k00, k01, k11, k00, k11, k10);
    }
  }
  return { positions, index: Uint32Array.from(out) };
}

/**
 * Texture coordinate `u` per node into a colour ramp of `steps` texels: the
 * centre of the texel the 2D map would colour the node with, so the face
 * matches the 2D panel bucket for bucket. `toT` is the 2D map's own value →
 * colour-bar mapping; a node without a colour gets 0 (no drawn cell uses it).
 */
export function faceUVs(
  z: (number | null)[][],
  toT: (value: number) => number | null,
  steps: number,
  out?: Float32Array,
): Float32Array {
  const nth = z.length;
  const nr = nth > 0 ? z[0].length : 0;
  const uv = out && out.length === nr * nth * 2 ? out : new Float32Array(nr * nth * 2);
  for (let j = 0; j < nth; j++) {
    const row = z[j];
    for (let i = 0; i < nr; i++) {
      const k = (j * nr + i) * 2;
      const v = row[i];
      const t = typeof v === "number" ? toT(v) : null;
      const bucket = t === null ? 0 : Math.max(0, Math.min(steps - 1, Math.floor(t * steps)));
      uv[k] = (bucket + 0.5) / steps;
      uv[k + 1] = 0.5;
    }
  }
  return uv;
}

/* ── The seabed and the sea surface ── */

/**
 * Positions across the window to evaluate a level at: evenly spaced, plus
 * closely spaced ones near each conductor, where the field changes fastest.
 */
export function sheetSamples(layout: Conductor[], x0: number, x1: number, n = 400): number[] {
  const xs = new Set<number>();
  for (let i = 0; i < n; i++) xs.add(x0 + ((x1 - x0) * i) / (n - 1));
  const width = x1 - x0;
  for (const [cx, , , r] of layout) {
    const reach = Math.max(6 * r, 0.03 * width);
    for (let i = -40; i <= 40; i++) {
      const x = cx + (reach * i) / 40;
      if (x > x0 && x < x1) xs.add(x);
    }
  }
  return [...xs].sort((a, b) => a - b);
}

/** One quantity along a horizontal line `y` m above the cable centre; null inside a conductor. */
export function profileAcross(
  layout: Conductor[],
  currentA: number,
  frame: PreparedFrame,
  quantity: RouteQuantity,
  y: number,
  xs: number[],
): (number | null)[] {
  const value = quantityFrom(frame, quantity);
  return xs.map((x) => {
    const field = cableField(layout, currentA, x, y);
    if (!field) return null;
    const v = value(field[0], field[1]);
    return Number.isFinite(v) ? v : null;
  });
}

export interface DisturbedBand {
  from: number;
  to: number;
  /** The band reaches the first or the last sample, so it may go on past it. */
  clippedFrom: boolean;
  clippedTo: boolean;
}

/**
 * Where a profile is disturbed past `level` (in size, either sign): from the
 * first to the last such sample, or null when nowhere is. An end of the band
 * on the first or last sample is marked clipped: the samples stop there, the
 * disturbance may not.
 */
export function disturbedBand(xs: number[], values: (number | null)[], level: number): DisturbedBand | null {
  let first = -1;
  let last = -1;
  values.forEach((v, i) => {
    if (v === null || !(Math.abs(v) > level)) return;
    if (first < 0) first = i;
    last = i;
  });
  if (first < 0) return null;
  return { from: xs[first], to: xs[last], clippedFrom: first === 0, clippedTo: last === values.length - 1 };
}

/* ── Scale, size and direction on screen ── */

/** Metres per screen pixel at `distance` m from the camera. */
export function metresPerPixel(distance: number, fovDeg: number, viewportPx: number): number {
  return (2 * distance * Math.tan((fovDeg * DEG) / 2)) / Math.max(1, viewportPx);
}

/**
 * How much to thicken a cylinder of radius `radius` m seen from `distance` m so
 * it is at least `minPx` pixels across: 1 when it already is.
 */
export function cylinderScale(radius: number, distance: number, fovDeg: number, viewportPx: number, minPx: number): number {
  if (!(radius > 0)) return 1;
  return Math.max(1, (minPx * metresPerPixel(distance, fovDeg, viewportPx)) / (2 * radius));
}

/** The largest 1, 2 or 5 × 10ⁿ not above `metres` — a scale bar's length; works below 1 m. */
export function niceLength(metres: number): number {
  if (!(metres > 0) || !Number.isFinite(metres)) return 0;
  const base = 10 ** Math.floor(Math.log10(metres));
  let best = base;
  for (const step of [1, 2, 5]) if (step * base <= metres * (1 + 1e-9)) best = step * base;
  return Number(best.toPrecision(6));
}

/**
 * True north in the close-up frame for a route heading `headingDeg` (clockwise
 * from north): `[x, z]` on the horizontal plane (x to the right, z back along
 * the route).
 */
export function northInCloseUp(headingDeg: number): [number, number] {
  const h = headingDeg * DEG;
  return [-Math.sin(h), -Math.cos(h)];
}

export interface CloseUpBox {
  /** Across the cable (m). */
  x0: number;
  x1: number;
  /** Up (m). */
  y0: number;
  y1: number;
  /** Back along the route (m): the box runs from z = 0 to z = -depth. */
  depth: number;
}

/** The close-up's box: the cross-section window, extended back along the route. */
export function closeUpBox(window: Box2): CloseUpBox {
  const w = window.x1 - window.x0;
  const h = window.y1 - window.y0;
  return { ...window, depth: Math.max(w, 1.5 * h) };
}

/**
 * Where to put the camera: `face` straight at the cross-section, filling the
 * view; `oblique` from the front, a little to the right and above, so the
 * cable and the level behind the face show. Returns the camera position and
 * the point it looks at.
 */
export function cameraPreset(
  box: CloseUpBox,
  kind: "face" | "oblique",
  fovDeg: number,
  aspect: number,
): { position: [number, number, number]; target: [number, number, number] } {
  const tanHalf = Math.tan((fovDeg * DEG) / 2);
  const w = box.x1 - box.x0;
  const h = box.y1 - box.y0;
  const cx = (box.x0 + box.x1) / 2;
  const cy = (box.y0 + box.y1) / 2;
  if (kind === "face") {
    const distance = Math.max(h / 2 / tanHalf, w / 2 / (tanHalf * Math.max(aspect, 1e-3))) * 1.06;
    return { position: [cx, cy, distance], target: [cx, cy, 0] };
  }
  // The box's centre, and far enough to see the whole of it.
  const target: [number, number, number] = [cx, cy, -box.depth / 2];
  const radius = 0.5 * Math.hypot(w, h, box.depth);
  const distance = (0.9 * radius) / Math.min(tanHalf, tanHalf * Math.max(aspect, 1e-3));
  const azimuth = 28 * DEG;
  const elevation = 24 * DEG;
  return {
    position: [
      target[0] + distance * Math.cos(elevation) * Math.sin(azimuth),
      target[1] + distance * Math.sin(elevation),
      target[2] + distance * Math.cos(elevation) * Math.cos(azimuth),
    ],
    target,
  };
}
