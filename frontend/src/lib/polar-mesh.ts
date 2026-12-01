/**
 * Polar-mesh heatmaps.
 *
 * The cross-section maps are computed on a graded polar mesh about the cable
 * axis (backend `calculations/mesh.py`): rings very close together at the
 * cable surface, spreading out with distance, and uniform spokes. The payload
 * carries `mesh: "polar"`, `polar_mesh: { center, r, theta }` (θ in degrees)
 * and `z[i_theta][i_r]`; `x` / `y` are just the plot window `[min, max]`.
 *
 * Everything here is pure: the sampler the renderer, the hover readout, the
 * slices and the CSV export all share, and the small geometry helpers. A value
 * is interpolated bilinearly in (r, θ) — the mesh's own coordinates — and a
 * hole (outside the mesh, outside the window, inside a cable or conductor, or
 * next to a masked node) stays null, never a plausible-looking number.
 *
 * The backend keeps one node of margin past every edge — beyond the window and
 * just inside each conductor — so the cells along an edge have all four
 * corners and render right up to it. The edge itself is applied here: the
 * window, and the `circle` shapes (cable, conductors) as holes.
 */

import type { PlotData } from "@/components/D3Plot";

export interface PolarGrid {
  cx: number;
  cy: number;
  /** Ring radii, ascending (m). */
  r: number[];
  /** Spoke angles in degrees, uniform on [0, 360). */
  thetaDeg: number[];
  /** Spoke spacing in degrees. */
  dTheta: number;
  /** `z[i_theta][i_r]`. */
  z: (number | null)[][];
  nr: number;
  nth: number;
  /** The plot window: values outside it are not shown. */
  x: [number, number];
  y: [number, number];
  /** Cable / conductor discs (`circle` shapes): no value inside them. */
  holes: { cx: number; cy: number; r2: number }[];
}

function isNum(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** True when a heatmap is on a polar mesh rather than a rectangular grid. */
export function isPolarMesh(plot: PlotData | null | undefined): boolean {
  return !!plot && plot.type === "heatmap" && plot.mesh === "polar" && !!plot.polar_mesh;
}

const gridCache = new WeakMap<PlotData, PolarGrid | null>();

/** Validated view of a polar-mesh heatmap, or null when it is not one. */
export function polarGrid(plot: PlotData | null | undefined): PolarGrid | null {
  if (!plot || !isPolarMesh(plot)) return null;
  if (gridCache.has(plot)) return gridCache.get(plot) ?? null;
  const out = build(plot);
  gridCache.set(plot, out);
  return out;
}

function build(plot: PlotData): PolarGrid | null {
  const mesh = plot.polar_mesh;
  const z = plot.z;
  if (!mesh || !Array.isArray(z)) return null;
  const r = mesh.r ?? [];
  const thetaDeg = mesh.theta ?? [];
  const [cx, cy] = mesh.center ?? [0, 0];
  if (r.length < 2 || thetaDeg.length < 3 || z.length !== thetaDeg.length) return null;
  if (!isNum(cx) || !isNum(cy)) return null;
  const xs = (plot.x ?? []) as number[];
  const ys = (plot.y ?? []) as number[];
  const reach = r[r.length - 1];
  const x: [number, number] =
    xs.length >= 2 ? [Math.min(xs[0], xs[xs.length - 1]), Math.max(xs[0], xs[xs.length - 1])] : [cx - reach, cx + reach];
  const y: [number, number] =
    ys.length >= 2 ? [Math.min(ys[0], ys[ys.length - 1]), Math.max(ys[0], ys[ys.length - 1])] : [cy - reach, cy + reach];
  return {
    cx,
    cy,
    r,
    thetaDeg,
    dTheta: 360 / thetaDeg.length,
    z,
    nr: r.length,
    nth: thetaDeg.length,
    x,
    y,
    holes: (plot.shapes ?? []).flatMap((s) =>
      s.type === "circle" && isNum(s.cx) && isNum(s.cy) && isNum(s.r) && s.r > 0
        ? [{ cx: s.cx, cy: s.cy, r2: s.r * s.r }]
        : [],
    ),
  };
}

/** True when (x, y) is inside a cable or conductor disc. */
export function inHole(g: PolarGrid, x: number, y: number): boolean {
  for (const h of g.holes) {
    const dx = x - h.cx;
    const dy = y - h.cy;
    if (dx * dx + dy * dy < h.r2) return true;
  }
  return false;
}

/** Index of the ring cell containing `v` (last i with r[i] <= v), or -1 outside. */
export function ringIndex(r: number[], v: number): number {
  const n = r.length;
  if (!(v >= r[0]) || v > r[n - 1]) return -1;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (r[mid] <= v) lo = mid;
    else hi = mid - 1;
  }
  return Math.min(lo, n - 2);
}

/**
 * The map value at world point (x, y): bilinear in (r, θ), wrapping across
 * θ = 360°. Null outside the mesh or the window, or next to a masked node.
 */
export function samplePolar(g: PolarGrid, x: number, y: number): number | null {
  if (!isNum(x) || !isNum(y)) return null;
  if (x < g.x[0] || x > g.x[1] || y < g.y[0] || y > g.y[1]) return null;
  if (inHole(g, x, y)) return null;
  const dx = x - g.cx;
  const dy = y - g.cy;
  const rr = Math.hypot(dx, dy);
  const i = ringIndex(g.r, rr);
  if (i < 0) return null;
  let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (deg < 0) deg += 360;
  const f = deg / g.dTheta;
  let j = Math.floor(f);
  const tt = f - j;
  if (j >= g.nth) j -= g.nth;
  const j1 = j + 1 === g.nth ? 0 : j + 1;
  const r0 = g.r[i];
  const r1 = g.r[i + 1];
  const tr = r1 === r0 ? 0 : (rr - r0) / (r1 - r0);
  const a = g.z[j];
  const b = g.z[j1];
  if (!a || !b) return null;
  const z00 = a[i];
  const z01 = a[i + 1];
  const z10 = b[i];
  const z11 = b[i + 1];
  if (!isNum(z00) || !isNum(z01) || !isNum(z10) || !isNum(z11)) return null;
  const inner = z00 + (z01 - z00) * tr;
  const outer = z10 + (z11 - z10) * tr;
  return inner + (outer - inner) * tt;
}

/**
 * Area (m²) each node stands for: r · Δr · Δθ, with half cells at the first
 * and last ring. Summed over every node it is the annulus the mesh covers.
 */
export function ringAreas(g: PolarGrid): number[] {
  const dth = (g.dTheta * Math.PI) / 180;
  const out = new Array<number>(g.nr);
  for (let i = 0; i < g.nr; i++) {
    const lo = i === 0 ? g.r[0] : (g.r[i - 1] + g.r[i]) / 2;
    const hi = i === g.nr - 1 ? g.r[g.nr - 1] : (g.r[i] + g.r[i + 1]) / 2;
    out[i] = ((hi * hi - lo * lo) / 2) * dth;
  }
  return out;
}

/**
 * The area (m²) of the map each node shows: its ring area when it lies in the
 * window and outside every conductor, else 0 — a margin node beyond the
 * window, or one under a hole, is drawn by nobody. Flattened
 * `i_theta * nr + i_r`, like `z`.
 */
export function shownAreas(g: PolarGrid): Float64Array {
  const ring = ringAreas(g);
  const out = new Float64Array(g.nth * g.nr);
  for (let j = 0; j < g.nth; j++) {
    const a = (g.thetaDeg[j] * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    for (let i = 0, k = j * g.nr; i < g.nr; i++, k++) {
      const x = g.cx + g.r[i] * c;
      const y = g.cy + g.r[i] * s;
      const inWindow = x >= g.x[0] && x <= g.x[1] && y >= g.y[0] && y <= g.y[1];
      out[k] = inWindow && !inHole(g, x, y) ? ring[i] : 0;
    }
  }
  return out;
}

/**
 * Contour lines of a polar-mesh field at `level`, as world-space segments
 * `[x0, y0, x1, y1, …]`: marching squares on the (θ, r) index grid, wrapping
 * θ. These are open lines. `d3.contours` returns polygons that close along
 * the index grid's boundary, and on a polar mesh part of that boundary is the
 * θ = 0 spoke, in the middle of the map, where every closed ring would draw a
 * false line. A cell with a null corner is skipped unless `fill` supplies a
 * value for it.
 */
/** Last finite value along spoke `row` before `col` (else after it, else 0). */
function nearestAlongSpoke(z: (number | null)[][], row: number, col: number): number {
  const src = z[row] ?? [];
  for (let c = col - 1; c >= 0; c--) {
    const v = src[c];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  for (let c = col + 1; c < src.length; c++) {
    const v = src[c];
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return 0;
}

/** True when polar node (row, col) lies inside the plot window. */
function nodeInWindow(g: PolarGrid, row: number, col: number): boolean {
  const a = (g.thetaDeg[row % g.nth] * Math.PI) / 180;
  const x = g.cx + g.r[col] * Math.cos(a);
  const y = g.cy + g.r[col] * Math.sin(a);
  return x >= g.x[0] && x <= g.x[1] && y >= g.y[0] && y <= g.y[1];
}

/**
 * The value an isoline gives a masked node inside a map: such a node is inside
 * a conductor, where the cable's own field is strongest, so it counts as above
 * the level and the line encloses the cable instead of ringing the hole.
 */
export function isolineHoleValue(level: number): number {
  return Math.abs(level) * 10 + 1;
}

/**
 * One isoline of a polar map at `level`, as world-space segments
 * `[x0, y0, x1, y1, …]`. Masked nodes inside the window are conductors (above
 * the level); beyond the window they carry their spoke's last value, so the
 * line does not trace the window edge.
 */
export function polarIsolineSegments(g: PolarGrid, z: (number | null)[][], level: number): number[] {
  const above = isolineHoleValue(level);
  return polarContourSegments(g, z, level, (row, col) =>
    nodeInWindow(g, row, col) ? above : nearestAlongSpoke(z, row, col),
  );
}

export function polarContourSegments(
  g: PolarGrid,
  z: (number | null)[][],
  level: number,
  fill?: (row: number, col: number) => number,
): number[] {
  const out: number[] = [];
  const dth = (g.dTheta * Math.PI) / 180;
  const value = (row: number, col: number): number | null => {
    const v = z[row]?.[col];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    return fill ? fill(row, col) : null;
  };
  // Crossing on the edge between nodes (r0, t0, v0) and (r1, t1, v1).
  const cross = (r0: number, t0: number, v0: number, r1: number, t1: number, v1: number): [number, number] => {
    const f = v1 === v0 ? 0.5 : (level - v0) / (v1 - v0);
    const r = r0 + (r1 - r0) * f;
    const t = t0 + (t1 - t0) * f;
    return [g.cx + r * Math.cos(t), g.cy + r * Math.sin(t)];
  };
  for (let j = 0; j < g.nth; j++) {
    const j1 = j + 1 === g.nth ? 0 : j + 1;
    const t0 = j * dth;
    const t1 = t0 + dth;
    for (let i = 0; i < g.nr - 1; i++) {
      const a = value(j, i);
      const b = value(j, i + 1);
      const c = value(j1, i + 1);
      const d = value(j1, i);
      if (a === null || b === null || c === null || d === null) continue;
      const code = (a > level ? 1 : 0) | (b > level ? 2 : 0) | (c > level ? 4 : 0) | (d > level ? 8 : 0);
      if (code === 0 || code === 15) continue;
      const r0 = g.r[i];
      const r1 = g.r[i + 1];
      // Edges: 0 a–b (θ0), 1 b–c (r1), 2 c–d (θ1), 3 d–a (r0).
      const edge = (k: number): [number, number] =>
        k === 0
          ? cross(r0, t0, a, r1, t0, b)
          : k === 1
            ? cross(r1, t0, b, r1, t1, c)
            : k === 2
              ? cross(r1, t1, c, r0, t1, d)
              : cross(r0, t1, d, r0, t0, a);
      const seg = (p: number, q: number) => {
        const [x0, y0] = edge(p);
        const [x1, y1] = edge(q);
        out.push(x0, y0, x1, y1);
      };
      if (code === 5 || code === 10) {
        // Saddle: the cell centre decides which corners connect.
        const centreHigh = (a + b + c + d) / 4 > level;
        if ((code === 5) === centreHigh) {
          seg(0, 1);
          seg(2, 3);
        } else {
          seg(3, 0);
          seg(1, 2);
        }
        continue;
      }
      const edges: number[] = [];
      if ((a > level) !== (b > level)) edges.push(0);
      if ((b > level) !== (c > level)) edges.push(1);
      if ((c > level) !== (d > level)) edges.push(2);
      if ((d > level) !== (a > level)) edges.push(3);
      if (edges.length === 2) seg(edges[0], edges[1]);
    }
  }
  return out;
}
