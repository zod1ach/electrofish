/**
 * Polar-mesh maps: the sampler, the geometry helpers, every plot
 * operation that has to accept them, plot references, the exact-line CSV and
 * measure snapping.
 */

import { describe, expect, it } from "vitest";
import * as d3 from "d3";
import type { PlotData } from "@/components/D3Plot";
import { snapPoint, snapTargets } from "@/components/plot/interaction";
import {
  diffHeatmaps,
  gridCentre,
  heatmapExtent,
  heatmapGrid,
  heatmapZ,
  mapQuantile,
  plotToCsv,
  sameGrid,
  sampleBilinear,
  sliceHeatmap,
  thresholdHeatmap,
  zExtent,
} from "@/lib/plot-ops";
import { polarContourSegments, polarGrid, ringAreas, samplePolar } from "@/lib/polar-mesh";
import { resolvePlotRefs } from "@/lib/plot-refs";
import { lineValuesToCsv, type LineValues } from "@/lib/runs";

const R = [0.1, 0.2, 0.4, 0.8];
const THETA = [0, 90, 180, 270];

/** value = 10·r + spoke index, so it is linear in r along every spoke. */
function polarPlot(overrides: Partial<PlotData> = {}): PlotData {
  return {
    type: "heatmap",
    title: "|B|",
    xlabel: "x (m)",
    ylabel: "y (m)",
    zlabel: "|B| (µT)",
    mesh: "polar",
    polar_mesh: { center: [0, 0], r: R, theta: THETA },
    x: [-1, 1],
    y: [-1, 1],
    z: THETA.map((_, j) => R.map((r) => 10 * r + j)),
    zmin: 1,
    zmax: 11,
    ...overrides,
  };
}

describe("polar mesh sampler", () => {
  const g = polarGrid(polarPlot())!;

  it("reproduces node values exactly", () => {
    expect(samplePolar(g, 0.2, 0)).toBeCloseTo(2, 12);
    expect(samplePolar(g, 0, 0.4)).toBeCloseTo(5, 12); // spoke 1 (90°)
    expect(samplePolar(g, -0.8, 0)).toBeCloseTo(10, 12); // spoke 2 (180°), last ring
  });

  it("is linear in r between rings", () => {
    expect(samplePolar(g, 0.3, 0)).toBeCloseTo(3, 12);
  });

  it("interpolates across the 360° seam", () => {
    // 315° is half-way between spoke 3 (270°, +3) and spoke 0 (360° ≡ 0°, +0).
    const a = (315 * Math.PI) / 180;
    expect(samplePolar(g, 0.2 * Math.cos(a), 0.2 * Math.sin(a))).toBeCloseTo(2 + 1.5, 12);
  });

  it("returns null off the mesh, off the window and next to a masked node", () => {
    expect(samplePolar(g, 0.05, 0)).toBeNull(); // inside the first ring (the cable)
    expect(samplePolar(g, 0.9, 0.9)).toBeNull(); // beyond the last ring
    const clipped = polarGrid(polarPlot({ x: [-0.5, 0.5], y: [-1, 1] }))!;
    expect(samplePolar(clipped, 0.6, 0)).toBeNull(); // outside the window
    const masked = polarPlot();
    masked.z![0][2] = null;
    expect(samplePolar(polarGrid(masked)!, 0.3, 0)).toBeNull();
  });

  it("has no value inside a cable or conductor disc, even where margin nodes carry one", () => {
    // The backend keeps one node of margin inside each conductor so the cells
    // along its surface render; the drawn disc is the edge.
    const withHole = polarGrid(polarPlot({ shapes: [{ type: "circle", cx: 0.3, cy: 0, r: 0.05 }] }))!;
    expect(samplePolar(withHole, 0.3, 0)).toBeNull();
    expect(samplePolar(withHole, 0.34, 0)).toBeNull();
    expect(samplePolar(withHole, 0.36, 0)).toBeCloseTo(3.6, 12);
  });

  it("gives every node its share of the annulus", () => {
    const total = ringAreas(g).reduce((s, a) => s + a, 0) * g.nth;
    expect(total).toBeCloseTo(Math.PI * (0.8 ** 2 - 0.1 ** 2), 12);
  });

  it("draws open contour lines that close across the seam without tracing it", () => {
    // A field depending on r only: its contour at 3 is the circle r = 0.3.
    const radial = polarGrid(polarPlot({ z: THETA.map(() => R.map((r) => 10 * r)) }))!;
    const segs = polarContourSegments(radial, radial.z, 3);
    expect(segs.length).toBe(4 * 4); // one segment per spoke cell, all four cells
    for (let k = 0; k < segs.length; k += 2) {
      // Linear in r along each spoke, so every end point sits on r = 0.3.
      expect(Math.hypot(segs[k], segs[k + 1])).toBeCloseTo(0.3, 12);
    }
    // No segment runs along the θ = 0 spoke (y = 0, x > 0).
    for (let k = 0; k < segs.length; k += 4) {
      const alongSeam = segs[k + 1] === 0 && segs[k + 3] === 0;
      expect(alongSeam).toBe(false);
    }
  });

  it("skips cells with a masked corner unless a fill is given", () => {
    const masked = polarPlot({ z: THETA.map(() => R.map((r) => 10 * r)) });
    masked.z![0][2] = null;
    const g2 = polarGrid(masked)!;
    expect(polarContourSegments(g2, g2.z, 3).length).toBe(4 * 2);
    expect(polarContourSegments(g2, g2.z, 3, () => 4).length).toBe(4 * 4);
  });
});

describe("plot operations on a polar mesh", () => {
  const plot = polarPlot();

  it("is not a grid, but has an extent, values and a centre", () => {
    expect(heatmapGrid(plot)).toBeNull();
    expect(heatmapExtent(plot)).toEqual({ x: [-1, 1], y: [-1, 1] });
    expect(heatmapZ(plot)?.length).toBe(4);
    expect(gridCentre(plot)).toEqual([0, 0]);
    expect(sampleBilinear(plot, 0.3, 0)).toBeCloseTo(3, 12);
    expect(zExtent(plot)).toEqual([1, 11]);
  });

  it("slices a ray from the mesh centre", () => {
    const line = sliceHeatmap(plot, { mode: "ray", theta: 0, samples: 11 });
    // r = 0 … 1 in steps of 0.1: null inside the cable, 10·r on the mesh.
    expect(line.y?.[0]).toBeNull();
    expect(line.y?.[3]).toBeCloseTo(3, 12);
    expect(line.y?.[8]).toBeCloseTo(8, 12);
    expect(line.y?.[10]).toBeNull();
  });

  it("thresholds with true areas", () => {
    const { plot: masked, stats } = thresholdHeatmap(plot, { op: ">=", value: 0 });
    expect(stats.cells).toBe(16);
    expect(stats.areaM2).toBeCloseTo(Math.PI * (0.8 ** 2 - 0.1 ** 2), 12);
    expect(stats.share).toBe(1);
    expect(masked.mesh).toBe("polar");
  });

  it("counts only what the map shows: not the margin beyond the window, nor a conductor", () => {
    // The outer ring (r = 0.8) is margin beyond a ±0.5 m window; the inner
    // ring (r = 0.1) is inside a 0.15 m cable.
    const shown = polarPlot({ x: [-0.5, 0.5], y: [-0.5, 0.5], shapes: [{ type: "circle", cx: 0, cy: 0, r: 0.15 }] });
    const all = thresholdHeatmap(shown, { op: ">=", value: 0 });
    expect(all.stats).toMatchObject({ cells: 8, total: 8, share: 1, max: 7, min: 2 });
    expect(all.stats.areaM2).toBeCloseTo(Math.PI * (0.6 ** 2 - 0.15 ** 2), 12);
    // The margin keeps its values, so the map's edge still draws.
    expect((all.plot.z as (number | null)[][])[0][3]).toBe(8);

    // Above 4.5: one node of the r = 0.2 ring and three of the r = 0.4 ring,
    // weighted by the area each shows.
    const { stats } = thresholdHeatmap(shown, { op: ">", value: 4.5 });
    expect(stats.cells).toBe(4);
    const ring1 = 0.3 ** 2 - 0.15 ** 2;
    const ring2 = 0.6 ** 2 - 0.3 ** 2;
    expect(stats.share).toBeCloseTo((ring1 + 3 * ring2) / (4 * ring1 + 4 * ring2), 12);
  });

  it("takes a quantile by area, not by node", () => {
    // Half the area lies within r ≈ 0.6, where the values reach 7; half the
    // nodes lie within r = 0.2.
    expect(mapQuantile(plot, 0.5)).toBe(7);
  });

  it("differences two runs on the same mesh, and refuses different ones", () => {
    const other = polarPlot({ z: THETA.map(() => R.map(() => 1)) });
    expect(sameGrid(plot, other)).toBe(true);
    const diff = diffHeatmaps(plot, other)!;
    expect(diff.mesh).toBe("polar");
    expect(diff.z?.[0][0]).toBeCloseTo(0, 12);
    const finer = polarPlot({ polar_mesh: { center: [0, 0], r: [0.1, 0.3, 0.5, 0.8], theta: THETA } });
    expect(sameGrid(plot, finer)).toBe(false);
    expect(diffHeatmaps(plot, finer)).toBeNull();
  });

  it("exports one CSV row per node inside the window", () => {
    const rows = plotToCsv(plot).split("\n");
    expect(rows[0]).toBe("x (m),y (m),r from mesh centre (m),theta_deg,|B| (µT)");
    expect(rows).toHaveLength(1 + 16);
    expect(rows[1]).toBe("0.1,0,0.1,0,1");
  });
});

describe("plot references", () => {
  it("resolves a scaled map and an isoline, leaving the source alone", () => {
    const cable = polarPlot();
    const plots = resolvePlotRefs({
      cable_field: cable,
      anomaly_nT: polarPlot({ z: undefined, z_ref: { plot: "cable_field", scale: 1000 } }),
      perturbation: polarPlot({ isolines: [{ z_ref: { plot: "cable_field", scale: 2 }, level: 1 }] }),
    });
    expect(plots.cable_field).toBe(cable);
    expect(plots.anomaly_nT.z?.[1][2]).toBeCloseTo((10 * 0.4 + 1) * 1000, 9);
    expect(plots.perturbation.isolines?.[0].z?.[0][0]).toBeCloseTo(2, 12);
  });

  it("leaves a reference to a missing plot unresolved", () => {
    const plots = resolvePlotRefs({ a: polarPlot({ z: undefined, z_ref: { plot: "nope", scale: 1 } }) });
    expect(plots.a.z).toBeUndefined();
  });
});

describe("exact line CSV", () => {
  it("writes position, distance and one column per quantity, blanks for nulls", () => {
    const line: LineValues = {
      analysis: "hvac-cross-section",
      start: [0, 0],
      end: [1, 0],
      length_m: 1,
      samples: 2,
      distance_m: [0, 1],
      x_m: [0, 1],
      y_m: [0, 0],
      columns: [
        { key: "B", label: "|B|", unit: "µT", values: [null, 12.5] },
        { key: "log_ratio", label: "log10(a, b)", unit: "", values: [null, -0.25] },
      ],
    };
    expect(lineValuesToCsv(line).split("\n")).toEqual([
      'x (m),y (m),distance along line (m),|B| (µT),"log10(a, b)"',
      "0,0,0,,",
      "1,0,1,12.5,-0.25",
    ]);
  });
});

describe("measure snapping", () => {
  const data = polarPlot({
    shapes: [
      { type: "circle", cx: 0, cy: 0, r: 0.1 },
      { type: "core", cx: 0.05, cy: 0, r: 0.02, label: "L1" },
      { type: "hline", y: 0.5 },
    ],
  });
  const ctx = {
    data,
    geom: { left: 0, top: 0 } as never,
    scales: { x: d3.scaleLinear([-1, 1], [0, 200]), y: d3.scaleLinear([-1, 1], [200, 0]), logX: false, logY: false },
  };

  it("offers cable and core centres, not the seabed", () => {
    expect(snapTargets(data)).toEqual([
      { x: 0, y: 0 },
      { x: 0.05, y: 0 },
    ]);
  });

  it("snaps a click near a centre onto it, and leaves others alone", () => {
    // (0, 0) is pixel (100, 100); the core at x = 0.05 is pixel (105, 100).
    expect(snapPoint(ctx, { x: -0.04, y: 0.02 }, 96, 98)).toEqual({ x: 0, y: 0 });
    expect(snapPoint(ctx, { x: 0.06, y: 0 }, 106, 100)).toEqual({ x: 0.05, y: 0 });
    expect(snapPoint(ctx, { x: 0.5, y: 0.5 }, 150, 50)).toEqual({ x: 0.5, y: 0.5 });
  });
});
