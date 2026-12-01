/**
 * Map figures: the extent round a subject, the plot built from a relief
 * patch, depth contours, online image sizes, the map furniture (degree
 * labels, scale bar), the figure defaults for geographic maps, and the new
 * shapes passing unit conversion untouched.
 */

import { describe, expect, it } from "vitest";
import * as d3 from "d3";
import type { PlotData } from "@/components/plot/types";
import { isMapShape } from "@/components/plot/types";
import { PLAIN_PALETTE } from "@/components/plot/theme";
import {
  DEFAULT_PADDING,
  MAX_ROUTE_POINTS,
  MIN_ASPECT,
  ONLINE_MAX_SIDE_PX,
  depthContourLevels,
  mapFigureExtent,
  mapFigurePlot,
  mapFigureView,
  mercatorAspect,
  onlineImageSize,
  thinPoints,
  type MapExtent,
  type ReliefPatch,
} from "../map-figure";
import {
  degreeLabel,
  degreeTicks,
  kmPerDegreeLon,
  niceScaleKm,
  placeMapFurniture,
  scaleBarFor,
  scaleLengthLabel,
} from "../figure/map-furniture";
import { defaultFigureSpec } from "../figure/spec";
import { layoutFigure } from "../figure/layout";
import type { Measure, NumScale } from "../figure/ticks";
import { DEFAULT_UNIT_PREFS, convertPlotUnits } from "../unit-prefs";

const measure: Measure = (text, size) => text.length * size * 0.55;

const groundAspect = (e: MapExtent) =>
  (e.lat1 - e.lat0) / ((e.lon1 - e.lon0) * Math.cos((((e.lat0 + e.lat1) / 2) * Math.PI) / 180));

function patch(min = -80, max = 120): ReliefPatch {
  const lons = [1, 2, 3];
  const lats = [50, 51];
  return { lons, lats, z: [[min, 0, max], [min / 2, 10, max]], min_m: min, max_m: max, source: "ETOPO 2022" };
}

/* ── Extent ── */

describe("mapFigureExtent", () => {
  it("puts a location in a box ±1° on the equator", () => {
    expect(mapFigureExtent({ kind: "location", lon: 10, lat: 0 })).toEqual({ lon0: 9, lon1: 11, lat0: -1, lat1: 1 });
  });

  it("uses a location's own box size, never under 0.5°", () => {
    const e = mapFigureExtent({ kind: "location", lon: 0, lat: 0, halfSpanDeg: 0.1 })!;
    expect(e.lat1 - e.lat0).toBeCloseTo(0.5, 9);
    expect(e.lon1 - e.lon0).toBeCloseTo(0.5, 9);
  });

  it("pads a route by the fraction of its size on every side", () => {
    const e = mapFigureExtent({ kind: "route", points: [[0, 0], [4, 3]] }, 0.1)!;
    expect(e.lon0).toBeCloseTo(-0.4, 9);
    expect(e.lon1).toBeCloseTo(4.4, 9);
    expect(e.lat0).toBeCloseTo(-0.3, 9);
    expect(e.lat1).toBeCloseTo(3.3, 9);
  });

  it("defaults to a margin between 10 and 15 %", () => {
    expect(DEFAULT_PADDING).toBeGreaterThanOrEqual(0.1);
    expect(DEFAULT_PADDING).toBeLessThanOrEqual(0.15);
  });

  it("widens a route along one parallel so the box is not a sliver", () => {
    const e = mapFigureExtent({ kind: "route", points: [[0, 54], [6, 54]] })!;
    expect(groundAspect(e)).toBeGreaterThanOrEqual(MIN_ASPECT - 1e-3);
    expect((e.lat0 + e.lat1) / 2).toBeCloseTo(54, 3);
  });

  it("widens a north–south route so the box is not a sliver", () => {
    const e = mapFigureExtent({ kind: "route", points: [[2, 50], [2, 58]] })!;
    expect(groundAspect(e)).toBeLessThanOrEqual(1 / MIN_ASPECT + 1e-3);
  });

  it("keeps an area within valid latitudes and longitudes", () => {
    const e = mapFigureExtent({ kind: "area", lon0: 170, lon1: 179.9, lat0: 80, lat1: 89.9 }, 0.3)!;
    expect(e.lat1).toBeLessThanOrEqual(90);
    expect(e.lat0).toBeGreaterThanOrEqual(-90);
    expect(e.lon1).toBeLessThanOrEqual(180);
    expect(e.lon0).toBeGreaterThanOrEqual(-180);
  });

  it("orders a reversed area and gives null for no valid points", () => {
    const e = mapFigureExtent({ kind: "area", lon0: 3, lon1: 1, lat0: 52, lat1: 50 }, 0)!;
    expect(e.lon0).toBeLessThan(e.lon1);
    expect(e.lat0).toBeLessThan(e.lat1);
    expect(mapFigureExtent({ kind: "route", points: [] })).toBeNull();
    expect(mapFigureExtent({ kind: "location", lon: NaN, lat: 0 })).toBeNull();
  });
});

/* ── Plot ── */

describe("mapFigurePlot", () => {
  it("is a longitude/latitude relief map citing its data, with a coastline at 0 m", () => {
    const p = mapFigurePlot(patch(), { kind: "area", lon0: 1, lon1: 3, lat0: 50, lat1: 51 }, { style: "relief", depthContours: false });
    expect(p.type).toBe("heatmap");
    expect(p.xlabel).toBe("Longitude (°)");
    expect(p.ylabel).toBe("Latitude (°)");
    expect(p.colorscale).toBe("relief");
    expect(p.zmid).toBe(0);
    expect(p.subtitle).toBe("Seabed and land from ETOPO 2022");
    expect(p.isolines).toEqual([{ z: patch().z, level: 0, label: "Coastline" }]);
    expect(p.shapes).toEqual([{ type: "rect", x0: 1, y0: 50, x1: 3, y1: 51 }]);
    expect(p.title).toBe("Study area");
  });

  it("draws no coastline when the map is all sea", () => {
    const p = mapFigurePlot(patch(-200, -5), { kind: "area", lon0: 1, lon1: 3, lat0: 50, lat1: 51 }, { style: "relief", depthContours: false });
    expect(p.isolines).toBeUndefined();
  });

  it("uses the two-tone palette for the plain style", () => {
    const p = mapFigurePlot(patch(), { kind: "location", lon: 2, lat: 50.5 }, { style: "plain", depthContours: false });
    expect(p.colorscale).toBe(PLAIN_PALETTE);
  });

  it("marks a route's ends Start and End, or with the names given", () => {
    const route = { kind: "route" as const, points: [[1, 50], [2, 50.5], [3, 51]] as [number, number][] };
    const p = mapFigurePlot(patch(), route, { style: "relief", depthContours: false });
    expect(p.shapes?.[0]).toMatchObject({ type: "polyline", role: "route" });
    expect(p.shapes?.slice(1)).toEqual([
      { type: "marker", symbol: "dot", x: 1, y: 50, label: "Start" },
      { type: "marker", symbol: "dot", x: 3, y: 51, label: "End" },
    ]);
    const named = mapFigurePlot(patch(), route, { style: "relief", depthContours: false, labels: { start: "Landfall", end: "" } });
    expect(named.shapes?.[1]).toMatchObject({ label: "Landfall" });
    expect(named.shapes?.[2]).not.toHaveProperty("label");
  });

  it("numbers the waypoints when asked, keeping the end names", () => {
    const pts: [number, number][] = [[1, 50], [2, 50.2], [2.5, 50.6], [3, 51]];
    const p = mapFigurePlot(patch(), { kind: "route", points: pts, waypoints: pts }, { style: "relief", depthContours: false, waypoints: true });
    const labels = (p.shapes ?? []).filter((s) => s.type === "marker").map((s) => ("label" in s ? s.label : undefined));
    expect(labels).toEqual(["Start", "2", "3", "End"]);
  });

  it("marks a cable location with its heading", () => {
    const p = mapFigurePlot(patch(), { kind: "location", lon: 2, lat: 50.5, heading: 375 }, { style: "relief", depthContours: false });
    expect(p.shapes).toEqual([{ type: "marker", symbol: "cable", x: 2, y: 50.5, label: "Cable", heading: 15 }]);
    const plain = mapFigurePlot(patch(), { kind: "location", lon: 2, lat: 50.5, heading: 15 }, { style: "relief", depthContours: false, heading: false });
    expect(plain.shapes?.[0]).not.toHaveProperty("heading");
  });

  it("thins a long route, keeping both ends", () => {
    const pts = Array.from({ length: 5000 }, (_, i): [number, number] => [i / 1000, 50]);
    const thin = thinPoints(pts);
    expect(thin.length).toBe(MAX_ROUTE_POINTS);
    expect(thin[0]).toEqual(pts[0]);
    expect(thin[thin.length - 1]).toEqual(pts[pts.length - 1]);
  });
});

describe("depth contours", () => {
  it("picks round depths shallower than the deepest point", () => {
    expect(depthContourLevels(-120)).toEqual([-100, -50, -20, -10]);
    expect(depthContourLevels(5)).toEqual([]);
    expect(depthContourLevels(null)).toEqual([]);
  });

  it("keeps at most seven levels, the deepest kept", () => {
    const levels = depthContourLevels(-7000);
    expect(levels.length).toBeLessThanOrEqual(7);
    expect(levels[0]).toBe(-6000);
  });

  it("opens the view with labelled contours at those depths", () => {
    expect(mapFigureView({ min_m: -60 }, { depthContours: true })).toEqual({
      contours: true,
      contourLevels: [-50, -20, -10],
      contourLabels: true,
    });
    expect(mapFigureView({ min_m: -60 }, { depthContours: false }).contours).toBe(false);
  });
});

/* ── Online images ── */

describe("online map images", () => {
  it("shapes the image like the extent on a web map", () => {
    const e = { lon0: -1, lon1: 1, lat0: -1, lat1: 1 };
    expect(mercatorAspect(e)).toBeCloseTo(1, 3);
    expect(mercatorAspect({ lon0: 0, lon1: 2, lat0: 59, lat1: 61 })).toBeGreaterThan(1.9);
  });

  it("is the printed width at the resolution asked for", () => {
    const s = onlineImageSize(140, 300, { lon0: -1, lon1: 1, lat0: -1, lat1: 1 });
    expect(s.width).toBe(Math.round((140 / 25.4) * 300));
    expect(s.capped).toBe(false);
    expect(s.dpi).toBe(300);
    expect(s.cssWidth).toBe(Math.round((140 / 25.4) * 96));
    expect(s.pixelRatio).toBeCloseTo(s.width / s.cssWidth, 9);
  });

  it("caps the long side at 4096 pixels and lowers the stated resolution with it", () => {
    const s = onlineImageSize(254, 600, { lon0: -1, lon1: 1, lat0: -1, lat1: 1 });
    expect(Math.max(s.width, s.height)).toBeLessThanOrEqual(ONLINE_MAX_SIDE_PX);
    expect(s.capped).toBe(true);
    expect(s.dpi).toBeLessThan(600);
    expect((s.width / s.dpi) * 25.4).toBeCloseTo(254, 0);
  });
});

/* ── Furniture ── */

describe("degree labels", () => {
  it("writes hemispheres and leaves 0° and 180° bare", () => {
    expect(degreeLabel(54, "lat")).toBe("54°N");
    expect(degreeLabel(-3.5, "lat", 1)).toBe("3.5°S");
    expect(degreeLabel(4, "lon")).toBe("4°E");
    expect(degreeLabel(-12, "lon")).toBe("12°W");
    expect(degreeLabel(0, "lon")).toBe("0°");
    expect(degreeLabel(-0.0001, "lat")).toBe("0°");
    expect(degreeLabel(180, "lon")).toBe("180°");
    expect(degreeLabel(-180, "lon")).toBe("180°");
  });

  it("wraps longitudes past the antimeridian", () => {
    expect(degreeLabel(190, "lon")).toBe("170°W");
  });

  it("labels the ticks of an axis without collisions", () => {
    const scale = d3.scaleLinear([-2, 3], [0, 300]) as NumScale;
    const t = degreeTicks(scale, 300, "x", "lon", 8, measure);
    expect(t.values.length).toBeGreaterThanOrEqual(2);
    expect(t.labels).toContain("0°");
    expect(t.labels.every((l) => /°[EW]?$/.test(l))).toBe(true);
  });
});

describe("scale bar", () => {
  it("chooses 1, 2 or 5 × 10ⁿ km", () => {
    expect(niceScaleKm(73)).toBe(50);
    expect(niceScaleKm(19)).toBe(10);
    expect(niceScaleKm(2.5)).toBe(2);
    expect(niceScaleKm(0.7)).toBe(0.5);
    expect(niceScaleKm(0)).toBe(0);
  });

  it("writes metres under a kilometre", () => {
    expect(scaleLengthLabel(50)).toBe("50 km");
    expect(scaleLengthLabel(0.5)).toBe("500 m");
  });

  it("is measured at the middle latitude, within a quarter of the width", () => {
    const bar = scaleBarFor(4, 60, 400)!;
    const kmAcross = 4 * kmPerDegreeLon(60);
    expect(bar.km).toBe(niceScaleKm(kmAcross / 4));
    expect(bar.length).toBeCloseTo((bar.km / kmAcross) * 400, 9);
    expect(bar.length).toBeLessThanOrEqual(100 + 1e-9);
  });

  it("sits in the lower left with the north arrow in the upper right", () => {
    const f = placeMapFurniture({ x: 10, y: 20, w: 300, h: 200 }, [0, 4], [50, 52], 8, { scaleBar: true, northArrow: true });
    expect(f.scaleBar!.x).toBeLessThan(10 + 150);
    expect(f.scaleBar!.y).toBeGreaterThan(20 + 100);
    expect(f.north!.x).toBeGreaterThan(10 + 150);
    expect(f.north!.y).toBeLessThan(20 + 100);
    expect(placeMapFurniture({ x: 0, y: 0, w: 1, h: 1 }, [0, 1], [0, 1], 8, { scaleBar: false, northArrow: false })).toEqual({
      scaleBar: null,
      north: null,
    });
  });
});

/* ── Figure defaults ── */

describe("figure defaults for maps", () => {
  const geo = mapFigurePlot(patch(), { kind: "area", lon0: 1, lon1: 3, lat0: 50, lat1: 51 }, { style: "relief", depthContours: false });
  const metres: PlotData = { type: "heatmap", title: "|B|", xlabel: "x (m)", ylabel: "y (m)", zlabel: "|B| (µT)", x: [0, 1], y: [0, 1], z: [[1, 2], [3, 4]] };

  it("turns the scale bar, north arrow and degree labels on for a geographic map", () => {
    const s = defaultFigureSpec(geo);
    expect(s.scaleBar).toBe(true);
    expect(s.northArrow).toBe(true);
    expect(s.degreeLabels).toBe(true);
    expect(s.gridLines).toBe(false);
    expect(s.mapShapes).toBe(true);
  });

  it("leaves them off for any other map", () => {
    const s = defaultFigureSpec(metres);
    expect(s.scaleBar).toBe(false);
    expect(s.northArrow).toBe(false);
    expect(s.degreeLabels).toBe(false);
  });

  it("drops the colour bar of a plain two-tone map", () => {
    const plain = mapFigurePlot(patch(), { kind: "location", lon: 2, lat: 50.5 }, { style: "plain", depthContours: false });
    expect(defaultFigureSpec(plain).colorbar).toBe(false);
    expect(defaultFigureSpec(geo).colorbar).toBe(true);
  });

  it("labels a geographic figure in degrees, without axis titles, with its furniture placed", () => {
    const l = layoutFigure(geo, defaultFigureSpec(geo), measure);
    expect(l.xLabel).toBeNull();
    expect(l.yLabel).toBeNull();
    expect(l.xTicks.labels.every((t) => /°[EW]?$/.test(t))).toBe(true);
    expect(l.yTicks.labels.every((t) => /°N$/.test(t))).toBe(true);
    expect(l.mapFurniture?.scaleBar).not.toBeNull();
    expect(l.mapFurniture?.north).not.toBeNull();
    const bare = layoutFigure(geo, { ...defaultFigureSpec(geo), degreeLabels: false }, measure);
    expect(bare.xLabel).not.toBeNull();
    expect(layoutFigure(metres, defaultFigureSpec(metres), measure).mapFurniture).toBeNull();
  });
});

/* ── Units ── */

describe("map shapes and unit conversion", () => {
  const mg = { ...DEFAULT_UNIT_PREFS, flux: "mG" as const };
  const shapes: PlotData["shapes"] = [
    { type: "polyline", role: "route", points: [[0, 1], [2, 3]], label: "Route" },
    { type: "rect", x0: 0, y0: 0, x1: 1, y1: 1, label: "Area" },
    { type: "marker", x: 1, y: 2, symbol: "cable", heading: 30, label: "Cable" },
  ];

  it("leaves routes, areas and markers alone on a converted map", () => {
    const map: PlotData = { type: "heatmap", title: "|B|", xlabel: "x (m)", ylabel: "y (m)", zlabel: "|B| (µT)", x: [0, 1], y: [0, 1], z: [[1, 2], [3, 4]], shapes };
    const out = convertPlotUnits(map, mg);
    expect(out.z).toEqual([[10, 20], [30, 40]]);
    expect(out.shapes).toEqual(shapes);
  });

  it("leaves them alone on a converted line plot", () => {
    const line: PlotData = { type: "line", title: "|B|", xlabel: "x (m)", ylabel: "|B| (µT)", x: [0, 1], y: [1, 2], shapes };
    expect(convertPlotUnits(line, mg).shapes).toEqual(shapes);
  });

  it("are told apart from the cable shapes", () => {
    expect(shapes!.every(isMapShape)).toBe(true);
    expect(isMapShape({ type: "circle", cx: 0, cy: 0, r: 1 })).toBe(false);
    expect(isMapShape({ type: "hline", y: 0 })).toBe(false);
  });
});
