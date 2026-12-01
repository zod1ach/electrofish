/**
 * Custom contour levels: the parser and formatter, the view reducer's
 * contour actions, the level choice (custom drawn verbatim, automatic
 * unchanged), label placement, and how the figure editor is seeded.
 */

import { describe, expect, it } from "vitest";
import {
  MAX_CONTOUR_LEVELS,
  cleanContourLevels,
  formatContourLevels,
  levelsInside,
  parseContourLevels,
} from "@/components/plot/contour-levels";
import { chainSegments, placeContourLabels } from "@/components/plot/contour-labels";
import { colorSettings } from "@/components/plot/color";
import { contourLevelsFor } from "@/components/plot/render-heatmap";
import { makeInitialView, viewReducer } from "@/components/plot/view-reducer";
import type { DataExtents, PlotData } from "@/components/plot/types";
import { defaultFigureSpec } from "@/lib/figure/spec";
import { figureView } from "@/lib/figure/layout";

/* ── Parser ───────────────────────────────────────────────────────────── */

describe("parseContourLevels", () => {
  it("reads commas, semicolons, spaces and new lines, sorted and without repeats", () => {
    expect(parseContourLevels("10, 1;100\n5  1")).toEqual({ levels: [1, 5, 10, 100], problem: null });
  });

  it("reads the Unicode minus, a leading plus and scientific notation", () => {
    expect(parseContourLevels("−2, +3, 1e-3, 2.5E2, .5").levels).toEqual([-2, 0.001, 0.5, 3, 250]);
  });

  it("expands start:step:stop, tidying the sums", () => {
    expect(parseContourLevels("0:5:20").levels).toEqual([0, 5, 10, 15, 20]);
    expect(parseContourLevels("0:0.1:0.3").levels).toEqual([0, 0.1, 0.2, 0.3]);
    expect(parseContourLevels("−1:1:1, 7").levels).toEqual([-1, 0, 1, 7]);
    // A stop between steps is not reached.
    expect(parseContourLevels("0:3:10").levels).toEqual([0, 3, 6, 9]);
  });

  it("says when nothing was entered", () => {
    expect(parseContourLevels("  ,; ")).toEqual({ levels: [], problem: "Enter at least one level." });
  });

  it("names a token that is not a number", () => {
    expect(parseContourLevels("1, abc, 3").problem).toBe('Not a number: "abc".');
    expect(parseContourLevels("0x10").problem).toBe('Not a number: "0x10".');
    expect(parseContourLevels("Infinity").problem).toBe('Not a number: "Infinity".');
  });

  it("refuses a malformed range, a zero or negative step and a downward range", () => {
    expect(parseContourLevels("0:5").problem).toMatch(/^Not a range: "0:5"/);
    expect(parseContourLevels("0:a:5").problem).toMatch(/^Not a range/);
    expect(parseContourLevels("0:0:50").problem).toBe('The step in "0:0:50" must be more than zero.');
    expect(parseContourLevels("0:-5:50").problem).toBe('The step in "0:-5:50" must be more than zero.');
    expect(parseContourLevels("50:5:0").problem).toMatch(/runs downwards/);
  });

  it("refuses more than 40 levels, from a range or in all", () => {
    expect(parseContourLevels("0:1:40").problem).toMatch(/^Too many levels: 41/);
    expect(parseContourLevels("0:1e-9:1").problem).toMatch(/^Too many levels/);
    expect(parseContourLevels("0:1:39").levels).toHaveLength(MAX_CONTOUR_LEVELS);
    expect(parseContourLevels("0:1:39, 100").problem).toBe("Too many levels: 41. Up to 40 can be drawn.");
    // Repeats do not count twice.
    expect(parseContourLevels("0:1:39, 5").problem).toBeNull();
  });

  it("formats levels so they read back the same", () => {
    const levels = [-2.5, 0, 0.001, 1e-7, 123456, 3.333333333];
    const text = formatContourLevels(levels);
    expect(text).toBe("-2.5, 0, 0.001, 1e-7, 123456, 3.33333");
    expect(parseContourLevels(text).levels).toEqual([-2.5, 0, 1e-7, 0.001, 3.33333, 123456]);
    expect(formatContourLevels([])).toBe("");
  });

  it("cleans and counts levels", () => {
    expect(cleanContourLevels([3, NaN, 1, 3, Infinity, -1])).toEqual([-1, 1, 3]);
    expect(cleanContourLevels(Array.from({ length: 60 }, (_, i) => i))).toHaveLength(MAX_CONTOUR_LEVELS);
    expect(levelsInside([1, 5, 10, 50, 100], 2, 60)).toBe(3);
    expect(levelsInside([1, 5], 10, 2)).toBe(1);
  });
});

/* ── Reducer ──────────────────────────────────────────────────────────── */

const EXTENTS: DataExtents = { x: [-1, 1], y: [-1, 1], r: [0, 1] };

describe("view reducer contour actions", () => {
  it("starts automatic and unlabelled", () => {
    const view = makeInitialView(EXTENTS);
    expect(view.contourLevels).toBeNull();
    expect(view.contourLabels).toBe(false);
  });

  it("sets custom levels cleaned, switching contours on, and clears them", () => {
    const off = viewReducer(makeInitialView(EXTENTS), { type: "TOGGLE_CONTOURS" });
    expect(off.contours).toBe(false);
    const set = viewReducer(off, { type: "SET_CONTOUR_LEVELS", levels: [10, 1, 10, NaN] });
    expect(set.contourLevels).toEqual([1, 10]);
    expect(set.contours).toBe(true);
    const cleared = viewReducer(set, { type: "SET_CONTOUR_LEVELS", levels: null });
    expect(cleared.contourLevels).toBeNull();
    expect(cleared.contours).toBe(true);
    expect(viewReducer(cleared, { type: "SET_CONTOUR_LEVELS", levels: null })).toBe(cleared);
  });

  it("switches labels, and labelling switches contours on", () => {
    const off = viewReducer(makeInitialView(EXTENTS), { type: "TOGGLE_CONTOURS" });
    const on = viewReducer(off, { type: "SET_CONTOUR_LABELS", on: true });
    expect(on.contourLabels).toBe(true);
    expect(on.contours).toBe(true);
    const unlabelled = viewReducer(on, { type: "SET_CONTOUR_LABELS", on: false });
    expect(unlabelled.contourLabels).toBe(false);
    expect(viewReducer(unlabelled, { type: "SET_CONTOUR_LABELS", on: false })).toBe(unlabelled);
  });

  it("keeps the choice through new data (INIT) and a view reset (RESET), like the palette", () => {
    let view = makeInitialView(EXTENTS);
    view = viewReducer(view, { type: "SET_CONTOUR_LEVELS", levels: [2, 4] });
    view = viewReducer(view, { type: "SET_CONTOUR_LABELS", on: true });
    view = viewReducer(view, { type: "SET_COLOR", colorscale: "plasma" });
    view = viewReducer(view, { type: "ZOOM", factor: 2, cx: 0, cy: 0, axes: "xy" });
    const reset = viewReducer(view, { type: "RESET" });
    expect(reset.contourLevels).toEqual([2, 4]);
    expect(reset.contourLabels).toBe(true);
    expect(reset.colorscale).toBe("plasma");
    const init = viewReducer(view, { type: "INIT", extents: { x: [0, 5], y: [0, 5], r: [0, 1] } });
    expect(init.contourLevels).toEqual([2, 4]);
    expect(init.contourLabels).toBe(true);
    expect(init.xDomain).toEqual([0, 5]);
  });
});

/* ── Which levels are drawn ───────────────────────────────────────────── */

function map(extra: Partial<PlotData> = {}): PlotData {
  return {
    type: "heatmap",
    title: "Map",
    xlabel: "x (m)",
    ylabel: "y (m)",
    zlabel: "Value (µT)",
    x: [0, 1, 2],
    y: [0, 1, 2],
    z: [
      [0, 5, 10],
      [5, 10, 15],
      [10, 15, 20],
    ],
    zmin: 0,
    zmax: 20,
    contour_levels: Array.from({ length: 21 }, (_, i) => i),
    colorscale: "viridis",
    ...extra,
  };
}

describe("contourLevelsFor", () => {
  it("is unchanged in automatic mode: twelve even levels over the backend's span", () => {
    const data = map();
    const view = makeInitialView(EXTENTS);
    const auto = contourLevelsFor(data, colorSettings(data, view));
    expect(auto).toHaveLength(12);
    expect(auto![0]).toBe(0);
    expect(auto![11]).toBeCloseTo(20, 12);
    expect(contourLevelsFor(data, colorSettings(data, view), null)).toEqual(auto);
  });

  it("is unchanged in automatic mode on a log bar and a two-sided palette", () => {
    const data = map({ zmin: 0.01, zmax: 100 });
    const log = { ...makeInitialView(EXTENTS), logColor: true };
    expect(contourLevelsFor(data, colorSettings(data, log))).toEqual([0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50]);
    const signed = map({ zmin: -10, zmax: 10, colorscale: "RdBu_r" });
    const levels = contourLevelsFor(signed, colorSettings(signed, makeInitialView(EXTENTS)));
    expect(levels).toContain(0);
  });

  it("uses custom levels verbatim, sorted, on every kind of colour scale", () => {
    for (const data of [map(), map({ colorscale: "RdBu_r", zmin: -10, zmax: 10 })]) {
      for (const logColor of [false, true]) {
        const view = { ...makeInitialView(EXTENTS), logColor };
        expect(contourLevelsFor(data, colorSettings(data, view), [7, 3, 1000, -4])).toEqual([-4, 3, 7, 1000]);
      }
    }
  });

  it("draws custom levels on a map with no automatic ones, and nothing for an empty list", () => {
    const data = map({ contour_levels: undefined });
    const settings = colorSettings(data, makeInitialView(EXTENTS));
    expect(contourLevelsFor(data, settings)).toBeNull();
    expect(contourLevelsFor(data, settings, [5])).toEqual([5]);
    expect(contourLevelsFor(data, settings, [])).toBeNull();
  });
});

/* ── Labels ───────────────────────────────────────────────────────────── */

describe("contour labels", () => {
  it("chains touching segments into one line", () => {
    const lines = chainSegments([1, 0, 2, 0, 0, 0, 1, 0, 2, 0, 3, 1], (x, y) => [x, y]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toEqual([
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 1],
    ]);
  });

  const frame = { x: 0, y: 0, w: 200, h: 200 };
  const measure = (text: string) => text.length * 6;

  it("puts one label per level half way along its longest stretch, upright", () => {
    const placed = placeContourLabels(
      [
        {
          level: 5,
          text: "5",
          lines: [
            [
              [20, 20],
              [40, 20],
            ],
            [
              [180, 150],
              [20, 150],
            ],
          ],
        },
      ],
      frame,
      measure,
      10,
    );
    expect(placed).toHaveLength(1);
    expect(placed[0]).toMatchObject({ level: 5, text: "5", x: 100, y: 150 });
    // Drawn right to left, the text is still turned to read left to right.
    expect(Math.abs(placed[0].angle)).toBeLessThan(1e-9);
  });

  it("skips a label that would overlap one already placed, and a line too short to carry it", () => {
    const line: [number, number][] = [
      [20, 100],
      [180, 100],
    ];
    const near: [number, number][] = [
      [20, 104],
      [180, 104],
    ];
    const short: [number, number][] = [
      [50, 50],
      [55, 50],
    ];
    const placed = placeContourLabels(
      [
        { level: 1, text: "1", lines: [line] },
        { level: 2, text: "2", lines: [near] },
        { level: 3, text: "300", lines: [short] },
      ],
      frame,
      measure,
      10,
    );
    expect(placed.map((p) => p.level)).toEqual([1]);
  });

  it("only labels the part of a line inside the frame", () => {
    const placed = placeContourLabels(
      [
        {
          level: 1,
          text: "1",
          lines: [
            [
              [-500, 100],
              [-100, 100],
              [40, 100],
              [140, 100],
            ],
          ],
        },
      ],
      frame,
      measure,
      10,
    );
    expect(placed).toHaveLength(1);
    expect(placed[0].x).toBe(90);
  });
});

/* ── Figure editor ────────────────────────────────────────────────────── */

describe("figure contour settings", () => {
  it("are seeded from the view and passed on to the figure's view", () => {
    const data = map();
    const spec = defaultFigureSpec(data, { contours: true, contourLevels: [2, 8], contourLabels: true });
    expect(spec.contourLevels).toEqual([2, 8]);
    expect(spec.contourLabels).toBe(true);
    const view = figureView(data, spec);
    expect(view.contourLevels).toEqual([2, 8]);
    expect(view.contourLabels).toBe(true);
  });

  it("default to automatic and unlabelled", () => {
    const spec = defaultFigureSpec(map());
    expect(spec.contourLevels).toBeNull();
    expect(spec.contourLabels).toBe(false);
  });
});
