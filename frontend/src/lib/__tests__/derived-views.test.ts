/**
 * Derived views in words and on the plot: what each card is called, where a
 * slice runs on its source map, what a click there sets, and how the views
 * group under their plots.
 */

import { describe, expect, it } from "vitest";
import type { PlotData } from "@/components/plot/types";
import {
  describeView,
  formatShare,
  groupBySource,
  replaceView,
  sliceGuide,
  slicePick,
  thresholdFacts,
  toolOf,
} from "@/lib/derived-views";
import type { Run, RunPlots } from "@/types/runs";
import type { ViewRecipe } from "@/types/views";

const map: PlotData = {
  type: "heatmap",
  title: "Magnetic field |B|",
  xlabel: "x (m)",
  ylabel: "y (m)",
  zlabel: "|B| (µT)",
  x: [-2, -1, 0, 1, 2],
  y: [-1, 0, 1],
  z: [
    [1, 2, 3, 2, 1],
    [2, 4, 9, 4, 2],
    [1, 2, 3, 2, 1],
  ],
};
const plots: RunPlots = { cable_field: map };
const other = { id: "r2", name: "Second run", plots } as unknown as Run;

describe("a derived view in words", () => {
  it("names what each kind of view shows, in sentence case and without separators", () => {
    const say = (recipe: ViewRecipe) => describeView(recipe, plots, "First run", { r2: other });
    expect(say({ id: "a", kind: "slice", source: "cable_field", mode: "h", c: 0.25, samples: 200 })).toEqual({
      kind: "Slice",
      title: "|B| along y = 0.25 m",
      detail: "Horizontal line, 200 samples",
    });
    expect(say({ id: "b", kind: "slice", source: "cable_field", mode: "circle", r: 1, samples: 360 }).title).toBe(
      "|B| around a circle of radius 1 m",
    );
    expect(say({ id: "c", kind: "threshold", source: "cable_field", op: ">=", value: 200 }).title).toBe("|B| at or above 200 µT");
    expect(say({ id: "d", kind: "threshold", source: "cable_field", op: "between", value: 100, upper: 10 }).title).toBe(
      "|B| between 10 and 100 µT",
    );
    const diff = say({ id: "e", kind: "compare-diff", source: "cable_field", other: "r2" });
    expect(diff).toMatchObject({ kind: "Difference", detail: "First run minus Second run" });
    const overlay = say({ id: "f", kind: "compare-lines", source: "cable_field", others: ["r2"] });
    expect(overlay.title).toBe("Magnetic field |B| in 2 runs");
    for (const d of [diff, overlay]) expect(`${d.title} ${d.detail}`).not.toMatch(/·/);
    expect(say({ id: "g", kind: "compare-side", source: "cable_field", other: "gone" }).detail).toMatch(/no longer available/);
  });

  it("belongs to one of three tools", () => {
    expect(toolOf("slice")).toBe("slice");
    expect(toolOf("threshold")).toBe("threshold");
    expect(["compare-lines", "compare-diff", "compare-side"].map((k) => toolOf(k as never))).toEqual([
      "compare",
      "compare",
      "compare",
    ]);
  });
});

describe("the numbers under a threshold", () => {
  it("say how much of the map passes, never 0.0 % for a sliver", () => {
    expect(formatShare(0.2534)).toBe("25.3 %");
    expect(formatShare(0.0002)).toBe("< 0.1 %");
    expect(formatShare(0.9999)).toBe("> 99.9 %");
    expect(formatShare(0)).toBe("0 %");
    expect(formatShare(1)).toBe("100 %");
  });

  it("give the area in square metres, else in grid points", () => {
    const facts = (areaM2: number | null) =>
      Object.fromEntries(thresholdFacts({ cells: 1200, total: 4800, share: 0.25, areaM2, max: 9, min: 4 }, "µT"));
    expect(facts(0.0455)).toEqual({ "Share of the map": "25.0 %", Area: "0.0455 m²", Highest: "9 µT", Lowest: "4 µT" });
    expect(facts(null).Area).toBe("1,200 grid points");
  });
});

describe("a slice on its source map", () => {
  it("runs where the slice samples", () => {
    expect(sliceGuide(map, { mode: "h", c: 0.5 })).toEqual({ kind: "hline", y: 0.5 });
    // A line outside the window is drawn at its edge, as the slice is taken there.
    expect(sliceGuide(map, { mode: "v", c: 9 })).toEqual({ kind: "vline", x: 2 });
    const ray = sliceGuide(map, { mode: "ray", theta: 0 });
    expect(ray).toEqual({ kind: "segment", x0: 0, y0: 0, x1: 2, y1: 0 });
    expect(sliceGuide(map, { mode: "circle", r: 0.75 })).toEqual({ kind: "circle", cx: 0, cy: 0, r: 0.75 });
  });

  it("is placed by a click: a height, a position, an angle or a radius", () => {
    expect(slicePick("h", 1.23456, -0.5, map)).toEqual({ c: -0.5 });
    expect(slicePick("v", 1.23456, -0.5, map)).toEqual({ c: 1.235 });
    expect(slicePick("ray", 0, 1, map)).toEqual({ theta: 90 });
    expect(slicePick("ray", 0, -1, map)).toEqual({ theta: 270 });
    // A circle's radius stays inside the window.
    expect(slicePick("circle", 0.6, 0.8, map)).toEqual({ r: 1 });
    expect(slicePick("circle", 30, 40, map).r).toBeLessThanOrEqual(1);
  });
});

describe("views under their plots", () => {
  it("group in the gallery's order, and keep the order they were made in", () => {
    const v = (id: string, source: string): ViewRecipe => ({ id, kind: "threshold", source, op: ">", value: 1 });
    const groups = groupBySource([v("1", "b"), v("2", "a"), v("3", "b"), v("4", "gone")], ["a", "b"]);
    expect(groups.map((g) => [g.source, g.views.map((x) => x.id)])).toEqual([
      ["a", ["2"]],
      ["b", ["1", "3"]],
      ["gone", ["4"]],
    ]);
  });

  it("are edited in place", () => {
    const a: ViewRecipe = { id: "1", kind: "threshold", source: "s", op: ">", value: 1 };
    const b: ViewRecipe = { id: "2", kind: "threshold", source: "s", op: ">", value: 2 };
    const next = replaceView([a, b], "1", { ...a, id: "new", value: 5 });
    expect(next.map((x) => x.id)).toEqual(["1", "2"]);
    expect(next[0]).toMatchObject({ value: 5 });
  });
});
