/**
 * Comparing two points of a route: one window and mesh for both, differences
 * node by node, and what counts as "no difference".
 */

import { describe, expect, it } from "vitest";
import {
  bearingDifference,
  compareMaps,
  compareProfiles,
  compareWindow,
  conditionRows,
  differenceRange,
  isDifferent,
  pointSummary,
  sharedRange,
  widthOver,
  windowWeights,
} from "@/lib/route-compare";
import { weightedQuantile } from "@/lib/plot-ops";
import { prepareFrame, quantityAt, sectionField, type Conductor, type RouteAt } from "@/lib/route-field";
import type { RouteExplorerInfo } from "@/types/runs";

const layout: Conductor[] = [
  [-0.06, 0, 1, 0.06],
  [0.06, 0, -1, 0.06],
];

const info = {
  layout,
  current_A: 1000,
  seabed_y_m: 1,
  seabed_half_width_m: 10,
  surface_half_width_m: 120,
  angle_threshold_deg: 1,
  has_depth: true,
} as unknown as RouteExplorerInfo;

const point = (distanceM: number, bearingDeg: number, earthN: number, surfaceHeightM: number | null): RouteAt => ({
  distanceM,
  lon: 3,
  lat: 55,
  frame: { bearingDeg, slopeDeg: 0, earthN, earthE: 600, earthD: 47000 },
  elevationM: surfaceHeightM === null ? 5 : -(surfaceHeightM - 1),
  waterDepthM: surfaceHeightM === null ? 0 : surfaceHeightM - 1,
  seabedLevelM: null,
  sensorHeightM: null,
  coverKind: null,
  surfaceHeightM,
  nearest: 0,
});

const A = point(1000, 20, 17000, 60);
const B = point(5000, 75, 18000, 35);

describe("the window both points are drawn in", () => {
  it("is the level's window, at the sea surface sized for the deeper water", () => {
    const sea = compareWindow("surface", info, A, B);
    expect(sea.level).toBe("surface");
    expect(sea.window.y1).toBeGreaterThanOrEqual(1.15 * 60);
    // The water column above the deeper point, twice as wide as it is tall.
    const { x0, x1, y0, y1 } = sea.window;
    expect((x1 - x0) / (y1 - y0)).toBeCloseTo(2, 12);
    const seabed = compareWindow("seabed", info, A, B);
    expect(seabed.window).toEqual({ x0: -10, x1: 10, y0: -5, y1: 7 });
    expect(seabed.note).toBeNull();
  });

  it("falls back to the seabed, and says why, when one point has no sea above it", () => {
    const land = point(9000, 75, 18000, null);
    const w = compareWindow("surface", info, A, land);
    expect(w.level).toBe("seabed");
    expect(w.note).toMatch(/^B is on land/);
  });
});

describe("maps at both points", () => {
  const field = sectionField(layout, 1000, { x0: -10, x1: 10, y0: -5, y1: 7 }, "standard");
  const fa = prepareFrame(A.frame);
  const fb = prepareFrame(B.frame);

  it("differ where the Earth's field and the heading do, node by node", () => {
    const c = compareMaps(field, fa, fb, "angle");
    expect(c.differs).toBe(true);
    const { nr } = field.mesh;
    const j = 7;
    const i = Math.floor(nr / 2);
    const x = field.mesh.cx + field.mesh.r[i] * Math.cos(field.mesh.theta[j]);
    const y = field.mesh.cy + field.mesh.r[i] * Math.sin(field.mesh.theta[j]);
    const expected = quantityAt(layout, 1000, fa, x, y, "angle") - quantityAt(layout, 1000, fb, x, y, "angle");
    expect(c.diff[j][i]).toBeCloseTo(expected, 9);
  });

  it("are the same for the cable's own field, which does not depend on the point", () => {
    const c = compareMaps(field, fa, fb, "cable");
    expect(c.maxAbsDiff).toBe(0);
    expect(c.differs).toBe(false);
  });

  it("are coloured by area, not by the nodes crowded next to the conductors", () => {
    const weights = windowWeights(field);
    // The cells of the nodes inside the window add up to the window.
    const area = weights.reduce((s, w) => s + w, 0);
    expect(area / (20 * 12)).toBeGreaterThan(0.97);
    expect(area / (20 * 12)).toBeLessThan(1.03);
    const c = compareMaps(field, fa, fb, "angle");
    const [, byNode] = sharedRange(c.a, c.b, false);
    const [, byArea] = sharedRange(c.a, c.b, false, weights);
    expect(byArea).toBeLessThan(byNode);
    expect(differenceRange(c.diff, weights)).toBeLessThan(differenceRange(c.diff));
  });
});

describe("a weighted percentile", () => {
  it("is the value below which that share of the weight lies", () => {
    expect(weightedQuantile([1, 2, 3], null, 0.5)).toBe(2);
    expect(weightedQuantile([1, 2, 3], [1, 1, 98], 0.5)).toBe(3);
    expect(weightedQuantile([1, Number.NaN, 3], [1, 50, 0], 0.98)).toBe(1);
    expect(weightedQuantile([], null, 0.5)).toBeNull();
    expect(weightedQuantile([4, 4], null, 0.98)).toBe(4);
  });

  it("matches a full sort exactly", () => {
    let seed = 7;
    const next = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) ** 3;
    const values = Array.from({ length: 20000 }, next);
    const sorted = [...values].sort((x, y) => x - y);
    for (const q of [0.1, 0.5, 0.98]) {
      expect(weightedQuantile(values, null, q)).toBe(sorted[Math.ceil(q * values.length) - 1]);
    }
  });
});

describe("profiles at both points", () => {
  it("are taken each at its own level, and the cable field at the sea surface depends on the depth", () => {
    const xs = [-20, -5, 0.3, 5, 20];
    const fa = prepareFrame(A.frame);
    const fb = prepareFrame(B.frame);
    const surface = compareProfiles(layout, 1000, "cable", xs, { frame: fa, y: 60 }, { frame: fb, y: 35 });
    expect(surface.differs).toBe(true);
    // The deeper point sees less of the cable's field.
    expect(Math.max(...(surface.a as number[]))).toBeLessThan(Math.max(...(surface.b as number[])));
    const seabed = compareProfiles(layout, 1000, "cable", xs, { frame: fa, y: 1 }, { frame: fb, y: 1 });
    expect(seabed.differs).toBe(false);
  });
});

describe("what counts as a difference", () => {
  it("ignores differences at the level of rounding", () => {
    expect(isDifferent(0, 5)).toBe(false);
    expect(isDifferent(1e-12, 5)).toBe(false);
    expect(isDifferent(1e-6, 5)).toBe(true);
    expect(isDifferent(Number.NaN, 5)).toBe(false);
  });

  it("colours a difference symmetrically, without the few largest values", () => {
    const values = Array.from({ length: 100 }, (_, i) => (i % 2 ? 1 : -1) * (i < 98 ? 1 : 50));
    expect(differenceRange([values])).toBe(1);
    expect(differenceRange([[0, 0, null]])).toBe(1);
  });

  it("gives A and B one colour range, from both sets of values", () => {
    const a = [Array.from({ length: 100 }, (_, i) => i / 10)];
    const b = [Array.from({ length: 100 }, (_, i) => 5 + i / 10)];
    const [lo, hi] = sharedRange(a, b, false);
    expect(lo).toBe(0);
    // The 98th percentile of all 200 values, above A's own maximum.
    expect(hi).toBeGreaterThan(9.9);
    expect(hi).toBeLessThanOrEqual(14.9);
    const [slo, shi] = sharedRange([[-2, 1]], [[0.5, 3]], true);
    expect(slo).toBe(-shi);
    expect(sharedRange([[null]], [[null]], false)).toEqual([0, 1]);
  });
});

describe("the conditions at each point", () => {
  it("summarise the point and compare bearings the short way round", () => {
    expect(bearingDifference(359, 1)).toBe(-2);
    expect(bearingDifference(10, 350)).toBe(20);
    expect(widthOver([-2, -1, 0, 1, 2], [0.2, 1.5, 9, -3, 0.1], 1)).toBe(2);
    const xs = Array.from({ length: 201 }, (_, i) => -10 + i * 0.1);
    const xsSurface = Array.from({ length: 201 }, (_, i) => -100 + i);
    const sa = pointSummary(A, info, prepareFrame(A.frame), xs, xsSurface);
    const sb = pointSummary(B, info, prepareFrame(B.frame), xs, xsSurface);
    expect(sa.waterDepthM).toBe(59);
    expect(sa.declinationDeg).toBeCloseTo((Math.atan2(600, 17000) * 180) / Math.PI, 9);
    expect(sa.seabedMaxAngleDeg).toBeGreaterThan(0);
    const rows = conditionRows(sa, sb, 1);
    const heading = rows.find((r) => r.label === "Cable heading");
    expect(heading?.diff).toBeCloseTo(-55, 9);
    expect(rows.find((r) => r.label === "Water depth")?.diff).toBe(25);
  });
});
