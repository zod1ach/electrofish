/**
 * What the route explorer shows, worked out from a run's results and plots.
 *
 * The explorer is the one place a DC route profile's plots appear: the
 * corridor maps behind its Level and Quantity switches, and every profile along
 * the route as a strip under the cross-section. The Plots tab leaves the same
 * keys out of its gallery, using `routeExplorerPlan` — the function the
 * explorer itself uses to decide whether it can render — so the two never
 * disagree about what is already on screen.
 */

import type { PlotData } from "@/components/D3Plot";
import type { RouteQuantity } from "@/lib/route-field";
import {
  routeExplorerInfo,
  routePoints,
  type RouteExplorerInfo,
  type RoutePoint,
  type RunResults,
} from "@/types/runs";

export type Level = "seabed" | "surface" | "sensor";

export interface QuantityDef {
  id: string;
  level: Level;
  /** The stored corridor map. */
  plot: string;
  quantity: RouteQuantity;
  label: string;
  /** The per-sample column the route map colours by. */
  mapKey: keyof RoutePoint;
}

export const QUANTITIES: QuantityDef[] = [
  {
    id: "seabed_angle",
    level: "seabed",
    plot: "corridor_seabed_angle",
    quantity: "angle",
    label: "Direction change",
    mapKey: "seabed_max_angle_deg",
  },
  {
    id: "seabed_strength",
    level: "seabed",
    plot: "corridor_seabed_strength",
    quantity: "strength",
    label: "Field strength",
    mapKey: "seabed_max_angle_deg",
  },
  {
    id: "seabed_anomaly",
    level: "seabed",
    plot: "corridor_seabed_anomaly",
    quantity: "anomaly",
    label: "Scalar anomaly",
    mapKey: "seabed_max_anomaly_nT",
  },
  {
    id: "surface_deviation",
    level: "surface",
    plot: "corridor_surface_deviation",
    quantity: "deviation",
    label: "Compass deviation",
    mapKey: "surface_max_deviation_deg",
  },
  {
    id: "surface_angle",
    level: "surface",
    plot: "corridor_surface_angle",
    quantity: "angle",
    label: "Direction change",
    mapKey: "surface_max_angle_deg",
  },
  {
    id: "surface_field",
    level: "surface",
    plot: "corridor_surface_field",
    quantity: "cable",
    label: "Cable field",
    mapKey: "surface_cable_field_nT",
  },
  {
    id: "surface_anomaly",
    level: "surface",
    plot: "corridor_surface_anomaly",
    quantity: "anomaly",
    label: "Scalar anomaly",
    mapKey: "surface_max_anomaly_nT",
  },
  {
    id: "sensor_deviation",
    level: "sensor",
    plot: "corridor_sensor_deviation",
    quantity: "deviation",
    label: "Compass deviation",
    mapKey: "sensor_max_deviation_deg",
  },
  {
    id: "sensor_angle",
    level: "sensor",
    plot: "corridor_sensor_angle",
    quantity: "angle",
    label: "Direction change",
    mapKey: "sensor_max_angle_deg",
  },
  {
    id: "sensor_field",
    level: "sensor",
    plot: "corridor_sensor_field",
    quantity: "cable",
    label: "Cable field",
    mapKey: "sensor_cable_field_nT",
  },
  {
    id: "sensor_anomaly",
    level: "sensor",
    plot: "corridor_sensor_anomaly",
    quantity: "anomaly",
    label: "Scalar anomaly",
    mapKey: "sensor_max_anomaly_nT",
  },
];

export const MAP_UNITS: Partial<Record<keyof RoutePoint, string>> = {
  seabed_max_angle_deg: "°",
  surface_max_deviation_deg: "°",
  surface_max_angle_deg: "°",
  surface_cable_field_nT: "nT",
  seabed_max_anomaly_nT: "nT",
  surface_max_anomaly_nT: "nT",
  sensor_max_deviation_deg: "°",
  sensor_max_angle_deg: "°",
  sensor_cable_field_nT: "nT",
  sensor_max_anomaly_nT: "nT",
};

/* ── The cross-section window ── */

export interface SectionWindow {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

const HEIGHT_STEPS = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8];

/**
 * The smallest value on the ladder 1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8 (× 10ⁿ)
 * that is at least `h`. The sea-surface window is sized from it, so it stays
 * put while the water depth changes a little along the route: the mesh is not
 * rebuilt at every step of Play, and a zoomed-in view of the section survives.
 */
export function steppedHeight(h: number): number {
  if (!(h > 0) || !Number.isFinite(h)) return h;
  const e = Math.floor(Math.log10(h));
  for (let k = e - 1; k <= e + 1; k++) {
    for (const s of HEIGHT_STEPS) {
      const v = Number((s * 10 ** k).toPrecision(12));
      if (v >= h) return v;
    }
  }
  return 10 ** (e + 1);
}

/** Width over height of the sea-surface window. */
export const SURFACE_WINDOW_ASPECT = 2;

/**
 * The window of the cross-section drawn at a point, in metres about the cable
 * centre. Sections are drawn at equal aspect, so the window's shape is the
 * picture's shape.
 *
 * At the seabed it is the seabed corridor's width, framed round the cable. At
 * the sea surface it is the water column above the cable — from a little below
 * the cable to a little above the surface, twice as wide as it is tall — rather
 * than the surface corridor, which is often ten times wider than the water is
 * deep: drawn to scale, that would leave a sliver with the cable lost in it.
 * The width disturbed at the surface is read from the profiles along the route.
 * A sensor level is framed the same way, up to the sensor.
 */
export function sectionWindow(
  level: Level,
  seabedHalfWidth: number,
  seabedY: number,
  levelHeight: number | null,
): SectionWindow {
  if (level !== "seabed" && levelHeight !== null) {
    const h = steppedHeight(levelHeight);
    const y0 = -0.2 * h;
    const y1 = 1.15 * h;
    const halfWidth = (SURFACE_WINDOW_ASPECT * (y1 - y0)) / 2;
    return { x0: -halfWidth, x1: halfWidth, y0, y1 };
  }
  const hw = seabedHalfWidth;
  return { x0: -hw, x1: hw, y0: -0.5 * hw, y1: Math.max(seabedY, 0) + 0.6 * hw };
}

/* ── Which levels and plots the explorer can show ── */

/** True when the sea-surface level can be explored: a water depth and a surface corridor. */
export function hasSurfaceLevel(info: RouteExplorerInfo, plots: Record<string, PlotData>): boolean {
  return !!info.has_depth && QUANTITIES.some((q) => q.level === "surface" && !!plots[q.plot]);
}

/** True when the run measured a sensor level and stored its corridors. */
export function hasSensorLevel(info: RouteExplorerInfo, plots: Record<string, PlotData>): boolean {
  return !!info.has_sensor && QUANTITIES.some((q) => q.level === "sensor" && !!plots[q.plot]);
}

/** Corridor maps the explorer can show for a level. */
export function levelQuantities(level: Level, plots: Record<string, PlotData>): QuantityDef[] {
  return QUANTITIES.filter((q) => q.level === level && !!plots[q.plot]);
}

/* ── Profile strips ── */

export interface Strip {
  /** A stored plot key when `stored`, otherwise a name of its own. */
  key: string;
  plot: PlotData;
  /** Shown as stored under `key`, so the plot tools can refer to it. */
  stored: boolean;
}

/** Display titles for stored plots whose own title is another plot's. */
const STRIP_TITLES: Record<string, string> = {
  route_surface_field: "Largest cable field at the sea surface",
  route_sensor_field: "Largest cable field at the sensor level",
};

/** Stored line plots the strips are made from. */
const STRIP_SOURCES = [
  "route_disturbance",
  "route_seabed_width",
  "route_surface_field",
  "route_sensor_field",
  "route_anomaly",
  "route_cover",
  "route_seabed",
  "route_slope",
  "route_directions",
  "route_earth_field",
];

/**
 * The profiles along the route for a level, in pairs: the level's own
 * disturbance and its spread, then the seabed and the cable's slope, then the
 * cable's heading against the Earth's field and the field's strength. The
 * stored "largest disturbance" plot carries both levels as two series of very
 * different size; each level shows only its own.
 */
export function stripsFor(level: Level, plots: Record<string, PlotData>): Strip[] {
  const stored = (key: string): Strip | null => {
    const plot = plots[key];
    if (!plot) return null;
    const title = STRIP_TITLES[key];
    return { key, plot: title ? { ...plot, title } : plot, stored: true };
  };
  const disturbance = plots.route_disturbance;
  const series = disturbance?.series ?? [];
  // The level's own series, found by its label ("Seabed: …", "Sea surface: …", "Sensor level: …").
  const single = (prefix: string, key: string, title: string): Strip | null => {
    const found = series.find((s) => s.label.toLowerCase().startsWith(prefix));
    return disturbance && found ? { key, plot: { ...disturbance, title, series: [found] }, stored: false } : null;
  };

  const own =
    level === "surface"
      ? [single("sea surface", "surface_peak", "Largest compass deviation at the sea surface"), stored("route_surface_field")]
      : level === "sensor"
        ? [single("sensor", "sensor_peak", "Largest compass deviation at the sensor level"), stored("route_sensor_field")]
        : [single("seabed", "seabed_peak", "Largest direction change at the seabed"), stored("route_seabed_width")];
  return [
    ...own,
    stored("route_anomaly"),
    stored("route_cover"),
    stored("route_seabed"),
    stored("route_slope"),
    stored("route_directions"),
    stored("route_earth_field"),
  ].filter((s): s is Strip => s !== null);
}

/* ── The plan ── */

export interface RouteExplorerPlan {
  info: RouteExplorerInfo;
  points: RoutePoint[];
  /** Stored plots the explorer shows: the gallery leaves these out. */
  keys: Set<string>;
}

/**
 * Null when the explorer cannot render for this run (no explorer block, fewer
 * than two route samples, or no seabed corridor map); otherwise what it needs
 * and the stored plots it shows.
 */
export function routeExplorerPlan(
  results: RunResults | null | undefined,
  plots: Record<string, PlotData> | null | undefined,
): RouteExplorerPlan | null {
  const info = routeExplorerInfo(results);
  const points = routePoints(results) ?? [];
  const all = plots ?? {};
  if (!info || points.length < 2 || levelQuantities("seabed", all).length === 0) return null;
  const surface = hasSurfaceLevel(info, all);
  const sensor = hasSensorLevel(info, all);
  const shown = (level: Level) => level === "seabed" || (level === "surface" ? surface : sensor);
  const keys = new Set<string>();
  for (const q of QUANTITIES) {
    if (all[q.plot] && shown(q.level)) keys.add(q.plot);
  }
  for (const key of STRIP_SOURCES) {
    if (!all[key]) continue;
    // Shown only among their own level's strips.
    if (key === "route_surface_field" && !surface) continue;
    if (key === "route_sensor_field" && !sensor) continue;
    keys.add(key);
  }
  return { info, points, keys };
}
