/**
 * The route explorer's extras: the heading rose at a point, the installation
 * stretches option, and the summary and sample CSVs.
 */

import { describe, expect, it } from "vitest";
import {
  overlappingRows,
  parseCoverSegments,
  segmentProblem,
  serialiseCoverSegments,
} from "@/lib/cover-segments";
import { prepareFrame, quantityAt, type Conductor, type RouteFrame } from "@/lib/route-field";
import { headingRose, roseBearings, rosePlot, thetaOf } from "@/lib/route-heading-rose";
import { samplesCsv, summaryCsv } from "@/lib/route-summary-csv";
import type { RoutePoint, RouteSummaryRow } from "@/types/runs";

const MONOPOLE: Conductor[] = [[0, 0, 1, 0.06]];
const FRAME: RouteFrame = { bearingDeg: 30, slopeDeg: 0, earthN: 17000, earthE: 600, earthD: 47000 };

describe("the heading rose", () => {
  const rose = headingRose(
    MONOPOLE,
    1000,
    FRAME,
    [
      { label: "Seabed: direction change", y: 1, halfWidth: 20, quantity: "angle", color: "#fff" },
      { label: "Sea surface: compass deviation", y: 41, halfWidth: 200, quantity: "deviation", color: "#fff" },
    ],
    5,
    81,
  );

  it("tries every bearing in 5° steps", () => {
    expect(roseBearings(5)).toHaveLength(72);
    expect(rose.bearings[0]).toBe(0);
    expect(rose.bearings[71]).toBe(355);
  });

  it("is the largest value across the line at each bearing", () => {
    const i = rose.bearings.indexOf(30);
    const frame = prepareFrame(FRAME);
    let top = 0;
    for (let k = 0; k < 81; k++) {
      const x = -200 + (400 * k) / 80;
      top = Math.max(top, Math.abs(quantityAt(MONOPOLE, 1000, frame, x, 41, "deviation")));
    }
    expect(rose.curves[1].values[i]).toBeCloseTo(top, 9);
  });

  it("finds a worst heading near the horizontal field's and a least one across it", () => {
    // The horizontal field points 2° east of north here: a cable along it
    // turns the compass most at the surface.
    const surface = rose.curves[1];
    const offNorth = (b: number) => Math.min(Math.abs(((b % 180) + 180) % 180), 180 - Math.abs(((b % 180) + 180) % 180));
    expect(offNorth(surface.worst!.bearing)).toBeLessThan(offNorth(surface.best!.bearing));
    expect(surface.worst!.value).toBeGreaterThan(surface.best!.value);
  });

  it("draws as a closed compass rose with the route's heading as a spoke", () => {
    const plot = rosePlot(rose, 30, "#fff");
    expect(plot.angle_axis).toBe("bearing");
    const [seabed] = plot.polarSeries!;
    expect(seabed.theta).toHaveLength(73);
    expect(seabed.theta[0]).toBe(seabed.theta[72]);
    expect(thetaOf(0)).toBe(90); // north is up
    expect(thetaOf(90)).toBe(0); // east is to the right
    const spoke = plot.polarSeries!.find((s) => s.label === "Route heading");
    expect(spoke?.theta).toEqual([60, 60]);
  });
});

describe("installation stretches", () => {
  it("round-trip through the stored text", () => {
    const rows = parseCoverSegments("0, 2.5, buried, 1.5\n2.5, 4, Surface-laid\n4, 6, rock, 1.2");
    expect(rows).toEqual([
      { fromKm: "0", toKm: "2.5", kind: "buried", depthM: "1.5" },
      { fromKm: "2.5", toKm: "4", kind: "surface", depthM: "" },
      { fromKm: "4", toKm: "6", kind: "berm", depthM: "1.2" },
    ]);
    expect(serialiseCoverSegments(rows)).toBe("0, 2.5, buried, 1.5\n2.5, 4, surface\n4, 6, berm, 1.2");
    expect(parseCoverSegments("")).toEqual([]);
  });

  it("say what is wrong with a row", () => {
    expect(segmentProblem({ fromKm: "3", toKm: "2", kind: "surface", depthM: "" })).toMatch(/further along/);
    expect(segmentProblem({ fromKm: "0", toKm: "2", kind: "buried", depthM: "" })).toMatch(/burial depth/);
    expect(segmentProblem({ fromKm: "0", toKm: "2", kind: "berm", depthM: "0" })).toMatch(/rock berm height/);
    expect(segmentProblem({ fromKm: "0", toKm: "2", kind: "surface", depthM: "" })).toBeNull();
  });

  it("flag a stretch that overlaps an earlier one", () => {
    const rows = parseCoverSegments("0, 5, buried, 1\n4, 6, surface\n6, 8, berm, 1");
    expect(overlappingRows(rows)).toEqual([1]);
  });
});

describe("the summary and sample CSVs", () => {
  const rows: RouteSummaryRow[] = [
    {
      from_km: 0, to_km: 1, samples: 11, disturbed_m: 1000, width_mean_m: 80, width_max_m: 90, area_m2: 80000,
      seabed_max_angle_deg: 12, seabed_max_anomaly_nT: 300, installation: "buried",
    },
    {
      from_km: 1, to_km: 1.5, samples: 6, disturbed_m: 250, width_mean_m: null, width_max_m: 70, area_m2: 17500,
      seabed_max_angle_deg: 9, seabed_max_anomaly_nT: 210, installation: "buried, berm",
    },
  ];

  it("writes only the columns the run has, with their units", () => {
    const [header, first, second] = summaryCsv(rows).split("\n");
    expect(header).toBe(
      "From (km),To (km),Samples,Disturbed length (m),Mean width (m),Widest (m),Disturbed area (m²),Direction change (°),Seabed |ΔF| (nT),Installation",
    );
    expect(first).toBe("0,1,11,1000,80,90,80000,12,300,buried");
    expect(second).toBe('1,1.5,6,250,,70,17500,9,210,"buried, berm"');
  });

  it("names every sample column and leaves out columns no sample has", () => {
    const points = [
      { lon: 2, lat: 55, distance_m: 0, seabed_width_m: 80, cover_kind: "buried" },
      { lon: 2, lat: 55.01, distance_m: 1100, seabed_width_m: 70, cover_kind: "berm" },
    ] as RoutePoint[];
    const [header, row] = samplesCsv(points).split("\n");
    expect(header).toBe("Distance along route (m),Longitude (°),Latitude (°),Installation,Disturbed seabed width (m)");
    expect(row).toBe("0,2,55,buried,80");
  });
});
