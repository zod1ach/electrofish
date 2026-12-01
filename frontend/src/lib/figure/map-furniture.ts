/**
 * The furniture of a geographic map figure: degree labels on the axes
 * ("54°N", "4°E"), a scale bar of a round length, and where the scale bar
 * and north arrow sit in the frame.
 *
 * A longitude/latitude map is drawn with the ground's own aspect at its
 * middle latitude (`layout.scaleRatio`), so one kilometre is the same length
 * across the whole frame at that latitude and the scale bar is measured
 * there. Pure, so `lib/__tests__/map-figure.test.ts` can check it.
 */

import * as d3 from "d3";
import { collides, ticksForStep, type FigTicks, type Measure, type NumScale } from "./ticks";

export type DegreeAxis = "lon" | "lat";

/** Kilometres per degree of latitude (and of longitude at the equator). */
export const KM_PER_DEGREE = 111.32;

export function kmPerDegreeLon(latDeg: number): number {
  return KM_PER_DEGREE * Math.cos((latDeg * Math.PI) / 180);
}

/**
 * A coordinate as a map label: `54°N`, `3.5°S`, `4°E`, `12°W`, `0°`, `180°`.
 * Longitudes past ±180 (a box across the antimeridian) are wrapped first.
 */
export function degreeLabel(value: number, axis: DegreeAxis, decimals = 0): string {
  if (!Number.isFinite(value)) return "";
  const d = Math.max(0, Math.min(6, Math.round(decimals)));
  let v = value;
  if (axis === "lon") {
    v = ((((v + 180) % 360) + 360) % 360) - 180;
    if (Math.abs(Number(Math.abs(v).toFixed(d)) - 180) < 1e-9) return "180°";
  }
  const text = Math.abs(v).toFixed(d);
  if (Number(text) === 0) return "0°";
  const hemisphere = axis === "lat" ? (v > 0 ? "N" : "S") : v > 0 ? "E" : "W";
  return `${text}°${hemisphere}`;
}

/** Ticks on a degree axis, labelled as `degreeLabel`, spaced so the labels do not touch. */
export function degreeTicks(
  scale: NumScale,
  lengthPt: number,
  orient: "x" | "y",
  axis: DegreeAxis,
  sizePt: number,
  measure: Measure,
): FigTicks {
  const [d0, d1] = scale.domain() as [number, number];
  const lo = Math.min(d0, d1);
  const hi = Math.max(d0, d1);
  const label = (values: number[], step: number): FigTicks => {
    const decimals = Math.max(0, d3.precisionFixed(step));
    return { values, labels: values.map((v) => degreeLabel(v, axis, decimals)) };
  };
  if (!(hi > lo)) return label([lo], 1);
  const per = orient === "x" ? 6 * sizePt : 2.6 * sizePt;
  let best: FigTicks | null = null;
  for (let n = Math.max(2, Math.min(12, Math.round(lengthPt / per))); n >= 2; n--) {
    const step = d3.tickStep(lo, hi, n);
    const t = label(ticksForStep(scale, step).values, step);
    if (t.values.length < 2) continue;
    best = t;
    if (!collides(scale, t, orient, sizePt, measure)) return t;
  }
  return best ?? label(ticksForStep(scale, d3.tickStep(lo, hi, 2)).values, d3.tickStep(lo, hi, 2));
}

/** The longest 1, 2 or 5 × 10ⁿ km length not over `maxKm` (0 when there is none). */
export function niceScaleKm(maxKm: number): number {
  if (!(maxKm > 0) || !Number.isFinite(maxKm)) return 0;
  const p = 10 ** Math.floor(Math.log10(maxKm));
  for (const m of [5, 2, 1]) {
    const v = Number((m * p).toPrecision(12));
    if (v <= maxKm * (1 + 1e-9)) return v;
  }
  return Number(p.toPrecision(12));
}

/** A scale length as written on the bar: kilometres, or metres under 1 km. */
export function scaleLengthLabel(km: number): string {
  const tidy = (v: number) => String(Number(v.toPrecision(6)));
  return km >= 1 ? `${tidy(km)} km` : `${tidy(km * 1000)} m`;
}

export interface ScaleBarSpec {
  km: number;
  label: string;
  /** In the frame's own units (points in a figure, pixels in an image). */
  length: number;
  /** Alternating blocks the bar is split into. */
  segments: number;
}

/**
 * A scale bar for a map `lonSpanDeg` wide at `midLatDeg`, drawn in a frame
 * `frameWidth` across: the longest round length up to `fraction` of the width.
 */
export function scaleBarFor(lonSpanDeg: number, midLatDeg: number, frameWidth: number, fraction = 0.25): ScaleBarSpec | null {
  const kmAcross = Math.abs(lonSpanDeg) * kmPerDegreeLon(midLatDeg);
  if (!(kmAcross > 0) || !(frameWidth > 0)) return null;
  const km = niceScaleKm(kmAcross * fraction);
  if (!(km > 0)) return null;
  const mantissa = Math.round(km / 10 ** Math.floor(Math.log10(km)));
  return { km, label: scaleLengthLabel(km), length: (km / kmAcross) * frameWidth, segments: mantissa === 5 ? 5 : 4 };
}

/** Where a scale bar and a north arrow sit in a map frame, in its units. */
export interface MapFurniture {
  scaleBar: (ScaleBarSpec & { x: number; y: number; height: number; fontSize: number }) | null;
  north: { x: number; y: number; size: number; fontSize: number } | null;
}

/**
 * The scale bar in the lower left corner of the frame and the north arrow in
 * the upper right, each `inset` in from the edges; `fontSize` sets their text.
 */
export function placeMapFurniture(
  frame: { x: number; y: number; w: number; h: number },
  lon: [number, number],
  lat: [number, number],
  fontSize: number,
  show: { scaleBar: boolean; northArrow: boolean },
): MapFurniture {
  const inset = 0.9 * fontSize;
  let scaleBar: MapFurniture["scaleBar"] = null;
  if (show.scaleBar) {
    const bar = scaleBarFor(lon[1] - lon[0], (lat[0] + lat[1]) / 2, frame.w);
    if (bar) {
      const height = 0.45 * fontSize;
      scaleBar = { ...bar, x: frame.x + inset, y: frame.y + frame.h - inset - height, height, fontSize };
    }
  }
  const north = show.northArrow
    ? { x: frame.x + frame.w - inset - 0.8 * fontSize, y: frame.y + inset, size: 2.6 * fontSize, fontSize }
    : null;
  return { scaleBar, north };
}
