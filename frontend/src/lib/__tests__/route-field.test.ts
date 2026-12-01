import { describe, expect, it } from "vitest";
import raw from "./fixtures/route-field-parity.json?raw";
import {
  prepareFrame,
  quantityAt,
  routeAt,
  sectionField,
  sectionValues,
  type Conductor,
  type RouteQuantity,
} from "@/lib/route-field";
import type { RoutePoint } from "@/types/runs";

interface FixtureCase {
  layout_name: string;
  layout: Conductor[];
  current_A: number;
  bearing_deg: number;
  slope_deg: number;
  earth_ned_nT: [number, number, number];
  x: number[];
  y: number[];
  angle: (number | null)[];
  strength: (number | null)[];
  deviation: (number | null)[];
  cable_nT: (number | null)[];
  anomaly: (number | null)[];
}

const { cases } = JSON.parse(raw) as { cases: FixtureCase[] };

const COLUMNS: [RouteQuantity, keyof FixtureCase, number][] = [
  // acos near 0 turns rounding into ~1e-8 rad, so angles compare absolutely.
  ["angle", "angle", 1e-6],
  ["strength", "strength", 1e-12],
  ["deviation", "deviation", 1e-9],
  ["cable", "cable_nT", 1e-9],
  // A difference of two ~50,000 nT magnitudes.
  ["anomaly", "anomaly", 1e-6],
];

describe("route field matches the backend's section_values", () => {
  it("has cases for every layout", () => {
    expect(new Set(cases.map((c) => c.layout_name))).toEqual(
      new Set(["bipole", "bipole_two_circuits", "monopole", "monopole_return"]),
    );
  });

  for (const c of cases) {
    it(`${c.layout_name}, ${c.current_A} A, heading ${c.bearing_deg}°, slope ${c.slope_deg}°`, () => {
      const frame = prepareFrame({
        bearingDeg: c.bearing_deg,
        slopeDeg: c.slope_deg,
        earthN: c.earth_ned_nT[0],
        earthE: c.earth_ned_nT[1],
        earthD: c.earth_ned_nT[2],
      });
      let compared = 0;
      for (const [quantity, key, atol] of COLUMNS) {
        const expected = c[key] as (number | null)[];
        c.x.forEach((x, i) => {
          const got = quantityAt(c.layout, c.current_A, frame, x, c.y[i], quantity);
          const want = expected[i];
          if (want === null) {
            expect(Number.isNaN(got), `${quantity} at (${x}, ${c.y[i]})`).toBe(true);
            return;
          }
          compared += 1;
          expect(Math.abs(got - want), `${quantity} at (${x}, ${c.y[i]})`).toBeLessThanOrEqual(
            atol + 1e-9 * Math.abs(want),
          );
        });
      }
      expect(compared).toBeGreaterThan(50);
    });
  }
});

describe("a cross-section on the graded mesh", () => {
  const layout: Conductor[] = [[0, 0, 1, 0.1]];
  const window = { x0: -1, x1: 1, y0: -1, y1: 1 };
  const frame = prepareFrame({ bearingDeg: 30, slopeDeg: 2, earthN: 20000, earthE: 1500, earthD: 45000 });
  const field = sectionField(layout, 1000, window);
  const { mesh } = field;

  it("is on a polar mesh about the conductor, finest at its surface", () => {
    expect(mesh.cx).toBe(0);
    expect(mesh.cy).toBe(0);
    const steps = mesh.r.slice(1).map((v, i) => v - mesh.r[i]);
    const atSurface = mesh.r.findIndex((v) => v >= 0.1);
    expect(steps[atSurface]).toBeLessThan(1e-3);
    expect(steps[steps.length - 2]).toBeGreaterThan(5e-3);
    expect(mesh.r[mesh.nr - 1]).toBeGreaterThanOrEqual(Math.SQRT2 - 1e-12);
  });

  it("matches the point formula at every node it shows", () => {
    const z = sectionValues(field, frame, "angle");
    expect(z).toHaveLength(mesh.nth);
    let shown = 0;
    for (let j = 0; j < mesh.nth; j += 37) {
      for (let i = 0; i < mesh.nr; i++) {
        const v = z[j][i];
        if (v === null) continue;
        const x = mesh.r[i] * Math.cos(mesh.theta[j]);
        const y = mesh.r[i] * Math.sin(mesh.theta[j]);
        if (Math.hypot(x, y) < 0.1) continue; // the node of margin inside the conductor
        shown += 1;
        expect(Math.abs(v - quantityAt(layout, 1000, frame, x, y, "angle"))).toBeLessThan(1e-9);
      }
    }
    expect(shown).toBeGreaterThan(500);
  });

  it("keeps one node of margin inside the conductor and leaves the rest out", () => {
    const z = sectionValues(field, frame, "cable");
    const inside = mesh.r.map((v, i) => [v, i] as const).filter(([v]) => v < 0.1);
    const last = inside[inside.length - 1][1];
    expect(z[0][last]).not.toBeNull();
    expect(z[0][last - 1]).toBeNull();
    expect(z[0][0]).toBeNull();
    // 1 m from a 1000 A line current: µ0 I / 2π r = 200 µT = 200,000 nT.
    const atOne = mesh.r.findIndex((v) => Math.abs(v - 1) < 0.02);
    expect(z[0][atOne]).toBeCloseTo(200000 / mesh.r[atOne], 3);
  });

  it("leaves out nodes more than one node beyond the window", () => {
    const z = sectionValues(field, frame, "cable");
    const corner = Math.round(mesh.nth / 8); // 45°, towards the window's corner
    const beyond = mesh.r.findIndex((v) => v * Math.cos(mesh.theta[corner]) > 1);
    expect(z[corner][beyond]).not.toBeNull();
    expect(z[corner][beyond + 2] ?? null).toBeNull();
    // Straight along +x the window edge is at r = 1; the mesh reaches the corner.
    expect(z[0][mesh.nr - 1]).toBeNull();
  });
});

describe("routeAt", () => {
  const point = (distance: number, bearing: number, extra: Partial<RoutePoint> = {}): RoutePoint => ({
    lon: distance / 1000,
    lat: 55,
    distance_m: distance,
    bearing_deg: bearing,
    slope_deg: 0,
    earth_n_nT: 17000 + distance / 100,
    earth_e_nT: 700,
    earth_d_nT: 47000,
    ...extra,
  });

  it("interpolates between the samples either side", () => {
    const at = routeAt([point(0, 10), point(1000, 20), point(2000, 30)], 1500)!;
    expect(at.frame.bearingDeg).toBeCloseTo(25, 9);
    expect(at.frame.earthN).toBeCloseTo(17015, 9);
    expect(at.lon).toBeCloseTo(1.5, 9);
  });

  it("turns the short way round through north", () => {
    const at = routeAt([point(0, 350), point(1000, 10)], 500)!;
    expect(at.frame.bearingDeg).toBeCloseTo(0, 9);
  });

  it("clamps to the ends of the route and names the nearest sample", () => {
    const points = [point(0, 10), point(1000, 20), point(2000, 30)];
    expect(routeAt(points, -50)!.distanceM).toBe(0);
    expect(routeAt(points, 9e9)!.distanceM).toBe(2000);
    expect(routeAt(points, 1400)!.nearest).toBe(1);
    expect(routeAt(points, 1600)!.nearest).toBe(2);
  });

  it("keeps the depth of the nearer sample where one side has none (land)", () => {
    const points = [point(0, 0, { surface_height_m: 41 }), point(1000, 0)];
    expect(routeAt(points, 200)!.surfaceHeightM).toBe(41);
    expect(routeAt(points, 800)!.surfaceHeightM).toBeNull();
  });

  it("is null without usable samples", () => {
    expect(routeAt([], 0)).toBeNull();
    expect(routeAt([{ lon: 0, lat: 0 }], 0)).toBeNull();
  });
});
