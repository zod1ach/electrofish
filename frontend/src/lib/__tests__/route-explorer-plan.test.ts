/**
 * What the route explorer shows, and what the gallery therefore leaves out.
 */

import { describe, expect, it } from "vitest";
import type { PlotData } from "@/components/D3Plot";
import {
  SURFACE_WINDOW_ASPECT,
  hasSensorLevel,
  hasSurfaceLevel,
  routeExplorerPlan,
  sectionWindow,
  steppedHeight,
  stripsFor,
} from "@/lib/route-explorer-plan";
import type { RouteExplorerInfo, RunResults } from "@/types/runs";

/** A line plot; with `series`, a multi-line plot of that many curves. */
const line = (title: string, series = 0): PlotData => ({
  type: series > 0 ? "multi_line" : "line",
  title,
  xlabel: "Distance along route (km)",
  ylabel: "angle (°)",
  x: [0, 1],
  y: [1, 2],
  ...(series > 0
    ? {
        series: Array.from({ length: series }, (_, i) => ({
          label: `s${i}`,
          color: "#ffffff",
          x: [0, 1],
          y: [i, i + 1],
        })),
      }
    : {}),
});

/** The combined disturbance plot, one series per level, labelled as the backend labels them. */
const disturbance = (labels: string[]): PlotData => ({
  ...line("Largest field disturbance across the corridor", labels.length),
  series: labels.map((label, i) => ({ label, color: "#ffffff", x: [0, 1], y: [i, i + 1] })),
});

const map = (title: string): PlotData => ({
  type: "heatmap",
  title,
  xlabel: "Distance along route (km)",
  ylabel: "Lateral offset (m)",
  x: [0, 1],
  y: [-1, 1],
  z: [
    [0, 1],
    [1, 0],
  ],
});

const explorer = (hasDepth: boolean): RouteExplorerInfo =>
  ({
    version: 1,
    layout: [[0, 0, 1, 0.06]],
    current_A: 1000,
    cable_config: "monopole",
    buried: true,
    burial_depth_m: 1,
    seabed_y_m: 1,
    seabed_half_width_m: 10,
    surface_half_width_m: hasDepth ? 100 : null,
    angle_threshold_deg: 1,
    has_depth: hasDepth,
    slope_source: "seabed",
    relief: null,
    route_bbox: [0, 50, 1, 51],
    corridors: [],
  }) as unknown as RouteExplorerInfo;

const results = (hasDepth: boolean, points = 3): RunResults =>
  ({
    explorer: explorer(hasDepth),
    points: Array.from({ length: points }, (_, i) => ({ distance_m: i * 100, lon: i * 0.001, lat: 50 })),
  }) as unknown as RunResults;

const routePlots = (withSurface: boolean): Record<string, PlotData> => ({
  corridor_seabed_angle: map("Field direction change at the seabed"),
  corridor_seabed_strength: map("Field strength change at the seabed"),
  ...(withSurface
    ? {
        corridor_surface_deviation: map("Compass deviation at the sea surface"),
        corridor_surface_angle: map("Field direction change at the sea surface"),
        corridor_surface_field: map("Cable field at the sea surface"),
        route_surface_field: line("Cable field at the sea surface"),
      }
    : {}),
  route_seabed: line("Seabed along the route"),
  route_directions: line("Cable and Earth-field directions", 4),
  route_earth_field: line("Earth's field strength along the route"),
  route_disturbance: disturbance(withSurface ? ["Seabed: direction change", "Sea surface: compass deviation"] : ["Seabed: direction change"]),
  route_seabed_width: line("Seabed width with a direction change over 1°"),
  route_slope: line("Cable slope along the route"),
});

describe("routeExplorerPlan", () => {
  it("covers every stored route plot when there is a sea surface", () => {
    const plots = routePlots(true);
    const plan = routeExplorerPlan(results(true), plots);
    expect(plan).not.toBeNull();
    expect([...(plan?.keys ?? [])].sort()).toEqual(Object.keys(plots).sort());
  });

  it("covers the seabed plots when there is no water depth", () => {
    const plots = routePlots(false);
    const plan = routeExplorerPlan(results(false), plots);
    expect([...(plan?.keys ?? [])].sort()).toEqual(Object.keys(plots).sort());
  });

  it("leaves surface plots to the gallery when the explorer cannot reach them", () => {
    const plots = routePlots(true);
    const plan = routeExplorerPlan(results(false), plots);
    expect(plan?.keys.has("corridor_surface_deviation")).toBe(false);
    expect(plan?.keys.has("route_surface_field")).toBe(false);
    expect(plan?.keys.has("corridor_seabed_angle")).toBe(true);
  });

  it("is null when the explorer would not draw", () => {
    expect(routeExplorerPlan(null, routePlots(true))).toBeNull();
    expect(routeExplorerPlan(results(true, 1), routePlots(true))).toBeNull();
    const { corridor_seabed_angle: _a, corridor_seabed_strength: _b, ...noSeabed } = routePlots(true);
    expect(routeExplorerPlan(results(true), noSeabed)).toBeNull();
  });

  it("knows when the sea-surface level exists", () => {
    expect(hasSurfaceLevel(explorer(true), routePlots(true))).toBe(true);
    expect(hasSurfaceLevel(explorer(true), routePlots(false))).toBe(false);
    expect(hasSurfaceLevel(explorer(false), routePlots(true))).toBe(false);
  });
});

describe("the sensor level and the scalar anomaly", () => {
  const sensorPlots = (): Record<string, PlotData> => ({
    ...routePlots(true),
    corridor_seabed_anomaly: map("Scalar anomaly ΔF at the seabed"),
    corridor_surface_anomaly: map("Scalar anomaly ΔF at the sea surface"),
    corridor_sensor_deviation: map("Compass deviation at the sensor level"),
    corridor_sensor_angle: map("Field direction change at the sensor level"),
    corridor_sensor_field: map("Cable field at the sensor level"),
    corridor_sensor_anomaly: map("Scalar anomaly ΔF at the sensor level"),
    route_sensor_field: line("Cable field at the sensor level"),
    route_anomaly: line("Largest scalar anomaly |ΔF| across the corridor", 3),
    route_cover: line("Cable installation along the route", 2),
    route_disturbance: disturbance([
      "Seabed: direction change",
      "Sea surface: compass deviation",
      "Sensor level: compass deviation",
    ]),
  });
  const withSensor = (): RunResults =>
    ({ ...results(true), explorer: { ...explorer(true), has_sensor: true } }) as unknown as RunResults;

  it("shows the sensor level only when the run measured one", () => {
    expect(hasSensorLevel({ ...explorer(true), has_sensor: true }, sensorPlots())).toBe(true);
    expect(hasSensorLevel(explorer(true), sensorPlots())).toBe(false);
    const keys = routeExplorerPlan(withSensor(), sensorPlots())?.keys;
    for (const key of ["corridor_sensor_deviation", "corridor_sensor_anomaly", "route_sensor_field", "route_anomaly", "route_cover", "corridor_seabed_anomaly"]) {
      expect(keys?.has(key), key).toBe(true);
    }
    const without = routeExplorerPlan(results(true), sensorPlots())?.keys;
    expect(without?.has("corridor_sensor_deviation")).toBe(false);
    expect(without?.has("route_sensor_field")).toBe(false);
  });

  it("gives the sensor level its own strips, found by their labels", () => {
    const strips = stripsFor("sensor", sensorPlots());
    expect(strips.slice(0, 4).map((s) => s.key)).toEqual([
      "sensor_peak",
      "route_sensor_field",
      "route_anomaly",
      "route_cover",
    ]);
    expect(strips[0].plot.series?.[0].label).toBe("Sensor level: compass deviation");
    expect(stripsFor("surface", sensorPlots())[0].plot.series?.[0].label).toBe("Sea surface: compass deviation");
  });

  it("frames a sensor level like the water column, up to the sensor", () => {
    const w = sectionWindow("sensor", 10, 1, 7);
    expect(w.y1).toBeCloseTo(1.15 * steppedHeight(7), 9);
    expect(w.x1 - w.x0).toBeCloseTo(SURFACE_WINDOW_ASPECT * (w.y1 - w.y0), 9);
  });
});

describe("stripsFor", () => {
  it("pairs each level's own disturbance with its spread, then the route profiles", () => {
    const seabed = stripsFor("seabed", routePlots(true));
    expect(seabed.map((s) => s.key)).toEqual([
      "seabed_peak",
      "route_seabed_width",
      "route_seabed",
      "route_slope",
      "route_directions",
      "route_earth_field",
    ]);
    const surface = stripsFor("surface", routePlots(true));
    expect(surface.slice(0, 2).map((s) => s.key)).toEqual(["surface_peak", "route_surface_field"]);
  });

  it("cuts the level's own series out of the combined disturbance plot, which no tool can refer to", () => {
    const [peak] = stripsFor("surface", routePlots(true));
    expect(peak.stored).toBe(false);
    expect(peak.plot.series).toHaveLength(1);
    expect(peak.plot.title).toBe("Largest compass deviation at the sea surface");
  });

  it("titles the sea-surface field profile apart from the map of the same name", () => {
    const field = stripsFor("surface", routePlots(true)).find((s) => s.key === "route_surface_field");
    expect(field?.stored).toBe(true);
    expect(field?.plot.title).toBe("Largest cable field at the sea surface");
  });

  it("skips profiles the run does not have", () => {
    const { route_slope: _s, route_seabed: _r, ...fixedDepth } = routePlots(false);
    expect(stripsFor("seabed", fixedDepth).map((s) => s.key)).toEqual([
      "seabed_peak",
      "route_seabed_width",
      "route_directions",
      "route_earth_field",
    ]);
  });
});

describe("the cross-section window", () => {
  it("sizes the sea-surface window from a stepped height", () => {
    expect(steppedHeight(87)).toBe(100);
    expect(steppedHeight(100)).toBe(100);
    expect(steppedHeight(101)).toBe(125);
    expect(steppedHeight(0.7)).toBe(0.8);
    expect(steppedHeight(2600)).toBe(3000);
    const w = sectionWindow("surface", 10, 1, 87);
    expect(w.y0).toBeCloseTo(-20, 9);
    expect(w.y1).toBeCloseTo(115, 9);
    // The water column, twice as wide as it is tall, whatever the corridor's width.
    expect(w.x1).toBeCloseTo(135, 9);
    expect(w.x0).toBeCloseTo(-135, 9);
    expect((w.x1 - w.x0) / (w.y1 - w.y0)).toBeCloseTo(SURFACE_WINDOW_ASPECT, 12);
    // Still the same window a little further on.
    expect(sectionWindow("surface", 10, 1, 93)).toEqual(w);
    // Shallow water over a wide corridor is no longer a sliver.
    const shallow = sectionWindow("surface", 300, 1, 41);
    expect((shallow.x1 - shallow.x0) / (shallow.y1 - shallow.y0)).toBeCloseTo(2, 12);
    expect(shallow.y1).toBeGreaterThan(41);
  });

  it("frames the seabed around the cable", () => {
    expect(sectionWindow("seabed", 10, 1, null)).toEqual({ x0: -10, x1: 10, y0: -5, y1: 7 });
    expect(sectionWindow("seabed", 10, -0.05, null)).toEqual({ x0: -10, x1: 10, y0: -5, y1: 6 });
  });
});
