/**
 * Geometry for the 3D route view, kept free of WebGL so it can be tested.
 *
 * Everything is placed in a local frame centred on the middle of the route:
 * kilometres east and north on a tangent plane (fine over the few hundred
 * kilometres of a cable route), and height in kilometres. Scene coordinates
 * follow three.js: x east, y up, z south.
 *
 * Two exaggerations make a cable corridor visible at route scale, and both are
 * always shown to the reader:
 *  - **vertical**, applied to every height (seabed, land, the cable);
 *  - **lateral**, applied to distances across the cable (the corridor ribbon),
 *    which are metres against a route of hundreds of kilometres. Left
 *    automatic, it follows the zoom so the ribbon keeps a readable width.
 *
 * The overview stops zooming in where the seabed data runs out of detail; the
 * true-scale close-up of a point takes over from there.
 */

import type { RoutePoint } from "@/types/runs";
import { routeAt } from "@/lib/route-field";

export const EARTH_RADIUS_KM = 6371.0088;
const DEG = Math.PI / 180;

/** The tangent plane: its origin and the east–west scale there. */
export interface LocalFrame {
  lon0: number;
  lat0: number;
  cosLat: number;
}

/** A frame centred on a `[lon_min, lat_min, lon_max, lat_max]` box. */
export function localFrame(bbox: [number, number, number, number]): LocalFrame {
  const lon0 = (bbox[0] + bbox[2]) / 2;
  const lat0 = (bbox[1] + bbox[3]) / 2;
  return { lon0, lat0, cosLat: Math.cos(lat0 * DEG) };
}

/** Kilometres east and north of the frame's origin. */
export function project(frame: LocalFrame, lon: number, lat: number): { east: number; north: number } {
  return {
    east: EARTH_RADIUS_KM * frame.cosLat * (lon - frame.lon0) * DEG,
    north: EARTH_RADIUS_KM * (lat - frame.lat0) * DEG,
  };
}

/** The inverse of {@link project}. */
export function unproject(frame: LocalFrame, east: number, north: number): { lon: number; lat: number } {
  return {
    lon: frame.lon0 + east / (EARTH_RADIUS_KM * frame.cosLat * DEG),
    lat: frame.lat0 + north / (EARTH_RADIUS_KM * DEG),
  };
}

/** Scene position for a point `east`/`north` km, `upM` metres high, heights × `vertical`. */
export function toScene(east: number, north: number, upM: number, vertical: number): [number, number, number] {
  return [east, (upM * vertical) / 1000, -north];
}

const NICE = [1, 2, 2.5, 5, 10];

/** The largest 1 / 2 / 2.5 / 5 × 10ⁿ not above `value` (at least 1). */
export function niceFloor(value: number): number {
  if (!Number.isFinite(value) || value <= 1) return 1;
  const base = 10 ** Math.floor(Math.log10(value));
  let best = base;
  for (const step of NICE) if (step * base <= value * (1 + 1e-9)) best = step * base;
  return best;
}

/**
 * Vertical exaggeration that makes the relief about 8 % of the route's
 * horizontal extent — enough to read the seabed's shape without it towering.
 */
export function autoVertical(extentKm: number, reliefRangeM: number): number {
  const range = Math.max(reliefRangeM, 20);
  return Math.min(1000, niceFloor((0.08 * extentKm * 1000) / range));
}

/** Lateral exaggeration that makes a corridor ±`halfWidthM` about 2 % of the extent wide. */
export function autoLateral(extentKm: number, halfWidthM: number): number {
  if (!(halfWidthM > 0)) return 1;
  return Math.min(100000, niceFloor((0.02 * extentKm * 1000) / (2 * halfWidthM)));
}

/* ── Terrain ── */

/** A regular elevation grid: `z[row][col]`, rows along `lats` (south to north), metres. */
export interface TerrainGrid {
  lons: number[];
  lats: number[];
  z: (number | null)[][];
}

/**
 * Land height as drawn: `cap · tanh(z / cap)` above sea level, unchanged below.
 * Monotonic, so the coast keeps its shape, but bounded by `cap`.
 */
export function landHeight(elevationM: number, capM: number): number {
  return elevationM > 0 ? capM * Math.tanh(elevationM / capM) : elevationM;
}

/**
 * The grid with its land softly capped at half the deepest seabed in it (at
 * least 50 m): the exaggeration that makes the seabed readable would turn
 * coastal mountains into towers that hide the route.
 */
export function capLand(grid: TerrainGrid): TerrainGrid {
  let deepest = 0;
  for (const row of grid.z) for (const v of row) if (typeof v === "number" && v < deepest) deepest = v;
  const cap = Math.max(50, -deepest / 2);
  return {
    ...grid,
    z: grid.z.map((row) => row.map((v) => (typeof v === "number" ? landHeight(v, cap) : v))),
  };
}

/** Vertex positions of the terrain surface, row by row (a gap reads as sea level). */
export function terrainPositions(frame: LocalFrame, grid: TerrainGrid, vertical: number): Float32Array {
  const nx = grid.lons.length;
  const ny = grid.lats.length;
  const out = new Float32Array(nx * ny * 3);
  for (let r = 0; r < ny; r++) {
    for (let c = 0; c < nx; c++) {
      const { east, north } = project(frame, grid.lons[c], grid.lats[r]);
      const z = grid.z[r]?.[c];
      const p = toScene(east, north, typeof z === "number" ? z : 0, vertical);
      const o = (r * nx + c) * 3;
      out[o] = p[0];
      out[o + 1] = p[1];
      out[o + 2] = p[2];
    }
  }
  return out;
}

/**
 * Two triangles per cell of an `nx` × `ny` vertex grid, counter-clockwise from
 * above. Given the vertex `heights`, each cell is split along the diagonal
 * whose ends differ least, which follows ridges and channels instead of
 * creasing them all the same way.
 */
export function gridIndices(nx: number, ny: number, heights?: ArrayLike<number>): Uint32Array {
  const out = new Uint32Array(Math.max(0, (nx - 1) * (ny - 1) * 6));
  let k = 0;
  for (let r = 0; r < ny - 1; r++) {
    for (let c = 0; c < nx - 1; c++) {
      const a = r * nx + c;
      const b = a + 1;
      const d = a + nx;
      const e = d + 1;
      if (heights && Math.abs(heights[a] - heights[e]) < Math.abs(heights[b] - heights[d])) {
        out[k++] = a;
        out[k++] = b;
        out[k++] = e;
        out[k++] = a;
        out[k++] = e;
        out[k++] = d;
        continue;
      }
      out[k++] = a;
      out[k++] = b;
      out[k++] = d;
      out[k++] = b;
      out[k++] = e;
      out[k++] = d;
    }
  }
  return out;
}

/** Mean spacing of a terrain grid's nodes (km): the coarser of east–west and north–south. */
export function terrainSpacingKm(frame: LocalFrame, grid: TerrainGrid): number {
  const nx = grid.lons.length;
  const ny = grid.lats.length;
  if (nx < 2 || ny < 2) return 0;
  const sw = project(frame, grid.lons[0], grid.lats[0]);
  const ne = project(frame, grid.lons[nx - 1], grid.lats[ny - 1]);
  return Math.max(Math.abs(ne.east - sw.east) / (nx - 1), Math.abs(ne.north - sw.north) / (ny - 1));
}

/** Terrain elevation (m) at a lon/lat, bilinear; null outside the grid or next to a gap. */
export function terrainAt(grid: TerrainGrid, lon: number, lat: number): number | null {
  const nx = grid.lons.length;
  const ny = grid.lats.length;
  if (nx < 2 || ny < 2) return null;
  const fx = ((lon - grid.lons[0]) / (grid.lons[nx - 1] - grid.lons[0])) * (nx - 1);
  const fy = ((lat - grid.lats[0]) / (grid.lats[ny - 1] - grid.lats[0])) * (ny - 1);
  if (!(fx >= 0 && fx <= nx - 1 && fy >= 0 && fy <= ny - 1)) return null;
  const c0 = Math.min(Math.floor(fx), nx - 2);
  const r0 = Math.min(Math.floor(fy), ny - 2);
  const t = fx - c0;
  const u = fy - r0;
  const z00 = grid.z[r0]?.[c0];
  const z01 = grid.z[r0]?.[c0 + 1];
  const z10 = grid.z[r0 + 1]?.[c0];
  const z11 = grid.z[r0 + 1]?.[c0 + 1];
  if ([z00, z01, z10, z11].some((v) => typeof v !== "number")) return null;
  return (
    (z00 as number) * (1 - t) * (1 - u) +
    (z01 as number) * t * (1 - u) +
    (z10 as number) * (1 - t) * u +
    (z11 as number) * t * u
  );
}

/* ── The route and its corridor ── */

/** The route at one corridor column. */
export interface RouteColumn {
  distanceM: number;
  lon: number;
  lat: number;
  east: number;
  north: number;
  headingDeg: number;
  /** Seabed (or ground) elevation, m; null without bathymetry. */
  elevationM: number | null;
}

/** The route at each of `distancesM`, from the stored samples. */
export function routeColumns(points: RoutePoint[], distancesM: number[], frame: LocalFrame): RouteColumn[] {
  const out: RouteColumn[] = [];
  for (const d of distancesM) {
    const at = routeAt(points, d);
    if (!at) continue;
    const { east, north } = project(frame, at.lon, at.lat);
    out.push({
      distanceM: at.distanceM,
      lon: at.lon,
      lat: at.lat,
      east,
      north,
      headingDeg: at.frame.bearingDeg,
      elevationM: at.elevationM,
    });
  }
  return out;
}

/** Unit vector (east, north) to the right of a heading measured clockwise from north. */
export function rightOf(headingDeg: number): { east: number; north: number } {
  const h = headingDeg * DEG;
  return { east: Math.cos(h), north: -Math.sin(h) };
}

/**
 * Vertices of the corridor ribbon: one per (column, offset), column-major —
 * vertex `j * offsets.length + i` is column `j`, offset `i`. Offsets are metres
 * across the cable, multiplied by `lateral`; `heightM(column, east, north)` gives
 * the height to lay that vertex at (before the vertical exaggeration).
 */
export function ribbonPositions(
  columns: RouteColumn[],
  offsetsM: number[],
  lateral: number,
  vertical: number,
  heightM: (column: RouteColumn, east: number, north: number) => number,
): Float32Array {
  const m = offsetsM.length;
  const out = new Float32Array(columns.length * m * 3);
  columns.forEach((col, j) => {
    const right = rightOf(col.headingDeg);
    offsetsM.forEach((offset, i) => {
      const across = (offset * lateral) / 1000;
      const east = col.east + right.east * across;
      const north = col.north + right.north * across;
      const p = toScene(east, north, heightM(col, east, north), vertical);
      const o = (j * m + i) * 3;
      out[o] = p[0];
      out[o + 1] = p[1];
      out[o + 2] = p[2];
    });
  });
  return out;
}

/** Triangles joining neighbouring columns of a ribbon with `m` vertices per column. */
export function ribbonIndices(columns: number, m: number): Uint32Array {
  // The same lattice as a terrain grid, with columns as rows.
  return gridIndices(m, columns);
}

/** The column a vertex of a ribbon belongs to. */
export function ribbonColumnOf(vertex: number, m: number): number {
  return Math.floor(vertex / m);
}

/**
 * Colour per ribbon vertex from a corridor map `z[offset][column]`. `toT` maps a
 * value to its place on the colour bar (the 2D map's own mapping, so log and
 * two-sided colour match it), or null where the value has no colour; `ramp` is
 * the colour table (`[r,g,b,…]`, any colour space). A missing value takes
 * `missing`.
 */
export function ribbonColors(
  z: (number | null)[][],
  columnIndex: number[],
  toT: (value: number) => number | null,
  ramp: ArrayLike<number>,
  missing: [number, number, number],
): Float32Array {
  const m = z.length;
  const steps = ramp.length / 3;
  const out = new Float32Array(columnIndex.length * m * 3);
  columnIndex.forEach((col, j) => {
    for (let i = 0; i < m; i++) {
      const v = z[i]?.[col];
      const o = (j * m + i) * 3;
      const t = typeof v === "number" && Number.isFinite(v) ? toT(v) : null;
      if (t === null) {
        out[o] = missing[0];
        out[o + 1] = missing[1];
        out[o + 2] = missing[2];
        continue;
      }
      const k = Math.max(0, Math.min(steps - 1, Math.floor(t * steps))) * 3;
      out[o] = ramp[k];
      out[o + 1] = ramp[k + 1];
      out[o + 2] = ramp[k + 2];
    }
  });
  return out;
}

/* ── Colour ── */

/**
 * One sRGB channel (0–1) in linear light. three.js shades vertex colours as
 * linear values, so colours written in sRGB (the palettes, the plots' ramps)
 * must be converted or they come out washed out.
 */
export function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** A colour ramp of sRGB bytes (`[r,g,b,…]`) as linear floats. */
export function linearRamp(ramp: Uint8ClampedArray): Float32Array {
  const out = new Float32Array(ramp.length);
  for (let i = 0; i < ramp.length; i++) out[i] = srgbToLinear(ramp[i] / 255);
  return out;
}

/* ── Camera ── */

/**
 * Scale of a sprite drawn without perspective (`sizeAttenuation: false`) so it
 * is `px` pixels tall in a viewport `viewportPx` tall with a vertical field of
 * view of `fovDeg`: the marker stays the same size at every zoom.
 */
export function spriteScale(px: number, viewportPx: number, fovDeg: number): number {
  return (2 * px * Math.tan((fovDeg * DEG) / 2)) / Math.max(1, viewportPx);
}

type Vec3 = [number, number, number];

/**
 * Clipping planes that keep a box in view from a camera: the far plane just
 * past the farthest corner, the near plane halfway to the box from outside it,
 * or a small fraction of the distance to the target from inside it. Never more
 * than 1e5 apart, which a depth buffer resolves.
 */
export function clipRange(camera: Vec3, target: Vec3, box: { min: Vec3; max: Vec3 }): { near: number; far: number } {
  let farthest = 0;
  for (const x of [box.min[0], box.max[0]]) {
    for (const y of [box.min[1], box.max[1]]) {
      for (const z of [box.min[2], box.max[2]]) {
        farthest = Math.max(farthest, Math.hypot(x - camera[0], y - camera[1], z - camera[2]));
      }
    }
  }
  const far = Math.max(1e-6, farthest * 1.05);
  const outside = Math.hypot(
    Math.max(box.min[0] - camera[0], 0, camera[0] - box.max[0]),
    Math.max(box.min[1] - camera[1], 0, camera[1] - box.max[1]),
    Math.max(box.min[2] - camera[2], 0, camera[2] - box.max[2]),
  );
  const toTarget = Math.hypot(target[0] - camera[0], target[1] - camera[1], target[2] - camera[2]);
  const near = outside > 0 ? 0.5 * outside : 0.02 * toTarget;
  return { near: Math.max(near, far * 1e-5), far };
}

/** The finest seabed spacing the relief model holds: 60 arc seconds (km). */
export const RELIEF_SPACING_KM = (60 / 3600) * EARTH_RADIUS_KM * DEG;

/**
 * Closest the overview camera may come to its target (km): six cells of the
 * seabed data, or 1 % of the route, whichever is larger. Closer than that the
 * relief is flat triangles and the exaggerations stop making sense; the
 * true-scale close-up shows the cable itself.
 */
export function overviewMinDistance(spacingKm: number, extentKm: number): number {
  return Math.max(6 * Math.max(spacingKm, RELIEF_SPACING_KM), 0.01 * extentKm);
}

/**
 * Automatic exaggeration across the cable for a camera `distanceKm` from its
 * target: the corridor ±`halfWidthM` about 5 % of the view's height, never
 * more than the whole-route value. Closer views need less of it.
 */
export function viewLateral(distanceKm: number, fovDeg: number, extentKm: number, halfWidthM: number): number {
  if (!(halfWidthM > 0)) return 1;
  const viewKm = 2 * distanceKm * Math.tan((fovDeg * DEG) / 2);
  const fit = niceFloor((0.05 * viewKm * 1000) / (2 * halfWidthM));
  return Math.max(1, Math.min(autoLateral(extentKm, halfWidthM), fit));
}

/** The height to orbit the whole route about (m): the median seabed along it, at most sea level. */
export function routePivotHeight(columns: { elevationM: number | null }[]): number {
  const zs = columns
    .map((c) => c.elevationM)
    .filter((z): z is number => typeof z === "number" && Number.isFinite(z))
    .sort((a, b) => a - b);
  if (zs.length === 0) return 0;
  return Math.min(0, zs[Math.floor(zs.length / 2)]);
}

/** Horizontal size of a set of columns (km): the larger of the east and north spans. */
export function extentKm(columns: { east: number; north: number }[]): number {
  if (columns.length === 0) return 1;
  let e0 = Infinity;
  let e1 = -Infinity;
  let n0 = Infinity;
  let n1 = -Infinity;
  for (const c of columns) {
    e0 = Math.min(e0, c.east);
    e1 = Math.max(e1, c.east);
    n0 = Math.min(n0, c.north);
    n1 = Math.max(n1, c.north);
  }
  return Math.max(e1 - e0, n1 - n0, 1);
}
