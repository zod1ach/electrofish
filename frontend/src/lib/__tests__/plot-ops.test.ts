/**
 * Unit tests for `lib/plot-ops.ts` — the maths behind the Plot Tools.
 *
 * Every function there is a pure transform, so the fixtures are a synthetic
 * paraboloid z = x² + y² on a 5×5 metre grid. Its values are small integers,
 * which means the expected numbers below can be written down by hand and
 * checked by eye rather than copied out of a previous run.
 *
 *   xs = ys = [-2, -1, 0, 1, 2],  z[row][col] = ys[row]² + xs[col]²
 *
 *        x:  -2  -1   0   1   2
 *   y = -2 [  8   5   4   5   8 ]
 *   y = -1 [  5   2   1   2   5 ]
 *   y =  0 [  4   1   0   1   4 ]
 *   y =  1 [  5   2   1   2   5 ]
 *   y =  2 [  8   5   4   5   8 ]
 *
 * The grid steps are exactly 1 m, so a cell's area is 1 m² and a threshold
 * count converts straight into an area.
 */

import { describe, expect, it } from "vitest";

import type { PlotData } from "@/components/D3Plot";
import {
  circleRadiusBounds,
  diffHeatmaps,
  fmtNum,
  gridCentre,
  heatmapGrid,
  isZeroDifference,
  mapQuantile,
  plotToCsv,
  sameGrid,
  sampleBilinear,
  segmentToCsv,
  sliceHeatmap,
  slug,
  splitLabel,
  thresholdHeatmap,
  toLinear,
  toPolar,
  zExtent,
} from "@/lib/plot-ops";

/* ── Fixtures ─────────────────────────────────────────────────────────── */

const AXIS = [-2, -1, 0, 1, 2];

function paraboloid(): PlotData {
  return {
    type: "heatmap",
    title: "Test field",
    xlabel: "x (m)",
    ylabel: "y (m)",
    zlabel: "|B| (µT)",
    x: [...AXIS],
    y: [...AXIS],
    z: AXIS.map((y) => AXIS.map((x) => y * y + x * x)),
    colorscale: "viridis",
    zmin: 0,
    zmax: 8,
  };
}

/** The same grid with one cell punched out, to prove nulls propagate. */
function paraboloidWithHole(row: number, col: number): PlotData {
  const plot = paraboloid();
  const z = (plot.z as (number | null)[][]).map((r) => [...r]);
  z[row][col] = null;
  return { ...plot, z };
}

function lineOf(x: number[], y: (number | null)[]): PlotData {
  return { type: "line", title: "Line", xlabel: "r (m)", ylabel: "|B| (µT)", x, y };
}

/* ── heatmapGrid / gridCentre ─────────────────────────────────────────── */

describe("heatmapGrid", () => {
  it("describes a valid heatmap", () => {
    const g = heatmapGrid(paraboloid());
    expect(g).not.toBeNull();
    expect(g!.ncols).toBe(5);
    expect(g!.nrows).toBe(5);
    expect(g!.xs[0]).toBe(-2);
  });

  it("rejects non-heatmaps and malformed grids", () => {
    expect(heatmapGrid(null)).toBeNull();
    expect(heatmapGrid(lineOf([0, 1], [0, 1]))).toBeNull();
    // z rows must match the y axis length.
    expect(heatmapGrid({ ...paraboloid(), y: [0, 1, 2] })).toBeNull();
    // A single column is not a grid.
    expect(heatmapGrid({ ...paraboloid(), x: [0], y: [0], z: [[1]] })).toBeNull();
  });

  it("finds the centre of the window", () => {
    expect(gridCentre(paraboloid())).toEqual([0, 0]);
  });
});

/* ── sampleBilinear ───────────────────────────────────────────────────── */

describe("sampleBilinear", () => {
  it("returns the exact grid value at a node", () => {
    expect(sampleBilinear(paraboloid(), 1, 1)).toBe(2);
    expect(sampleBilinear(paraboloid(), 0, 0)).toBe(0);
    expect(sampleBilinear(paraboloid(), -2, 2)).toBe(8);
  });

  it("interpolates inside a cell", () => {
    // Corners of the unit cell x,y ∈ [0,1] are 0, 1, 1, 2; the bilinear mean
    // is 1. (The true paraboloid value is 0.5 — bilinear over-estimates a
    // convex surface, which is expected and is why the docstring warns that
    // circle slices carry interpolation error.)
    expect(sampleBilinear(paraboloid(), 0.5, 0.5)).toBeCloseTo(1, 12);
    expect(sampleBilinear(paraboloid(), 0.5, 0)).toBeCloseTo(0.5, 12);
  });

  it("returns null outside the grid", () => {
    expect(sampleBilinear(paraboloid(), 5, 0)).toBeNull();
    expect(sampleBilinear(paraboloid(), 0, -3)).toBeNull();
    expect(sampleBilinear(paraboloid(), -2.0001, 0)).toBeNull();
  });

  it("returns null when any neighbouring sample is null", () => {
    // Hole at row 3 (y = 1), col 3 (x = 1): a hole must stay a hole rather
    // than be smeared into a plausible-looking number.
    const holed = paraboloidWithHole(3, 3);
    expect(sampleBilinear(holed, 1.5, 1.5)).toBeNull();
    expect(sampleBilinear(holed, 1, 1)).toBeNull();
    // A cell that does not touch the hole is unaffected.
    expect(sampleBilinear(holed, -1.5, -1.5)).toBeCloseTo(5, 12);
  });

  it("returns null for a plot that is not a grid", () => {
    expect(sampleBilinear(null, 0, 0)).toBeNull();
    expect(sampleBilinear(lineOf([0, 1], [0, 1]), 0.5, 0)).toBeNull();
  });
});

/* ── sliceHeatmap ─────────────────────────────────────────────────────── */

describe("sliceHeatmap", () => {
  it("slices horizontally along y = 0", () => {
    const out = sliceHeatmap(paraboloid(), { mode: "h", c: 0, samples: 5 });
    expect(out.type).toBe("line");
    // The 5 samples land exactly on the grid columns, so the values are exact.
    expect(out.x).toEqual([-2, -1, 0, 1, 2]);
    expect(out.y).toEqual([4, 1, 0, 1, 4]);
    expect(out.title).toContain("Slice at y = 0 m");
    expect(out.ylabel).toBe("|B| (µT)");
  });

  it("slices vertically along x = 0 and relabels the axis", () => {
    const out = sliceHeatmap(paraboloid(), { mode: "v", c: 0, samples: 5 });
    expect(out.type).toBe("line");
    expect(out.x).toEqual([-2, -1, 0, 1, 2]);
    expect(out.y).toEqual([4, 1, 0, 1, 4]);
    // A vertical slice runs along y, so y becomes the independent axis.
    expect(out.xlabel).toBe("y (m)");
    expect(out.title).toContain("Slice at x = 0 m");
  });

  it("clamps a slice position to the window", () => {
    const out = sliceHeatmap(paraboloid(), { mode: "h", c: 99, samples: 3 });
    // Clamped to y = 2, the top row: [8, 4, 8] at x = -2, 0, 2.
    expect(out.y).toEqual([8, 4, 8]);
    expect(out.title).toContain("Slice at y = 2 m");
  });

  it("slices along a ray from the centre", () => {
    const out = sliceHeatmap(paraboloid(), { mode: "ray", theta: 0, samples: 5 });
    expect(out.type).toBe("line");
    expect(out.x).toEqual([0, 0.5, 1, 1.5, 2]);
    expect(out.y![0]).toBeCloseTo(0, 12);
    expect(out.y![2]).toBeCloseTo(1, 12);
    expect(out.y![4]).toBeCloseTo(4, 12);
    expect(out.xlabel).toBe("r (m)");
    expect(out.title).toContain("θ = 0°");
  });

  it("slices a circle into a polar plot", () => {
    const out = sliceHeatmap(paraboloid(), { mode: "circle", r: 1, samples: 4 });
    expect(out.type).toBe("polar");
    expect(out.theta).toEqual([0, 90, 180, 270]);
    // The four points sit on grid nodes at radius 1, where z = 1 everywhere.
    for (const value of out.r as number[]) expect(value).toBeCloseTo(1, 9);
    // Legacy line keys are kept so the Linear toggle and CSV export work.
    expect(out.x).toEqual(out.theta);
    expect(out.y).toEqual(out.r);
    expect(out.subtitle).toContain("from cable axis");
  });

  it("clamps the sample count into its documented bounds", () => {
    expect(sliceHeatmap(paraboloid(), { mode: "h", c: 0, samples: 1 }).x).toHaveLength(2);
    expect(sliceHeatmap(paraboloid(), { mode: "h", c: 0, samples: 99999 }).x).toHaveLength(2000);
  });

  it("returns an empty line for a non-grid plot rather than throwing", () => {
    const out = sliceHeatmap(lineOf([0, 1], [0, 1]), { mode: "h", c: 0, samples: 5 });
    expect(out.type).toBe("line");
    expect(out.x).toEqual([]);
    expect(out.y).toEqual([]);
  });
});

describe("circleRadiusBounds", () => {
  it("keeps the whole circle inside the window and defaults to half of it", () => {
    expect(circleRadiusBounds(paraboloid())).toEqual({ max: 2, default: 1 });
  });

  it("returns null for a non-grid plot", () => {
    expect(circleRadiusBounds(lineOf([0, 1], [0, 1]))).toBeNull();
  });
});

/* ── thresholdHeatmap ─────────────────────────────────────────────────── */

describe("thresholdHeatmap", () => {
  it("counts passing cells and converts them to an area", () => {
    // Cells with z > 4: the four 8s, and the eight 5s → 12 of 25.
    const { plot, stats } = thresholdHeatmap(paraboloid(), { op: ">", value: 4 });
    expect(stats.cells).toBe(12);
    expect(stats.total).toBe(25);
    expect(stats.share).toBeCloseTo(12 / 25, 12);
    // 1 m × 1 m cells, so 12 cells is 12 m².
    expect(stats.areaM2).toBeCloseTo(12, 12);
    expect(stats.max).toBe(8);
    expect(stats.min).toBe(5);
    // Failing cells are nulled, not zeroed.
    const z = plot.z as (number | null)[][];
    expect(z[2][2]).toBeNull();
    expect(z[0][0]).toBe(8);
    expect(plot.contour_levels).toBeUndefined();
    expect(plot.title).toContain("Where |B| > 4 µT");
  });

  it("handles the inclusive operators", () => {
    // Four cells hold exactly 4, so >= adds them to the 12 that pass >.
    expect(thresholdHeatmap(paraboloid(), { op: ">=", value: 4 }).stats.cells).toBe(16);
    expect(thresholdHeatmap(paraboloid(), { op: "<", value: 4 }).stats.cells).toBe(9);
    expect(thresholdHeatmap(paraboloid(), { op: "<=", value: 4 }).stats.cells).toBe(13);
    // > and <= partition the grid; so do >= and <.
    expect(12 + 13).toBe(25);
    expect(16 + 9).toBe(25);
  });

  it("handles a between range, either way round", () => {
    // Values in [1, 2]: four 1s and four 2s.
    expect(thresholdHeatmap(paraboloid(), { op: "between", value: 1, upper: 2 }).stats.cells).toBe(8);
    expect(thresholdHeatmap(paraboloid(), { op: "between", value: 2, upper: 1 }).stats.cells).toBe(8);
  });

  it("reports no area when the axes are not in metres", () => {
    const degrees: PlotData = { ...paraboloid(), xlabel: "lon (°)", ylabel: "lat (°)" };
    const { stats } = thresholdHeatmap(degrees, { op: ">", value: 4 });
    expect(stats.cells).toBe(12);
    expect(stats.areaM2).toBeNull();
  });

  it("never counts a null cell", () => {
    const { stats } = thresholdHeatmap(paraboloidWithHole(0, 0), { op: ">", value: 4 });
    expect(stats.cells).toBe(11);
    // Nor is a cell without a value part of the map's share.
    expect(stats.total).toBe(24);
    expect(stats.share).toBeCloseTo(11 / 24, 12);
  });

  it("returns empty stats for a non-grid plot", () => {
    const { stats } = thresholdHeatmap(lineOf([0, 1], [0, 1]), { op: ">", value: 0 });
    expect(stats).toEqual({ cells: 0, total: 0, share: 0, areaM2: null, max: null, min: null });
  });
});

describe("mapQuantile", () => {
  it("is a quantile of the map's values, every grid cell alike", () => {
    // 0 once, 1, 2 and 4 four times each, 5 eight times, 8 four times.
    expect(mapQuantile(paraboloid(), 0.5)).toBe(4);
    expect(mapQuantile(paraboloid(), 1)).toBe(8);
    expect(mapQuantile(lineOf([0, 1], [0, 1]), 0.5)).toBeNull();
  });
});

/* ── diffHeatmaps / sameGrid / isZeroDifference ───────────────────────── */

describe("diffHeatmaps", () => {
  it("is exactly zero for identical inputs", () => {
    const a = paraboloid();
    const diff = diffHeatmaps(a, paraboloid());
    expect(diff).not.toBeNull();
    const values = (diff!.z as (number | null)[][]).flat();
    expect(values.every((v) => v === 0)).toBe(true);
    expect(isZeroDifference(diff, a)).toBe(true);
    // A degenerate ±0 range would break the colour scale.
    expect(diff!.zmin).toBe(-1);
    expect(diff!.zmax).toBe(1);
    expect(diff!.colorscale).toBe("RdBu_r");
  });

  it("subtracts cellwise and centres the scale on the peak difference", () => {
    const b: PlotData = {
      ...paraboloid(),
      z: (paraboloid().z as number[][]).map((row) => row.map((v) => v - 3)),
    };
    const diff = diffHeatmaps(paraboloid(), b)!;
    expect((diff.z as number[][])[0][0]).toBeCloseTo(3, 12);
    expect(diff.zmax).toBeCloseTo(3, 12);
    expect(diff.zmin).toBeCloseTo(-3, 12);
    expect(isZeroDifference(diff, paraboloid())).toBe(false);
    expect(diff.zlabel).toBe("Δ |B| (µT)");
  });

  it("returns null when the grids do not match", () => {
    const shifted: PlotData = { ...paraboloid(), x: [-3, -1, 0, 1, 2] };
    const coarser: PlotData = {
      ...paraboloid(),
      x: [-2, 0, 2],
      z: [
        [8, 4, 8],
        [5, 1, 5],
        [4, 0, 4],
        [5, 1, 5],
        [8, 4, 8],
      ],
    };
    expect(sameGrid(paraboloid(), shifted)).toBe(false);
    expect(diffHeatmaps(paraboloid(), shifted)).toBeNull();
    expect(diffHeatmaps(paraboloid(), coarser)).toBeNull();
    expect(sameGrid(paraboloid(), paraboloid())).toBe(true);
  });

  it("propagates nulls instead of treating a hole as zero", () => {
    const diff = diffHeatmaps(paraboloidWithHole(1, 1), paraboloid())!;
    expect((diff.z as (number | null)[][])[1][1]).toBeNull();
  });

  it("does not call an all-null difference 'no difference'", () => {
    const empty: PlotData = { ...paraboloid(), z: AXIS.map(() => AXIS.map(() => null)) };
    expect(isZeroDifference(empty, paraboloid())).toBe(false);
  });
});

describe("zExtent", () => {
  it("reports the finite range of a grid", () => {
    expect(zExtent(paraboloid())).toEqual([0, 8]);
  });

  it("falls back to zmin/zmax when there is no grid", () => {
    expect(zExtent({ ...lineOf([0], [0]), zmin: 1, zmax: 9 })).toEqual([1, 9]);
  });
});

/* ── plotToCsv ────────────────────────────────────────────────────────── */

describe("plotToCsv", () => {
  it("writes one row per grid cell, plus a header", () => {
    const csv = plotToCsv(paraboloid());
    const lines = csv.split("\n");
    expect(lines).toHaveLength(1 + 25);
    expect(lines[0]).toBe("x (m),y (m),|B| (µT)");
    expect(lines[1]).toBe("-2,-2,8");
    expect(lines[25]).toBe("2,2,8");
  });

  it("leaves a null cell blank rather than writing 0", () => {
    const csv = plotToCsv(paraboloidWithHole(0, 0));
    expect(csv.split("\n")[1]).toBe("-2,-2,");
  });

  it("writes x,y for a line plot", () => {
    const csv = plotToCsv(lineOf([0, 1, 2], [3, null, 5]));
    const lines = csv.split("\n");
    expect(lines).toHaveLength(1 + 3);
    expect(lines[0]).toBe("r (m),|B| (µT)");
    expect(lines[2]).toBe("1,");
  });

  it("writes one column per series over the union of x for a multi-line plot", () => {
    const csv = plotToCsv({
      type: "multi_line",
      title: "Compare",
      xlabel: "r (m)",
      ylabel: "|B| (µT)",
      series: [
        { x: [0, 1], y: [1, 2], label: "Run A", color: "#CCFF00" },
        { x: [1, 2], y: [3, 4], label: "Run B", color: "#60a5fa" },
      ],
    });
    const lines = csv.split("\n");
    // Union of x is {0, 1, 2}.
    expect(lines).toHaveLength(1 + 3);
    expect(lines[0]).toBe("r (m),Run A,Run B");
    expect(lines[1]).toBe("0,1,");
    expect(lines[2]).toBe("1,2,3");
    expect(lines[3]).toBe("2,,4");
  });

  it("names the first column theta_deg for a polar plot", () => {
    const polar = sliceHeatmap(paraboloid(), { mode: "circle", r: 1, samples: 4 });
    const lines = plotToCsv(polar).split("\n");
    expect(lines[0]).toBe("theta_deg,|B| (µT)");
    expect(lines).toHaveLength(1 + 4);
  });

  it("quotes a label containing a comma", () => {
    const csv = plotToCsv(lineOf([0], [1]));
    expect(csv).not.toContain('"');
    const quoted = plotToCsv({ ...lineOf([0], [1]), xlabel: "r, m" });
    expect(quoted.split("\n")[0]).toBe('"r, m",|B| (µT)');
  });
});

/* ── toPolar / toLinear ───────────────────────────────────────────────── */

describe("toPolar / toLinear", () => {
  it("round-trips a line plot through polar and back", () => {
    const original = lineOf([0, 90, 180], [1, 2, 3]);
    const polar = toPolar(original);
    expect(polar.type).toBe("polar");
    expect(polar.theta).toEqual([0, 90, 180]);
    expect(polar.r).toEqual([1, 2, 3]);

    const back = toLinear(polar);
    expect(back.type).toBe("line");
    expect(back.x).toEqual([0, 90, 180]);
    expect(back.y).toEqual([1, 2, 3]);
  });

  it("round-trips a multi-line plot", () => {
    const multi: PlotData = {
      type: "multi_line",
      title: "Compare",
      xlabel: "θ (°)",
      ylabel: "|B| (µT)",
      series: [{ x: [0, 90], y: [1, 2], label: "A", color: "#CCFF00" }],
    };
    const polar = toPolar(multi);
    expect(polar.type).toBe("polar");
    expect(polar.polarSeries).toHaveLength(1);
    expect(polar.polarSeries![0].theta).toEqual([0, 90]);

    const back = toLinear(polar);
    expect(back.type).toBe("multi_line");
    expect(back.series![0].x).toEqual([0, 90]);
    expect(back.series![0].y).toEqual([1, 2]);
    expect(back.series![0].label).toBe("A");
  });

  it("is a no-op in the direction that has nothing to do", () => {
    const polar = toPolar(lineOf([0], [1]));
    expect(toPolar(polar)).toBe(polar);
    const line = lineOf([0], [1]);
    expect(toLinear(line)).toBe(line);
  });
});

/* ── Small helpers ────────────────────────────────────────────────────── */

describe("label and number helpers", () => {
  it("splits a label into name and unit", () => {
    expect(splitLabel("|B| (µT)")).toEqual({ name: "|B|", unit: "µT" });
    expect(splitLabel("x (m)")).toEqual({ name: "x", unit: "m" });
    expect(splitLabel("no unit")).toEqual({ name: "no unit", unit: "" });
    expect(splitLabel(undefined)).toEqual({ name: "", unit: "" });
  });

  it("formats numbers compactly", () => {
    expect(fmtNum(1)).toBe("1");
    expect(fmtNum(1.5)).toBe("1.5");
    expect(fmtNum(0)).toBe("0");
    expect(fmtNum(1e6)).toBe("1.000e+6");
    expect(fmtNum(Number.NaN)).toBe("—");
  });

  it("slugs a title for a filename", () => {
    expect(slug("Magnetic Field |B| — HVAC")).toBe("magnetic-field-b-hvac");
    expect(slug("!!!")).toBe("plot");
  });
});

/* ── Drawn-line profiles and CSV export along a drawn line ── */

describe("segment slices", () => {
  it("samples along the drawn line and measures distance from its start", () => {
    const out = sliceHeatmap(paraboloid(), { mode: "segment", x0: -2, y0: 0, x1: 2, y1: 0, samples: 5 });
    expect(out.type).toBe("line");
    expect(out.x).toEqual([0, 1, 2, 3, 4]);
    expect(out.y).toEqual([4, 1, 0, 1, 4]);
    expect(out.xlabel).toBe("Distance along line (m)");
  });

  it("follows a diagonal line through the grid nodes", () => {
    const out = sliceHeatmap(paraboloid(), { mode: "segment", x0: -1, y0: -1, x1: 1, y1: 1, samples: 3 });
    expect(out.x![1]).toBeCloseTo(Math.SQRT2, 12);
    expect(out.x![2]).toBeCloseTo(2 * Math.SQRT2, 12);
    expect(out.y).toEqual([2, 0, 2]);
  });

  it("exports one CSV row per sample with position, distance and value", () => {
    const csv = segmentToCsv(paraboloid(), { x0: -2, y0: 0, x1: 2, y1: 0, samples: 5 });
    const lines = csv.split("\n");
    expect(lines[0]).toBe("x (m),y (m),Distance along line (m),|B| (µT)");
    expect(lines).toHaveLength(6);
    expect(lines[1]).toBe("-2,0,0,4");
    expect(lines[3]).toBe("0,0,2,0");
  });

  it("leaves gaps where the line leaves the grid", () => {
    const out = sliceHeatmap(paraboloid(), { mode: "segment", x0: 0, y0: 0, x1: 4, y1: 0, samples: 5 });
    expect(out.y![0]).toBe(0);
    expect(out.y![4]).toBeNull();
  });
});
