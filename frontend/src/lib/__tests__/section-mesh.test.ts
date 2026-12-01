/**
 * The browser's copy of the backend's graded polar mesh (`calculations/mesh.py`)
 * and of the nodes a DC map leaves out (`api/dc_bipole.py`), against values
 * the backend wrote (`backend/tools/make_route_field_fixture.py`).
 */

import { describe, expect, it } from "vitest";
import raw from "./fixtures/route-field-parity.json?raw";
import {
  DC_MESH_PRESETS,
  dcMesh,
  gradedRadii,
  growMask,
  hiddenNodes,
  meshNodes,
  type MeshConductor,
  type MeshPresetName,
} from "@/lib/section-mesh";

interface MeshCase {
  layout_name: string;
  layout: MeshConductor[];
  preset: MeshPresetName;
  window: [number, number, number, number];
  cx: number;
  cy: number;
  r: number[];
  n_theta: number;
  hidden: number;
  hidden_per_spoke: number[];
}

const { meshes } = JSON.parse(raw) as { meshes: MeshCase[] };

describe("dcMesh matches the backend's dc_mesh", () => {
  it("has a case for every layout", () => {
    expect(new Set(meshes.map((m) => m.layout_name))).toEqual(
      new Set(["bipole", "bipole_two_circuits", "monopole", "monopole_return"]),
    );
  });

  for (const m of meshes) {
    it(`${m.layout_name}, ${m.preset}: the same rings, spokes and hidden nodes`, () => {
      const [x0, x1, y0, y1] = m.window;
      const w = { x0, x1, y0, y1 };
      const mesh = dcMesh(m.layout, w, m.preset);
      expect(mesh.cx).toBeCloseTo(m.cx, 12);
      expect(mesh.cy).toBeCloseTo(m.cy, 12);
      expect(mesh.nth).toBe(m.n_theta);
      expect(mesh.r).toHaveLength(m.r.length);
      mesh.r.forEach((v, i) => expect(Math.abs(v - m.r[i])).toBeLessThanOrEqual(1e-12 * Math.max(1, m.r[i])));

      const hidden = hiddenNodes(mesh, meshNodes(mesh), m.layout, w);
      const perSpoke = Array.from({ length: mesh.nth }, (_, j) =>
        hidden.subarray(j * mesh.nr, (j + 1) * mesh.nr).reduce((a, b) => a + b, 0),
      );
      expect(perSpoke).toEqual(m.hidden_per_spoke);
    });
  }
});

describe("gradedRadii", () => {
  it("is finest at a target and grows away from it, never past the cap", () => {
    const r = gradedRadii(0, 1, [0.1], 1e-3, 1.05, 0.02);
    const steps = r.slice(1).map((v, i) => v - r[i]);
    const nearest = r.findIndex((v) => v >= 0.1);
    expect(r[0]).toBe(0);
    expect(r[r.length - 1]).toBe(1);
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(1e-3 - 1e-15);
    expect(steps[nearest]).toBeLessThan(1.5e-3);
    expect(Math.max(...steps.slice(0, -1))).toBeLessThanOrEqual(0.02 + 1e-15);
  });

  it("rejects an empty range", () => {
    expect(() => gradedRadii(1, 1, [1], 1e-3, 1.05, 0.1)).toThrow();
  });
});

describe("growMask", () => {
  it("adds every neighbour, wrapping round the spokes but not past the rings", () => {
    const nr = 4;
    const nth = 5;
    const mask = new Uint8Array(nr * nth);
    mask[0 * nr + 0] = 1; // spoke 0, ring 0
    const grown = growMask(mask, nr, nth);
    const on = [...grown.keys()].filter((k) => grown[k]).map((k) => [Math.floor(k / nr), k % nr]);
    expect(on).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
      [4, 0],
      [4, 1],
    ]);
  });
});

describe("mesh presets", () => {
  it("get finer from standard to ultra", () => {
    const { standard, fine, ultra } = DC_MESH_PRESETS;
    expect(fine.h0).toBeLessThan(standard.h0);
    expect(ultra.h0).toBeLessThan(fine.h0);
    expect(fine.nTheta).toBeGreaterThan(standard.nTheta);
    expect(ultra.nTheta).toBeGreaterThan(fine.nTheta);
  });
});
