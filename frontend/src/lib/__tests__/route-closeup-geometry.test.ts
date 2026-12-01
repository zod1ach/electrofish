/**
 * The true-scale close-up's geometry: the cross-section face built from the
 * polar mesh, its colours, the levels behind it, and sizes on screen.
 */

import { describe, expect, it } from "vitest";
import {
  cameraPreset,
  closeUpBox,
  cylinderScale,
  disturbedBand,
  faceUVs,
  metresPerPixel,
  niceLength,
  northInCloseUp,
  polarFaceMesh,
  profileAcross,
  sheetSamples,
} from "@/lib/route-closeup-geometry";
import { prepareFrame, quantityAt, type Conductor } from "@/lib/route-field";

const spec = { center: [0, 0] as [number, number], r: [1, 2, 3], theta: [0, 90, 180, 270] };
const full = (): (number | null)[][] => spec.theta.map(() => spec.r.map(() => 1));
const wide = { x0: -5, x1: 5, y0: -5, y1: 5 };

describe("the cross-section face", () => {
  it("draws two triangles for every cell with four valued corners, round the seam too", () => {
    const { positions, index } = polarFaceMesh(spec, full(), wide);
    expect(positions.length).toBe(4 * 3 * 3);
    // 4 spokes (the last joins the first) × 2 ring gaps = 8 cells.
    expect(index.length).toBe(8 * 6);
  });

  it("leaves out every cell that touches a node without a value", () => {
    const z = full();
    z[1][1] = null;
    expect(polarFaceMesh(spec, z, wide).index.length).toBe(4 * 6);
  });

  it("places the nodes on their rings and spokes", () => {
    const { positions } = polarFaceMesh(spec, full(), wide);
    // Spoke 1 (90°), ring 2 (r = 3): straight up.
    const k = (1 * 3 + 2) * 3;
    expect(positions[k]).toBeCloseTo(0, 6);
    expect(positions[k + 1]).toBeCloseTo(3, 6);
    expect(positions[k + 2]).toBe(0);
  });

  it("skips cells wholly beyond an edge of the window", () => {
    // Keep x ≥ 0.5: the cells between the 90°, 180° and 270° spokes lie wholly to the left.
    const { index } = polarFaceMesh(spec, full(), { x0: 0.5, x1: 5, y0: -5, y1: 5 });
    expect(index.length).toBe(4 * 6);
  });

  it("gives each node the centre of the colour texel the 2D map would use", () => {
    const z = [[0, 0.5, 1, null]];
    const uv = faceUVs(z, (v) => v, 4);
    expect(Array.from(uv)).toEqual([0.125, 0.5, 0.625, 0.5, 0.875, 0.5, 0.125, 0.5]);
  });
});

describe("the levels behind the face", () => {
  const layout: Conductor[] = [
    [-0.06, 0, 1, 0.06],
    [0.06, 0, -1, 0.06],
  ];
  const frame = prepareFrame({ bearingDeg: 40, slopeDeg: 1.5, earthN: 17000, earthE: 900, earthD: 47000 });

  it("samples the width evenly and closely near each conductor", () => {
    const xs = sheetSamples(layout, -10, 10, 200);
    expect(xs[0]).toBe(-10);
    expect(xs[xs.length - 1]).toBe(10);
    expect(xs.every((x, i) => i === 0 || x > xs[i - 1])).toBe(true);
    const near = xs.filter((x) => Math.abs(x) < 0.5).length;
    expect(near).toBeGreaterThan(40);
  });

  it("evaluates the same field as the cross-section", () => {
    const xs = [-3, -0.4, 0.3, 2];
    for (const quantity of ["angle", "strength", "deviation", "cable"] as const) {
      const values = profileAcross(layout, 1000, frame, quantity, 1, xs);
      values.forEach((v, i) => expect(v).toBeCloseTo(quantityAt(layout, 1000, frame, xs[i], 1, quantity), 12));
    }
    // Through a conductor: no value.
    expect(profileAcross(layout, 1000, frame, "angle", 0, [0.06])[0]).toBeNull();
  });

  it("marks the width disturbed past the threshold, either sign", () => {
    const xs = [-2, -1, 0, 1, 2];
    const inside = { clippedFrom: false, clippedTo: false };
    expect(disturbedBand(xs, [0.1, 1.5, 9, 2, 0.4], 1)).toEqual({ from: -1, to: 1, ...inside });
    expect(disturbedBand(xs, [0.1, -1.5, null, -2, 0.4], 1)).toEqual({ from: -1, to: 1, ...inside });
    expect(disturbedBand(xs, [0.1, 0.2, 0.3, 0.2, 0.1], 1)).toBeNull();
  });

  it("says when the band runs out of the samples, so its width is not known", () => {
    const xs = [-2, -1, 0, 1, 2];
    expect(disturbedBand(xs, [3, 1.5, 9, 2, 0.4], 1)).toEqual({ from: -2, to: 1, clippedFrom: true, clippedTo: false });
    expect(disturbedBand(xs, [3, 3, 9, 3, 3], 1)).toEqual({ from: -2, to: 2, clippedFrom: true, clippedTo: true });
  });
});

describe("sizes and directions on screen", () => {
  it("measures metres per pixel and picks a round scale-bar length", () => {
    expect(metresPerPixel(10, 90, 200)).toBeCloseTo(0.1, 9);
    expect(niceLength(0.2)).toBe(0.2);
    expect(niceLength(37)).toBe(20);
    expect(niceLength(0.0034)).toBe(0.002);
    expect(niceLength(0)).toBe(0);
  });

  it("thickens a cable only when it would be thinner than the minimum on screen", () => {
    expect(cylinderScale(0.06, 1, 35, 400, 3)).toBe(1);
    const k = cylinderScale(0.06, 2000, 35, 400, 3);
    expect(k).toBeGreaterThan(1);
    expect((2 * 0.06 * k) / metresPerPixel(2000, 35, 400)).toBeCloseTo(3, 9);
  });

  it("points north whichever way the route runs", () => {
    const [x0, z0] = northInCloseUp(0);
    expect(x0).toBeCloseTo(0, 12);
    expect(z0).toBeCloseTo(-1, 12);
    const [x90, z90] = northInCloseUp(90);
    expect(x90).toBeCloseTo(-1, 12);
    expect(z90).toBeCloseTo(0, 12);
  });

  it("frames the cross-section face on and the whole cutaway obliquely", () => {
    const box = closeUpBox({ x0: -10, x1: 10, y0: -5, y1: 7 });
    expect(box.depth).toBe(20);
    const face = cameraPreset(box, "face", 35, 1.3);
    expect(face.target).toEqual([0, 1, 0]);
    expect(face.position[0]).toBe(0);
    // The window's width fills the view: half-width / distance = tan(fov/2) × aspect.
    const half = Math.tan((35 * Math.PI) / 360);
    expect(face.position[2]).toBeCloseTo((10 / (half * 1.3)) * 1.06, 6);
    const oblique = cameraPreset(box, "oblique", 35, 1.3);
    expect(oblique.target).toEqual([0, 1, -10]);
    expect(oblique.position[0]).toBeGreaterThan(0);
    expect(oblique.position[1]).toBeGreaterThan(1);
    expect(oblique.position[2]).toBeGreaterThan(0);
  });
});
