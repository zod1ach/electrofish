/**
 * Graded polar meshes for cross-sections computed in the browser.
 *
 * A copy of the DC half of `backend/calculations/mesh.py`, so a cross-section
 * the route explorer draws sits on the same kind of mesh as a stored DC
 * cross-section map: rings finest at every conductor surface and spreading out
 * with distance, uniform spokes, about the middle of the conductor group. Drawn
 * per screen pixel (`polar-mesh.ts`), a conductor is a true circle at any zoom
 * rather than the stepped outline a uniform grid gives it.
 *
 * The masks follow the backend too: a node is left out when it lies more than
 * one node beyond the window, or more than one node inside a conductor. The
 * node of margin either side of each edge keeps the cells that straddle it
 * whole, and the renderer applies the edge itself (the window, and each
 * conductor's `circle` shape as a hole).
 *
 * `lib/__tests__/section-mesh.test.ts` checks the rings and masks against
 * values the backend wrote (`backend/tools/make_route_field_fixture.py`).
 */

/** `[x, y, sign, radius]` in metres, as `fa.dc_layout` returns it. */
export type MeshConductor = [number, number, number, number];

export interface MeshWindow {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export interface MeshPreset {
  /** Ring spacing at a conductor surface (m). */
  h0: number;
  /** Growth of the spacing per ring away from a surface. */
  growth: number;
  /** Spokes round a full turn. */
  nTheta: number;
  /** Coarsest spacing, as a fraction of the outer radius. */
  hMaxFraction: number;
}

export type MeshPresetName = "standard" | "fine" | "ultra";

/** `DC_MESH_PRESETS` in `calculations/mesh.py`. */
export const DC_MESH_PRESETS: Record<MeshPresetName, MeshPreset> = {
  standard: { h0: 2.0e-3, growth: 1.07, nTheta: 360, hMaxFraction: 1 / 60 },
  fine: { h0: 5.0e-4, growth: 1.05, nTheta: 480, hMaxFraction: 1 / 120 },
  ultra: { h0: 1.0e-4, growth: 1.04, nTheta: 720, hMaxFraction: 1 / 240 },
};

/** Most rings a mesh may have, whatever the window (`MAX_RINGS`). */
export const MAX_RINGS = 2000;

export interface SectionMesh {
  cx: number;
  cy: number;
  /** Ring radii, ascending (m). */
  r: number[];
  /** Spoke angles (rad), uniform over one turn. */
  theta: number[];
  /** Spoke angles in degrees, for the plot payload. */
  thetaDeg: number[];
  nr: number;
  nth: number;
  preset: MeshPresetName;
}

/** Radii from `rStart` to `rEnd` (both included), graded towards `targets` (`graded_radii`). */
export function gradedRadii(
  rStart: number,
  rEnd: number,
  targets: number[],
  h0: number,
  growth: number,
  hMax: number,
): number[] {
  if (!(Number.isFinite(rStart) && Number.isFinite(rEnd)) || rEnd <= rStart) {
    throw new Error("gradedRadii needs rEnd > rStart");
  }
  const ts = targets.filter((t) => Number.isFinite(t));
  if (ts.length === 0) ts.push(rStart);
  const slope = Math.max(growth - 1, 1e-6);
  const out = [rStart];
  let r = rStart;
  while (r < rEnd && out.length < MAX_RINGS) {
    let h = hMax;
    for (const t of ts) h = Math.min(h, h0 + slope * Math.abs(r - t));
    r = r + Math.max(h, h0);
    out.push(Math.min(r, rEnd));
  }
  if (out[out.length - 1] < rEnd) out.push(rEnd);
  return out.filter((v, i) => i === 0 || v !== out[i - 1]);
}

/** Distance from the centre to the window's furthest corner (`window_reach`). */
export function windowReach(cx: number, cy: number, w: MeshWindow): number {
  let reach = 0;
  for (const x of [w.x0, w.x1]) {
    for (const y of [w.y0, w.y1]) reach = Math.max(reach, Math.hypot(x - cx, y - cy));
  }
  return reach;
}

/**
 * Mesh about the middle of a DC conductor group (`dc_mesh`): finest at the
 * inner and outer surface of every conductor, measured from the centre,
 * starting just off the centre so a touching pair is resolved where it meets.
 */
export function dcMesh(layout: MeshConductor[], w: MeshWindow, preset: MeshPresetName = "fine"): SectionMesh {
  const p = DC_MESH_PRESETS[preset];
  const xs = layout.map((c) => c[0]);
  const ys = layout.map((c) => c[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const targets = [0];
  for (const [x0, y0, , radius] of layout) {
    const d = Math.hypot(x0 - cx, y0 - cy);
    targets.push(Math.max(d - radius, 0), d + radius);
  }
  const rEnd = Math.max(windowReach(cx, cy, w), Math.max(...targets) * 1.05);
  const hMax = Math.max(rEnd * p.hMaxFraction, p.h0);
  const r = gradedRadii(p.h0 * 0.5, rEnd, targets, p.h0, p.growth, hMax);
  // np.linspace(0, 2π, n, endpoint=False): j · (2π / n).
  const step = (2 * Math.PI) / p.nTheta;
  const theta = Array.from({ length: p.nTheta }, (_, j) => j * step);
  return {
    cx,
    cy,
    r,
    theta,
    thetaDeg: Array.from({ length: p.nTheta }, (_, j) => (360 * j) / p.nTheta),
    nr: r.length,
    nth: p.nTheta,
    preset,
  };
}

/* ── Node masks, flattened `j * nr + i` (spoke j, ring i) ── */

/** Node coordinates, flattened. */
export function meshNodes(mesh: SectionMesh): { x: Float64Array; y: Float64Array } {
  const { nr, nth } = mesh;
  const x = new Float64Array(nr * nth);
  const y = new Float64Array(nr * nth);
  for (let j = 0; j < nth; j++) {
    const c = Math.cos(mesh.theta[j]);
    const s = Math.sin(mesh.theta[j]);
    for (let i = 0; i < nr; i++) {
      x[j * nr + i] = mesh.cx + mesh.r[i] * c;
      y[j * nr + i] = mesh.cy + mesh.r[i] * s;
    }
  }
  return { x, y };
}

/** `mask` plus every node one spoke or one ring away from it, θ wrapping (`grow`). */
export function growMask(mask: Uint8Array, nr: number, nth: number): Uint8Array {
  const keep = new Uint8Array(mask.length);
  for (let j = 0; j < nth; j++) {
    const prev = ((j + nth - 1) % nth) * nr;
    const next = ((j + 1) % nth) * nr;
    const row = j * nr;
    for (let i = 0; i < nr; i++) keep[row + i] = mask[row + i] | mask[prev + i] | mask[next + i];
  }
  const grown = keep.slice();
  for (let j = 0; j < nth; j++) {
    const row = j * nr;
    for (let i = 0; i < nr; i++) {
      if (i > 0) grown[row + i] |= keep[row + i - 1];
      if (i < nr - 1) grown[row + i] |= keep[row + i + 1];
    }
  }
  return grown;
}

/**
 * Nodes a map leaves out (`deep_inside` per conductor, or `beyond_window`):
 * more than one node inside a conductor, or more than one node outside the
 * window. Each conductor is taken on its own, so touching cables each keep
 * their margin where they meet.
 */
export function hiddenNodes(
  mesh: SectionMesh,
  nodes: { x: Float64Array; y: Float64Array },
  layout: MeshConductor[],
  w: MeshWindow,
): Uint8Array {
  const { nr, nth } = mesh;
  const n = nr * nth;
  const inside = new Uint8Array(n);
  for (let k = 0; k < n; k++) {
    const x = nodes.x[k];
    const y = nodes.y[k];
    inside[k] = x >= w.x0 && x <= w.x1 && y >= w.y0 && y <= w.y1 ? 1 : 0;
  }
  const near = growMask(inside, nr, nth);
  const hidden = new Uint8Array(n);
  for (let k = 0; k < n; k++) hidden[k] = near[k] ? 0 : 1;
  for (const [x0, y0, , radius] of layout) {
    const outside = new Uint8Array(n).fill(1);
    for (let k = 0; k < n; k++) {
      // Outside the conductor's bounding square is outside the conductor.
      const dx = nodes.x[k] - x0;
      if (dx >= radius || dx <= -radius) continue;
      const dy = nodes.y[k] - y0;
      if (dy >= radius || dy <= -radius) continue;
      if (Math.hypot(dx, dy) < radius) outside[k] = 0;
    }
    const nearOutside = growMask(outside, nr, nth);
    for (let k = 0; k < n; k++) if (!nearOutside[k]) hidden[k] = 1;
  }
  return hidden;
}
