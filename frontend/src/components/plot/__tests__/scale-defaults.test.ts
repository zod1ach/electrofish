/**
 * The scales a plot opens with, and the gallery's shared card height.
 *
 * Field magnitudes fall off by orders of magnitude away from a cable, so maps
 * and profiles of them open on log scales; everything signed or bounded stays
 * linear. A log colour bar is capped at a few decades and gets 1-2-5 contours.
 */

import { describe, expect, it } from "vitest";

import {
  LOG_COLOUR_SPAN,
  colorSettings,
  logContourLevels,
  prefersLogColor,
} from "@/components/plot/color";
import { prefersLogY } from "@/components/plot/scales";
import { GALLERY_GAP, galleryCardHeight } from "@/components/plot/use-element-width";
import { makeInitialView, viewReducer } from "@/components/plot/view-reducer";
import type { DataExtents, PlotData } from "@/components/plot/types";

const map = (z: (number | null)[][], zlabel: string): PlotData => ({
  type: "heatmap",
  title: "map",
  xlabel: "x (m)",
  ylabel: "y (m)",
  zlabel,
  x: z[0].map((_, i) => i),
  y: z.map((_, i) => i),
  z,
  zmin: Math.min(...z.flat().filter((v): v is number => v !== null)),
  zmax: Math.max(...z.flat().filter((v): v is number => v !== null)),
});

const line = (y: (number | null)[], ylabel: string): PlotData => ({
  type: "line",
  title: "line",
  xlabel: "r (m)",
  ylabel,
  x: y.map((_, i) => i),
  y,
});

describe("prefersLogColor", () => {
  it("opens a field magnitude spanning two decades in log colour", () => {
    expect(prefersLogColor(map([[0.5, 5], [50, null]], "|B| (µT)"))).toBe(true);
    expect(prefersLogColor(map([[1, 10], [100, 3000]], "|ΔB| (nT)"))).toBe(true);
  });

  it("keeps narrow magnitudes, signed maps and other quantities linear", () => {
    expect(prefersLogColor(map([[1, 5], [20, 40]], "|E| (V/m)"))).toBe(false);
    expect(prefersLogColor(map([[-1, 0], [0.5, 1]], "log₁₀(|B_total| / |B_earth|)"))).toBe(false);
    expect(prefersLogColor(map([[0.01, 1], [90, 170]], "angle (°)"))).toBe(false);
    expect(prefersLogColor({ ...line([1, 1000], "|B| (µT)") })).toBe(false);
  });
});

describe("log colour bar", () => {
  it("never reaches more than LOG_COLOUR_SPAN decades below the top on its own", () => {
    const data = map([[1e-6, 1], [10, 100]], "|B| (µT)");
    const settings = colorSettings(data, { ...makeInitialView({ x: [0, 1], y: [0, 1], r: [0, 1] }), logColor: true });
    expect(settings.log).toBe(true);
    expect(settings.logMin).toBeCloseTo(100 / 10 ** LOG_COLOUR_SPAN, 12);
  });

  it("puts contours at 1, 2 and 5 of each decade, thinned to decades when crowded", () => {
    expect(logContourLevels(0.3, 60)).toEqual([0.5, 1, 2, 5, 10, 20, 50]);
    expect(logContourLevels(1e-3, 1e4)).toEqual([0.01, 0.1, 1, 10, 100, 1000]);
    expect(logContourLevels(0, 10)).toEqual([]);
    expect(logContourLevels(5, 5)).toEqual([]);
  });
});

describe("prefersLogY", () => {
  it("opens a positive magnitude profile spanning two decades on a log axis", () => {
    expect(prefersLogY(line([2000, 300, 40, 9, 2], "|B| (µT)"))).toBe(true);
  });

  it("keeps other profiles linear", () => {
    expect(prefersLogY(line([49600, 51000], "|B_earth| (nT)"))).toBe(false);
    expect(prefersLogY(line([2000, 0, 4], "|B| (µT)"))).toBe(false);
    expect(prefersLogY(line([100, 1], "Elevation (m)"))).toBe(false);
  });
});

describe("new data and the scales the user chose", () => {
  const extents: DataExtents = { x: [0, 1], y: [0, 1], r: [0, 1] };

  it("takes the new data's defaults when INIT carries them", () => {
    const view = makeInitialView(extents, { logColor: false, logY: false });
    const next = viewReducer(view, { type: "INIT", extents, logColor: true, logY: true });
    expect(next.logColor).toBe(true);
    expect(next.logY).toBe(true);
  });

  it("keeps the current setting when INIT carries none", () => {
    const view = makeInitialView(extents, { logColor: true, logY: true });
    const next = viewReducer(view, { type: "INIT", extents });
    expect(next.logColor).toBe(true);
    expect(next.logY).toBe(true);
  });
});

describe("galleryCardHeight", () => {
  it("gives every card in a gallery one height, from the column width", () => {
    const two = galleryCardHeight(1118, 2);
    const column = (1118 - GALLERY_GAP) / 2;
    expect(two).toBe(Math.round(128 + column * 0.72));
    expect(galleryCardHeight(900, 1)).toBe(Math.round(128 + 900 * 0.56));
  });

  it("stays between a readable minimum and a cap", () => {
    expect(galleryCardHeight(300, 1)).toBe(128 + 300);
    expect(galleryCardHeight(4000, 2)).toBe(128 + 520);
    expect(galleryCardHeight(0, 2)).toBe(0);
  });
});

describe("a Min the user sets", () => {
  it("wins over the automatic floor", () => {
    const data = map([[1e-6, 1], [10, 100]], "|B| (µT)");
    const view = { ...makeInitialView({ x: [0, 1], y: [0, 1], r: [0, 1] }), logColor: true, colorRange: [1e-5, 100] as [number, number] };
    expect(colorSettings(data, view).logMin).toBe(1e-5);
  });
});
