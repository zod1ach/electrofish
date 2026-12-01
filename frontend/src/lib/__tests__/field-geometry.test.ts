/**
 * `lib/field-geometry.ts` must agree with the backend's
 * `field_analysis.field_cable_geometry` (both mirror main_code_field_plots.m).
 * The reference numbers below are the backend's output for the four MATLAB
 * example locations.
 */

import { describe, expect, it } from "vitest";

import { fieldGeometry } from "@/lib/field-geometry";

describe("fieldGeometry", () => {
  it("Northern Norway: the MATLAB cable runs along the horizontal field", () => {
    const g = fieldGeometry(9578, 2588, 53601, 15.119, 0)!;
    expect(g.declinationDeg).toBeCloseTo(15.12, 2);
    expect(g.inclinationDeg).toBeCloseTo(79.513, 3);
    expect(g.acuteHorizontalAngleDeg).toBeLessThan(0.01);
    expect(g.angle3dDeg!).toBeCloseTo(79.513, 3);
    expect(g.parallelNT).toBeCloseTo(9921.483, 2);
    expect(g.verticalNT).toBeCloseTo(53601, 6);
  });

  it("resolves the field in the cable frame consistently", () => {
    for (const [bn, be, bd, angle, slope] of [
      [19456, 530, 45119, 1.559, 0],
      [20313, 5089, -56555, 14.064, 0],
      [41417, -393, 3011, -0.544, 0],
      [20000, 3000, 45000, 60, 5],
    ]) {
      const g = fieldGeometry(bn, be, bd, angle, slope)!;
      const resolved = Math.hypot(g.parallelNT, g.perpendicularNT, g.verticalNT);
      expect(resolved).toBeCloseTo(g.fieldTotalNT, 6);
    }
  });

  it("a cable across the field is at 90° in plan", () => {
    const g = fieldGeometry(20000, 0, 40000, 90, 0)!;
    expect(g.horizontalAngleDeg).toBeCloseTo(-90, 9);
    expect(g.acuteHorizontalAngleDeg).toBeCloseTo(90, 9);
    expect(g.angle3dDeg!).toBeCloseTo(90, 9);
  });

  it("folds an antiparallel cable to 0° between the lines", () => {
    const g = fieldGeometry(20000, 0, 0, 180, 0)!;
    expect(Math.abs(g.horizontalAngleDeg)).toBeCloseTo(180, 9);
    expect(g.acuteHorizontalAngleDeg).toBeCloseTo(0, 9);
  });

  it("returns null for missing inputs", () => {
    expect(fieldGeometry(NaN, 0, 0, 0, 0)).toBeNull();
  });
});
