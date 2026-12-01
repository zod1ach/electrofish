import { describe, expect, it } from "vitest";
import {
  EARTH_RADIUS_KM,
  capLand,
  landHeight,
  autoLateral,
  autoVertical,
  RELIEF_SPACING_KM,
  clipRange,
  extentKm,
  linearRamp,
  overviewMinDistance,
  routePivotHeight,
  spriteScale,
  srgbToLinear,
  terrainSpacingKm,
  viewLateral,
  gridIndices,
  localFrame,
  niceFloor,
  project,
  ribbonColors,
  ribbonColumnOf,
  ribbonIndices,
  ribbonPositions,
  rightOf,
  routeColumns,
  terrainAt,
  terrainPositions,
  toScene,
  unproject,
  type RouteColumn,
  type TerrainGrid,
} from "@/lib/route-3d-geometry";
import type { RoutePoint } from "@/types/runs";

const frame = localFrame([2, 54, 4, 56]);

describe("local frame", () => {
  it("is centred on the box and scales east–west by cos(latitude)", () => {
    expect(frame.lon0).toBe(3);
    expect(frame.lat0).toBe(55);
    const oneDegree = (EARTH_RADIUS_KM * Math.PI) / 180;
    expect(project(frame, 3, 56).north).toBeCloseTo(oneDegree, 9);
    expect(project(frame, 4, 55).east).toBeCloseTo(oneDegree * Math.cos((55 * Math.PI) / 180), 9);
  });

  it("round-trips through unproject", () => {
    const p = project(frame, 2.37, 55.81);
    const back = unproject(frame, p.east, p.north);
    expect(back.lon).toBeCloseTo(2.37, 12);
    expect(back.lat).toBeCloseTo(55.81, 12);
  });

  it("puts north at -z and height at +y, exaggerated", () => {
    expect(toScene(5, 7, -40, 100)).toEqual([5, -4, -7]);
  });
});

describe("exaggeration", () => {
  it("rounds down to 1, 2, 2.5 or 5 × 10ⁿ", () => {
    expect(niceFloor(487)).toBe(250);
    expect(niceFloor(160)).toBe(100);
    expect(niceFloor(26)).toBe(25);
    expect(niceFloor(0.3)).toBe(1);
  });

  it("makes the relief and the corridor readable at route scale", () => {
    // 650 km of route over 400 m of relief: 8 % of 650 km is 52 km of relief.
    expect(autoVertical(650, 400)).toBe(100);
    // A ±10 m corridor drawn 2 % of 650 km (13 km) wide.
    expect(autoLateral(650, 10)).toBe(500);
    expect(autoLateral(650, 0)).toBe(1);
  });
});

describe("terrain", () => {
  const grid: TerrainGrid = {
    lons: [2, 3, 4],
    lats: [54, 55, 56],
    z: [
      [-10, -20, -30],
      [-40, -50, -60],
      [-70, -80, null],
    ],
  };

  it("indexes two counter-clockwise triangles per cell", () => {
    expect(Array.from(gridIndices(3, 2))).toEqual([0, 1, 3, 1, 4, 3, 1, 2, 4, 2, 5, 4]);
    expect(gridIndices(1, 5).length).toBe(0);
  });

  it("places every node and reads a gap as sea level", () => {
    const p = terrainPositions(frame, grid, 1000);
    expect(p.length).toBe(27);
    expect(p[1]).toBeCloseTo(-10, 9); // (2E, 54N) at -10 m × 1000 = -10 km
    expect(p[8 * 3 + 1]).toBe(0); // the null node
  });

  it("interpolates bilinearly and refuses gaps or points outside", () => {
    expect(terrainAt(grid, 2.5, 54)).toBeCloseTo(-15, 9);
    expect(terrainAt(grid, 2.5, 54.5)).toBeCloseTo(-30, 9);
    expect(terrainAt(grid, 3.5, 55.5)).toBeNull(); // a corner of the cell is a gap
    expect(terrainAt(grid, 1.9, 55)).toBeNull();
    expect(terrainAt(grid, 2, 56)).toBeCloseTo(-70, 9);
  });
});

describe("land heights", () => {
  it("are capped softly and the seabed is untouched", () => {
    expect(landHeight(-300, 100)).toBe(-300);
    expect(landHeight(20, 100)).toBeCloseTo(100 * Math.tanh(0.2), 12);
    expect(landHeight(5000, 100)).toBeLessThanOrEqual(100);
    expect(landHeight(300, 100)).toBeGreaterThan(landHeight(100, 100));
  });

  it("use half the deepest seabed in the grid as the cap", () => {
    const capped = capLand({ lons: [0, 1], lats: [0, 1], z: [[-400, 1000], [null, 10]] });
    expect(capped.z[0][0]).toBe(-400);
    expect(capped.z[0][1]).toBeCloseTo(200 * Math.tanh(5), 9);
    expect(capped.z[1][0]).toBeNull();
    expect(capLand({ lons: [0, 1], lats: [0, 1], z: [[5, 1000], [3, 10]] }).z[0][1]).toBeCloseTo(50 * Math.tanh(20), 9);
  });
});

describe("route and ribbon", () => {
  const point = (distance: number, lat: number): RoutePoint => ({
    lon: 3,
    lat,
    distance_m: distance,
    bearing_deg: 0,
    slope_deg: 0,
    earth_n_nT: 17000,
    earth_e_nT: 700,
    earth_d_nT: 47000,
    elevation_m: -40,
  });
  const points = [point(0, 55), point(10000, 55.09)];

  it("finds the route at each column distance", () => {
    const cols = routeColumns(points, [0, 5000, 10000], frame);
    expect(cols).toHaveLength(3);
    expect(cols[1].lat).toBeCloseTo(55.045, 9);
    expect(cols[1].elevationM).toBe(-40);
    expect(cols[0].north).toBeCloseTo(0, 9);
  });

  it("puts the right-hand side east of a north-bound cable", () => {
    const r = rightOf(0);
    expect(r.east).toBeCloseTo(1, 12);
    expect(r.north).toBeCloseTo(0, 12);
    const east = rightOf(90);
    expect(east.north).toBeCloseTo(-1, 12);
  });

  it("lays the ribbon across the route, exaggerated, at the given height", () => {
    const cols: RouteColumn[] = [
      { distanceM: 0, lon: 3, lat: 55, east: 0, north: 0, headingDeg: 0, elevationM: -40 },
      { distanceM: 1000, lon: 3, lat: 55.01, east: 0, north: 1, headingDeg: 0, elevationM: -40 },
    ];
    const p = ribbonPositions(cols, [-10, 0, 10], 100, 50, () => -40);
    expect(p.length).toBe(2 * 3 * 3);
    // Column 0, offset +10 m × 100 = 1 km east; height -40 m × 50 = -2 km.
    expect(Array.from(p.slice(6, 9))).toEqual([1, -2, -0]);
    // Column 1 sits 1 km north (scene z = -1).
    expect(p[3 * 3 + 2]).toBe(-1);
    expect(ribbonIndices(2, 3).length).toBe(2 * 6);
    expect(ribbonColumnOf(4, 3)).toBe(1);
  });

  it("colours each vertex from the corridor map", () => {
    const ramp = new Uint8ClampedArray([0, 0, 0, 255, 255, 255]); // two steps: black, white
    const z = [
      [0, 10],
      [null, 5],
    ];
    const toT = (v: number) => Math.max(0, Math.min(1, v / 10));
    const colors = ribbonColors(z, [0, 1], toT, linearRamp(ramp), [0.5, 0.5, 0.5]);
    // Column 0: offset 0 → value 0 (black), offset 1 → missing (grey).
    expect(Array.from(colors.slice(0, 6))).toEqual([0, 0, 0, 0.5, 0.5, 0.5]);
    // Column 1: 10 → white; 5 → the second step (t = 0.5).
    expect(Array.from(colors.slice(6, 12))).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it("leaves a value the colour mapping has no place for uncoloured", () => {
    const ramp = new Float32Array([0, 0, 0, 1, 1, 1]);
    const colors = ribbonColors([[-1, 4]], [0, 1], (v) => (v > 0 ? 1 : null), ramp, [0.5, 0.5, 0.5]);
    expect(Array.from(colors)).toEqual([0.5, 0.5, 0.5, 1, 1, 1]);
  });

  it("measures the larger horizontal span", () => {
    expect(extentKm([{ east: 0, north: 0 }, { east: 30, north: -120 }])).toBe(120);
    expect(extentKm([])).toBe(1);
  });
});

describe("terrain triangles", () => {
  it("split each cell along the diagonal whose ends differ least", () => {
    // One cell: a (0) and e (3) at the same height, b (1) and d (2) far apart.
    const across = Array.from(gridIndices(2, 2, [0, -50, 40, 0]));
    expect(across).toEqual([0, 1, 3, 0, 3, 2]);
    const along = Array.from(gridIndices(2, 2, [0, 5, 5, 80]));
    expect(along).toEqual([0, 1, 2, 1, 3, 2]);
  });

  it("measure the grid's node spacing", () => {
    const grid: TerrainGrid = { lons: [2, 3, 4], lats: [54, 56], z: [[0, 0, 0], [0, 0, 0]] };
    const oneDegree = (EARTH_RADIUS_KM * Math.PI) / 180;
    expect(terrainSpacingKm(frame, grid)).toBeCloseTo(2 * oneDegree, 6);
  });
});

describe("colour in linear light", () => {
  it("converts sRGB the way the display decodes it", () => {
    expect(srgbToLinear(0)).toBe(0);
    expect(srgbToLinear(1)).toBeCloseTo(1, 12);
    expect(srgbToLinear(0.5)).toBeCloseTo(0.214, 3);
    expect(Array.from(linearRamp(new Uint8ClampedArray([0, 128, 255])))[2]).toBeCloseTo(1, 12);
  });
});

describe("camera", () => {
  it("sizes a marker in pixels whatever the zoom", () => {
    expect(spriteScale(14, 424, 40)).toBeCloseTo(0.024, 3);
    expect(spriteScale(14, 848, 40)).toBeCloseTo(0.012, 3);
  });

  it("keeps the whole box between the clipping planes", () => {
    const box = { min: [-10, -1, -10] as [number, number, number], max: [10, 1, 10] as [number, number, number] };
    const outside = clipRange([0, 50, 0], [0, 0, 0], box);
    expect(outside.near).toBeLessThan(49);
    expect(outside.far).toBeGreaterThanOrEqual(Math.hypot(10, 51, 10));
    const inside = clipRange([0, 0.5, 5], [0, 0, 0], box);
    expect(inside.near).toBeLessThan(0.5);
    expect(inside.far / inside.near).toBeLessThanOrEqual(1e5 + 1e-6);
  });

  it("stops the overview where the seabed data stops holding detail", () => {
    expect(overviewMinDistance(3.2, 650)).toBeCloseTo(19.2, 6);
    expect(overviewMinDistance(0.5, 20)).toBeCloseTo(6 * RELIEF_SPACING_KM, 6);
    expect(overviewMinDistance(1, 5000)).toBe(50);
  });

  it("narrows the corridor's exaggeration as the camera comes closer", () => {
    const far = viewLateral(750, 40, 650, 10);
    const near = viewLateral(20, 40, 650, 10);
    expect(far).toBe(500);
    expect(near).toBeLessThan(far);
    expect(near).toBe(25);
    expect(viewLateral(0.001, 40, 650, 10)).toBe(1);
  });

  it("orbits the route about its median seabed, never above the sea", () => {
    expect(routePivotHeight([{ elevationM: -80 }, { elevationM: -20 }, { elevationM: -40 }])).toBe(-40);
    expect(routePivotHeight([{ elevationM: 30 }, { elevationM: 10 }])).toBe(0);
    expect(routePivotHeight([{ elevationM: null }])).toBe(0);
  });
});
