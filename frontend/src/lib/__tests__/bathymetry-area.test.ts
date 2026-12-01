import { describe, expect, it } from "vitest";
import { MAX_SPAN_DEG, boundProblems, boxAround } from "@/lib/bathymetry-area";

const area = (lon0: string, lon1: string, lat0: string, lat1: string) => ({ lon0, lon1, lat0, lat1 });

describe("boundProblems", () => {
  it("accepts an ordered box", () => {
    expect(boundProblems(area("1.5", "6.8", "52.5", "58.4"))).toEqual({});
  });

  it("says nothing about blanks or a lone minus sign while typing", () => {
    expect(boundProblems(area("", "-", "52", ""))).toEqual({});
  });

  it("flags text, a reversed box, latitudes past the poles and oversized boxes", () => {
    expect(boundProblems(area("x", "5", "50", "55")).lon0).toBe("Enter a number");
    expect(boundProblems(area("5", "1", "50", "55")).lon1).toMatch(/greater than the min longitude/);
    expect(boundProblems(area("1", "5", "55", "50")).lat1).toMatch(/greater than the min latitude/);
    expect(boundProblems(area("1", "5", "-91", "50")).lat0).toMatch(/-90/);
    expect(boundProblems(area("0", String(MAX_SPAN_DEG + 1), "0", "10")).lon1).toMatch(/wide/);
  });
});

describe("boxAround", () => {
  it("pads a route by a tenth of its size", () => {
    const box = boxAround([
      [1.75, 52.95],
      [6.6, 58.1],
    ])!;
    expect(Number(box.lon0)).toBeCloseTo(1.75 - 0.485, 3);
    expect(Number(box.lon1)).toBeCloseTo(6.6 + 0.485, 3);
    expect(Number(box.lat0)).toBeCloseTo(52.95 - 0.515, 3);
    expect(Number(box.lat1)).toBeCloseTo(58.1 + 0.515, 3);
  });

  it("pads a short route by at least 0.2° and stays inside the poles", () => {
    const box = boxAround([
      [10, 89.95],
      [10.01, 89.96],
    ])!;
    expect(Number(box.lon0)).toBeCloseTo(9.8, 6);
    expect(Number(box.lat1)).toBe(90);
  });

  it("needs two points", () => {
    expect(boxAround([[1, 2]])).toBeNull();
    expect(boxAround([[NaN, 2], [1, 2]])).toBeNull();
  });
});
