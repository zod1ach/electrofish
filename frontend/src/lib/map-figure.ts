/**
 * Map figures for a report or a paper: a cable's location, a route or a
 * study area on the built-in seabed and land relief (NOAA ETOPO 2022).
 *
 * `mapFigureExtent` chooses the area a figure shows around its subject, and
 * `mapFigurePlot` turns a relief patch (`POST /api/bathymetry/patch`) into a
 * longitude/latitude heatmap with the subject drawn over it as shapes, ready
 * for `D3Plot` and the figure editor. Pure, so
 * `lib/__tests__/map-figure.test.ts` can check it.
 */

import * as d3 from "d3";
import { PLAIN_PALETTE } from "@/components/plot/theme";
import type { MarkerShape, PlotData, PlotShape, ViewState } from "@/components/plot/types";

/** What a map figure is of. Coordinates are in degrees, longitude first in pairs. */
export type MapSubject =
  | {
      kind: "location";
      lon: number;
      lat: number;
      /** The cable's heading, degrees clockwise from north. */
      heading?: number | null;
      /** Half the side of the box around the location, in degrees of latitude (1 by default). */
      halfSpanDeg?: number;
    }
  | {
      kind: "route";
      /** The route as drawn: every point along it. */
      points: [number, number][];
      /** The points the route was drawn through, which may be numbered. */
      waypoints?: [number, number][];
    }
  | { kind: "area"; lon0: number; lon1: number; lat0: number; lat1: number };

export interface MapExtent {
  lon0: number;
  lon1: number;
  lat0: number;
  lat1: number;
}

/** An elevation grid from `POST /api/bathymetry/patch`: rows south to north, metres, null gaps. */
export interface ReliefPatch {
  lons: number[];
  lats: number[];
  z: (number | null)[][];
  min_m: number | null;
  max_m: number | null;
  source?: string;
  resolution_arcsec?: number;
}

export type MapFigureStyle = "relief" | "plain";

export interface MapFigureOptions {
  /** `relief`: depth and height in colour; `plain`: one flat colour for the sea and one for the land. */
  style: MapFigureStyle;
  /** Labelled contours at round depths. */
  depthContours: boolean;
  /** The coastline (0 m) drawn as a line. On by default. */
  coastline?: boolean;
  title?: string;
  /* What to draw; each is on by default where the subject has it. */
  route?: boolean;
  /** Markers at the route's two ends. */
  endpoints?: boolean;
  /** Numbered markers at the route's waypoints. Off by default. */
  waypoints?: boolean;
  /** The area's outline. */
  outline?: boolean;
  /** The cable's location marker. */
  location?: boolean;
  /** The cable's heading drawn through its marker. */
  heading?: boolean;
  /** Label texts; an empty text draws no label. */
  labels?: { start?: string; end?: string; area?: string; location?: string };
}

/** The margin round a route or an area, as a fraction of its size. */
export const DEFAULT_PADDING = 0.12;
/** The narrowest a map figure is, in degrees either way. */
export const MIN_SPAN_DEG = 0.5;
/** The box round a single location, in degrees either side. */
export const LOCATION_HALF_SPAN_DEG = 1;
/** The flattest a map figure is, as ground height over ground width (and its inverse the tallest). */
export const MIN_ASPECT = 0.4;
/** Route points kept for drawing; a longer route is thinned evenly. */
export const MAX_ROUTE_POINTS = 1500;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round4 = (v: number) => Number(v.toFixed(4));
const cosLat = (lat: number) => Math.max(0.05, Math.cos((lat * Math.PI) / 180));

function finitePairs(points: [number, number][] | undefined): [number, number][] {
  return (points ?? []).filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
}

/** The box a subject itself occupies, before any margin; null when it has no valid points. */
export function subjectBounds(subject: MapSubject): MapExtent | null {
  if (subject.kind === "location") {
    if (!Number.isFinite(subject.lon) || !Number.isFinite(subject.lat)) return null;
    return { lon0: subject.lon, lon1: subject.lon, lat0: subject.lat, lat1: subject.lat };
  }
  if (subject.kind === "area") {
    const { lon0, lon1, lat0, lat1 } = subject;
    if (![lon0, lon1, lat0, lat1].every(Number.isFinite)) return null;
    return { lon0: Math.min(lon0, lon1), lon1: Math.max(lon0, lon1), lat0: Math.min(lat0, lat1), lat1: Math.max(lat0, lat1) };
  }
  const pts = finitePairs(subject.points.length ? subject.points : subject.waypoints);
  if (!pts.length) return null;
  const lons = pts.map((p) => p[0]);
  const lats = pts.map((p) => p[1]);
  return { lon0: Math.min(...lons), lon1: Math.max(...lons), lat0: Math.min(...lats), lat1: Math.max(...lats) };
}

/**
 * The area a map figure of `subject` shows: a location in a box ±1° (or its
 * own `halfSpanDeg`) round it; a route or an area with a margin of
 * `paddingFraction` of its size on every side. Never narrower than 0.5°, never
 * flatter or taller on the ground than 2.5 : 1, and inside valid latitudes and
 * longitudes. Null when the subject has no valid points.
 */
export function mapFigureExtent(subject: MapSubject, paddingFraction = DEFAULT_PADDING): MapExtent | null {
  const b = subjectBounds(subject);
  if (!b) return null;
  let lonC = (b.lon0 + b.lon1) / 2;
  let latC = (b.lat0 + b.lat1) / 2;
  let lonSpan: number;
  let latSpan: number;
  if (subject.kind === "location") {
    const half = subject.halfSpanDeg !== undefined && subject.halfSpanDeg > 0 ? subject.halfSpanDeg : LOCATION_HALF_SPAN_DEG;
    lonSpan = 2 * half;
    latSpan = 2 * half;
  } else {
    const pad = clamp(Number.isFinite(paddingFraction) ? paddingFraction : DEFAULT_PADDING, 0, 1);
    lonSpan = Math.max(b.lon1 - b.lon0, MIN_SPAN_DEG) * (1 + 2 * pad);
    latSpan = Math.max(b.lat1 - b.lat0, MIN_SPAN_DEG) * (1 + 2 * pad);
  }
  lonSpan = Math.max(lonSpan, MIN_SPAN_DEG);
  latSpan = Math.max(latSpan, MIN_SPAN_DEG);

  // Not a sliver: the ground's height over its width within MIN_ASPECT..1/MIN_ASPECT.
  const ground = latSpan / (lonSpan * cosLat(latC));
  if (ground < MIN_ASPECT) latSpan = MIN_ASPECT * lonSpan * cosLat(latC);
  else if (ground > 1 / MIN_ASPECT) lonSpan = (MIN_ASPECT * latSpan) / cosLat(latC);

  latSpan = Math.min(latSpan, 180);
  lonSpan = Math.min(lonSpan, 360);
  latC = clamp(latC, -90 + latSpan / 2, 90 - latSpan / 2);
  lonC = clamp(lonC, -180 + lonSpan / 2, 180 - lonSpan / 2);
  return {
    lon0: round4(lonC - lonSpan / 2),
    lon1: round4(lonC + lonSpan / 2),
    lat0: round4(latC - latSpan / 2),
    lat1: round4(latC + latSpan / 2),
  };
}

/** Round depths (metres, negative) for contours on a map whose deepest point is `minM`. */
export function depthContourLevels(minM: number | null | undefined, maxLevels = 7): number[] {
  if (minM === null || minM === undefined || !Number.isFinite(minM) || minM >= 0) return [];
  const ladder = [10, 20, 50, 100, 200, 500, 1000, 2000, 3000, 4000, 5000, 6000, 8000, 10000];
  let levels = ladder.filter((d) => -d > minM).map((d) => -d);
  if (!levels.length) levels = d3.ticks(minM, 0, 4).filter((v) => v < 0 && v > minM);
  // Too many: keep every other one from the deepest, so the shallow levels go first.
  while (levels.length > maxLevels) levels = levels.filter((_, i) => (levels.length - 1 - i) % 2 === 0);
  return levels.sort((a, b) => a - b);
}

/** At most `max` points, evenly spaced along the list, ends kept. */
export function thinPoints(points: [number, number][], max = MAX_ROUTE_POINTS): [number, number][] {
  if (points.length <= max || max < 2) return points;
  const out: [number, number][] = [];
  for (let i = 0; i < max; i++) out.push(points[Math.round((i * (points.length - 1)) / (max - 1))]);
  return out;
}

/** The figure's title for a subject when none is given. */
export function defaultMapTitle(subject: MapSubject): string {
  if (subject.kind === "location") return "Cable location";
  if (subject.kind === "route") return "Cable route";
  return "Study area";
}

const labelOf = (given: string | undefined, fallback: string) => (given === undefined ? fallback : given.trim());

/** The shapes that draw `subject` as `options` ask. */
export function mapFigureShapes(subject: MapSubject, options: MapFigureOptions): PlotShape[] {
  const shapes: PlotShape[] = [];
  const labels = options.labels ?? {};
  const label = (text: string) => (text ? { label: text } : {});
  if (subject.kind === "route") {
    const pts = finitePairs(subject.points.length ? subject.points : subject.waypoints);
    if (pts.length < 2) return shapes;
    if (options.route !== false) shapes.push({ type: "polyline", role: "route", points: thinPoints(pts) });
    const endpoints = options.endpoints !== false;
    const startText = labelOf(labels.start, "Start");
    const endText = labelOf(labels.end, "End");
    const waypoints = finitePairs(subject.waypoints);
    if (options.waypoints && waypoints.length >= 2) {
      waypoints.forEach(([x, y], i) => {
        const first = i === 0;
        const last = i === waypoints.length - 1;
        const text = endpoints && first ? startText : endpoints && last ? endText : String(i + 1);
        shapes.push({ type: "marker", symbol: "dot", x, y, ...label(text) });
      });
    } else if (endpoints) {
      const [s, e] = [pts[0], pts[pts.length - 1]];
      shapes.push({ type: "marker", symbol: "dot", x: s[0], y: s[1], ...label(startText) });
      shapes.push({ type: "marker", symbol: "dot", x: e[0], y: e[1], ...label(endText) });
    }
  } else if (subject.kind === "area") {
    const b = subjectBounds(subject);
    if (b && options.outline !== false) {
      shapes.push({ type: "rect", x0: b.lon0, y0: b.lat0, x1: b.lon1, y1: b.lat1, ...label(labelOf(labels.area, "")) });
    }
  } else if (options.location !== false && Number.isFinite(subject.lon) && Number.isFinite(subject.lat)) {
    const marker: MarkerShape = { type: "marker", symbol: "cable", x: subject.lon, y: subject.lat, ...label(labelOf(labels.location, "Cable")) };
    if (options.heading !== false && typeof subject.heading === "number" && Number.isFinite(subject.heading)) {
      marker.heading = ((subject.heading % 360) + 360) % 360;
    }
    shapes.push(marker);
  }
  return shapes;
}

/**
 * The map figure as a plot: the relief (or plain sea and land) as a
 * longitude/latitude heatmap, the coastline as a line at 0 m, and the
 * subject drawn over it. The subtitle cites the data.
 */
export function mapFigurePlot(patch: ReliefPatch, subject: MapSubject, options: MapFigureOptions): PlotData {
  const min = patch.min_m ?? undefined;
  const max = patch.max_m ?? undefined;
  const hasCoast = min !== undefined && max !== undefined && min < 0 && max > 0;
  const source = (patch.source ?? "").trim() || "ETOPO 2022";
  return {
    type: "heatmap",
    // Labels typed by the user stay as typed.
    verbatim: true,
    title: options.title?.trim() || defaultMapTitle(subject),
    subtitle: `Seabed and land from ${source}`,
    xlabel: "Longitude (°)",
    ylabel: "Latitude (°)",
    zlabel: "Elevation (m)",
    x: patch.lons,
    y: patch.lats,
    z: patch.z,
    colorscale: options.style === "plain" ? PLAIN_PALETTE : "relief",
    zmid: 0,
    zmin: min,
    zmax: max,
    ...(hasCoast && options.coastline !== false ? { isolines: [{ z: patch.z, level: 0, label: "Coastline" }] } : {}),
    shapes: mapFigureShapes(subject, options),
  };
}

/** The view a map figure opens with: labelled depth contours when asked for. */
export function mapFigureView(patch: Pick<ReliefPatch, "min_m">, options: Pick<MapFigureOptions, "depthContours">): Partial<ViewState> {
  const levels = options.depthContours ? depthContourLevels(patch.min_m) : [];
  return levels.length
    ? { contours: true, contourLevels: levels, contourLabels: true }
    : { contours: false, contourLevels: null, contourLabels: false };
}

/* ── Online basemap images ── */

/** The longest side an online map image may have, in pixels. */
export const ONLINE_MAX_SIDE_PX = 4096;
/** CSS pixels per inch: a basemap drawn at this many per printed inch keeps its text at its intended size. */
const CSS_PX_PER_IN = 96;

/** Height over width of `extent` on a web (Mercator) map. */
export function mercatorAspect(extent: MapExtent): number {
  const y = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (clamp(lat, -85, 85) * Math.PI) / 360));
  const dLon = ((extent.lon1 - extent.lon0) * Math.PI) / 180;
  if (!(dLon > 0)) return 1;
  return Math.abs(y(extent.lat1) - y(extent.lat0)) / dLon;
}

export interface OnlineImageSize {
  /** The image, in pixels. */
  width: number;
  height: number;
  /** The map's container, in CSS pixels; the image is this times `pixelRatio`. */
  cssWidth: number;
  cssHeight: number;
  pixelRatio: number;
  /** The resolution the image is written at: the one asked for, or lower when the size was capped. */
  dpi: number;
  /** True when the longest side was capped at ONLINE_MAX_SIDE_PX. */
  capped: boolean;
}

/**
 * The size of an online map image `widthMm` wide at `dpi`, shaped to the
 * extent on a web map (within 1 : 3 and 2.5 : 1). The container is sized as
 * the printed width at 96 CSS pixels per inch, so the basemap's text prints
 * at its intended size whatever the resolution. Past 4096 pixels on the long
 * side the image is made smaller and its stated resolution lowered with it,
 * so it still prints `widthMm` wide.
 */
export function onlineImageSize(widthMm: number, dpi: number, extent: MapExtent): OnlineImageSize {
  const aspect = clamp(mercatorAspect(extent), 1 / 3, 2.5);
  const inches = Math.max(0.5, widthMm) / 25.4;
  let width = Math.round(inches * dpi);
  let height = Math.round(width * aspect);
  let effective = dpi;
  const long = Math.max(width, height);
  const capped = long > ONLINE_MAX_SIDE_PX;
  if (capped) {
    const k = ONLINE_MAX_SIDE_PX / long;
    width = Math.max(1, Math.floor(width * k));
    height = Math.max(1, Math.floor(height * k));
    effective = width / inches;
  }
  const cssWidth = Math.max(1, Math.round(inches * CSS_PX_PER_IN));
  const cssHeight = Math.max(1, Math.round(cssWidth * aspect));
  return { width, height, cssWidth, cssHeight, pixelRatio: width / cssWidth, dpi: effective, capped };
}
