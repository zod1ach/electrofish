/**
 * A DC cable's field at any point of a route sample, for the route explorer.
 *
 * Mirrors `api/cable_3d.section_values` in the backend: the same line-current
 * field (`fa.dc_line_field`), the same rotation of the Earth's field into the
 * cable frame (main_code_field_plots.m lines 748-757) and the same four
 * quantities. The explorer can therefore draw a cross-section anywhere along a
 * route, instantly, and it agrees with the run's stored corridor maps.
 * `lib/__tests__/route-field.test.ts` checks it against values the backend
 * wrote (`backend/tools/make_route_field_fixture.py`).
 *
 * The cable frame: x across the cable (to the right, looking along the
 * heading), y up for a level cable, the axis along the heading. A positive
 * slope tilts the axis up.
 *
 * A cross-section is evaluated on a graded polar mesh about the conductors
 * (`section-mesh.ts`, a copy of the backend's), so the conductors come out as
 * true circles however far the map is zoomed.
 */

import {
  dcMesh,
  hiddenNodes,
  meshNodes,
  type MeshPresetName,
  type MeshWindow,
  type SectionMesh,
} from "@/lib/section-mesh";
import type { RoutePoint } from "@/types/runs";

/** `[x, y, sign, radius]` in metres; the sign of `sign` sets the current direction. */
export type Conductor = [number, number, number, number];

/**
 * - `angle`: direction change of the field, 0–180°;
 * - `strength`: log₁₀(|B_total| / |B_earth|);
 * - `deviation`: turn of the horizontal field (a compass), degrees, + towards east;
 * - `cable`: the cable's own |B| in nT;
 * - `anomaly`: the scalar anomaly ΔF = |B_total| − |B_earth| in nT, what a
 *   total-field magnetometer records.
 */
export type RouteQuantity = "angle" | "strength" | "deviation" | "cable" | "anomaly";

/** What changes from one route sample to the next. */
export interface RouteFrame {
  bearingDeg: number;
  slopeDeg: number;
  /** Earth's field north, east and down (nT). */
  earthN: number;
  earthE: number;
  earthD: number;
}

/** A frame with the cable axes and the Earth's field in them, ready to evaluate. */
export interface PreparedFrame {
  xHat: [number, number, number];
  yHat: [number, number, number];
  /** Earth's field in the cable frame (T). */
  ex: number;
  ey: number;
  ez: number;
  /** Earth's field north and east (T). */
  bn: number;
  be: number;
  /** |B_earth| (T). */
  norm: number;
}

const DEG = Math.PI / 180;
/** µ0 / 2π. */
const MU0_OVER_2PI = 2e-7;

export function prepareFrame(frame: RouteFrame): PreparedFrame {
  const ca = Math.cos(frame.bearingDeg * DEG);
  const sa = Math.sin(frame.bearingDeg * DEG);
  const cs = Math.cos(frame.slopeDeg * DEG);
  const ss = Math.sin(frame.slopeDeg * DEG);
  const xHat: [number, number, number] = [-sa, ca, 0];
  const yHat: [number, number, number] = [-ca * ss, -sa * ss, -cs];
  const zHat: [number, number, number] = [ca * cs, sa * cs, -ss];
  const b = [frame.earthN * 1e-9, frame.earthE * 1e-9, frame.earthD * 1e-9];
  const dot = (u: number[]) => u[0] * b[0] + u[1] * b[1] + u[2] * b[2];
  return {
    xHat,
    yHat,
    ex: dot(xHat),
    ey: dot(yHat),
    ez: dot(zHat),
    bn: b[0],
    be: b[1],
    norm: Math.sqrt(b[0] * b[0] + b[1] * b[1] + b[2] * b[2]),
  };
}

/** The conductors as flat arrays, and µ0 I / 2π: the field at many points without allocating. */
interface LineCurrents {
  x: Float64Array;
  y: Float64Array;
  sign: Float64Array;
  k: number;
}

function lineCurrents(layout: Conductor[], currentA: number): LineCurrents {
  return {
    x: Float64Array.from(layout, (c) => c[0]),
    y: Float64Array.from(layout, (c) => c[1]),
    sign: Float64Array.from(layout, (c) => (c[2] < 0 ? -1 : 1)),
    k: MU0_OVER_2PI * currentA,
  };
}

/**
 * The line currents' field (T) at (x, y), whether or not the point is inside a
 * conductor, written to `bx[at]` and `by[at]`.
 */
function lineFieldInto(c: LineCurrents, x: number, y: number, bx: Float64Array, by: Float64Array, at: number): void {
  let ax = 0;
  let ay = 0;
  for (let i = 0; i < c.x.length; i++) {
    const dx = x - c.x[i];
    const dy = y - c.y[i];
    const r2 = dx * dx + dy * dy;
    ax += (c.sign[i] * -dy) / r2;
    ay += (c.sign[i] * dx) / r2;
  }
  bx[at] = c.k * ax;
  by[at] = c.k * ay;
}

/** The cable's own field (T) at (x, y), or null inside a conductor. */
export function cableField(
  layout: Conductor[],
  currentA: number,
  x: number,
  y: number,
): [number, number] | null {
  for (const [cx, cy, , radius] of layout) {
    if (Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy)) < radius) return null;
  }
  const bx = new Float64Array(1);
  const by = new Float64Array(1);
  lineFieldInto(lineCurrents(layout, currentA), x, y, bx, by, 0);
  return [bx[0], by[0]];
}

/** One quantity at (x, y); NaN inside a conductor. */
export function quantityAt(
  layout: Conductor[],
  currentA: number,
  frame: PreparedFrame,
  x: number,
  y: number,
  quantity: RouteQuantity,
): number {
  const field = cableField(layout, currentA, x, y);
  if (!field) return NaN;
  return quantityFrom(frame, quantity)(field[0], field[1]);
}

/** One quantity as a function of the cable's own field (T), for one route sample. */
export function quantityFrom(frame: PreparedFrame, quantity: RouteQuantity): (bx: number, by: number) => number {
  if (quantity === "cable") return (bx, by) => Math.hypot(bx, by) * 1e9;
  const { bn, be, ex, ey, ez, norm } = frame;
  if (quantity === "deviation") {
    const [xn, xe] = frame.xHat;
    const [yn, ye] = frame.yHat;
    return (bx, by) => {
      const tn = bn + bx * xn + by * yn;
      const te = be + bx * xe + by * ye;
      return Math.atan2(bn * te - be * tn, bn * tn + be * te) / DEG;
    };
  }
  if (quantity === "strength") {
    return (bx, by) => {
      const tx = bx + ex;
      const ty = by + ey;
      return Math.log10(Math.sqrt(tx * tx + ty * ty + ez * ez) / norm);
    };
  }
  if (quantity === "anomaly") {
    return (bx, by) => {
      const tx = bx + ex;
      const ty = by + ey;
      return (Math.sqrt(tx * tx + ty * ty + ez * ez) - norm) * 1e9;
    };
  }
  return (bx, by) => {
    const tx = bx + ex;
    const ty = by + ey;
    const total = Math.sqrt(tx * tx + ty * ty + ez * ez);
    const cos = (tx * ex + ty * ey + ez * ez) / (norm * total);
    return Math.acos(Math.max(-1, Math.min(1, cos))) / DEG;
  };
}

/**
 * The cable's own field over a cross-section window, on a graded polar mesh.
 * It does not depend on the route sample (heading, slope, Earth field), so one
 * serves every point of the route while the window stays the same.
 */
export interface SectionField {
  mesh: SectionMesh;
  window: MeshWindow;
  /** The field (T) at each node, flattened `spoke * nr + ring`; NaN where the map leaves a node out. */
  bx: Float64Array;
  by: Float64Array;
}

export function sectionField(
  layout: Conductor[],
  currentA: number,
  window: MeshWindow,
  preset: MeshPresetName = "fine",
): SectionField {
  const mesh = dcMesh(layout, window, preset);
  const nodes = meshNodes(mesh);
  const hidden = hiddenNodes(mesh, nodes, layout, window);
  const currents = lineCurrents(layout, currentA);
  const n = mesh.nr * mesh.nth;
  const bx = new Float64Array(n);
  const by = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    if (hidden[k]) {
      bx[k] = NaN;
      by[k] = NaN;
      continue;
    }
    // Nodes just inside a conductor keep the line-current field, as the
    // backend's maps do: the cells across the surface then render right up to
    // it, and the conductor's disc is cut out when the map is drawn.
    lineFieldInto(currents, nodes.x[k], nodes.y[k], bx, by, k);
  }
  return { mesh, window, bx, by };
}

/** One quantity over a section for one route sample: `z[spoke][ring]`, null where left out. */
export function sectionValues(
  field: SectionField,
  frame: PreparedFrame,
  quantity: RouteQuantity,
): (number | null)[][] {
  const { nr, nth } = field.mesh;
  const { bx, by } = field;
  const value = quantityFrom(frame, quantity);
  const z: (number | null)[][] = new Array(nth);
  for (let j = 0; j < nth; j++) {
    const row: (number | null)[] = new Array(nr);
    for (let i = 0, k = j * nr; i < nr; i++, k++) {
      const fx = bx[k];
      if (Number.isNaN(fx)) {
        row[i] = null;
        continue;
      }
      const v = value(fx, by[k]);
      row[i] = Number.isFinite(v) ? v : null;
    }
    z[j] = row;
  }
  return z;
}

/* ── Interpolating the stored samples ── */

/** The route at one distance: position, frame and depth, between stored samples. */
export interface RouteAt {
  distanceM: number;
  lon: number;
  lat: number;
  frame: RouteFrame;
  elevationM: number | null;
  waterDepthM: number | null;
  /** Height of the sea surface above the cable centre, null on land or without depth. */
  surfaceHeightM: number | null;
  /**
   * Height above the cable centre of the seabed line the exposure is measured
   * on (the top of any rock over the cable), from the nearest sample: it steps
   * where the installation changes. Null for runs that did not store it.
   */
  seabedLevelM: number | null;
  /** Height of the sensor level above the cable centre, null without one. */
  sensorHeightM: number | null;
  /** How the cable is installed at the nearest sample, when the run varies it. */
  coverKind: "buried" | "surface" | "berm" | null;
  /** Index of the nearest stored sample. */
  nearest: number;
}

function num(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function lerp(a: number | null, b: number | null, t: number): number | null {
  if (a === null || b === null) return t < 0.5 ? a : b;
  return a + (b - a) * t;
}

/** Linear between the two samples either side; the bearing takes the short way round. */
export function routeAt(points: RoutePoint[], distanceM: number): RouteAt | null {
  const usable = points.filter(
    (p) =>
      num(p.distance_m) !== null &&
      num(p.bearing_deg) !== null &&
      num(p.earth_n_nT) !== null &&
      num(p.earth_e_nT) !== null &&
      num(p.earth_d_nT) !== null,
  );
  if (usable.length === 0) return null;
  const d = Math.max(usable[0].distance_m as number, Math.min(distanceM, usable[usable.length - 1].distance_m as number));
  let hi = usable.findIndex((p) => (p.distance_m as number) >= d);
  if (hi <= 0) hi = Math.min(1, usable.length - 1);
  const lo = Math.max(0, hi - 1);
  const a = usable[lo];
  const b = usable[hi];
  const span = (b.distance_m as number) - (a.distance_m as number);
  const t = span > 0 ? (d - (a.distance_m as number)) / span : 0;
  const turn = ((((b.bearing_deg as number) - (a.bearing_deg as number) + 540) % 360) + 360) % 360 - 180;
  const bearing = ((((a.bearing_deg as number) + turn * t) % 360) + 360) % 360;
  const value = (key: keyof RoutePoint) =>
    lerp(num(a[key] as number | null | undefined), num(b[key] as number | null | undefined), t);
  const near = t < 0.5 ? a : b;
  return {
    distanceM: d,
    lon: value("lon") as number,
    lat: value("lat") as number,
    frame: {
      bearingDeg: bearing,
      slopeDeg: value("slope_deg") ?? 0,
      earthN: value("earth_n_nT") as number,
      earthE: value("earth_e_nT") as number,
      earthD: value("earth_d_nT") as number,
    },
    elevationM: value("elevation_m"),
    waterDepthM: value("water_depth_m"),
    surfaceHeightM: value("surface_height_m"),
    seabedLevelM: num(near.seabed_level_m),
    sensorHeightM: num(near.sensor_height_m),
    coverKind:
      near.cover_kind === "buried" || near.cover_kind === "surface" || near.cover_kind === "berm"
        ? near.cover_kind
        : null,
    nearest: points.indexOf(near),
  };
}
