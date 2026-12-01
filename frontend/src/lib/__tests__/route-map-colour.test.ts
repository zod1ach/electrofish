import { describe, expect, it } from "vitest";
import * as d3 from "d3";
import { chosenRange, parseRangeEnd, routeRamp, scalePosition } from "@/lib/route-map-colour";

describe("the route map's colour scale", () => {
  it("leaves out the darkest fifth of a one-sided palette", () => {
    expect(routeRamp("viridis", 0)).toBe(d3.interpolateViridis(0.2));
    expect(routeRamp("viridis", 1)).toBe(d3.interpolateViridis(1));
    expect(routeRamp("plasma", 0.5)).toBe(d3.interpolatePlasma(0.6));
  });

  it("uses the whole of a two-sided palette", () => {
    expect(routeRamp("RdBu_r", 0)).toBe(d3.interpolateRdBu(1));
    expect(routeRamp("RdBu_r", 1)).toBe(d3.interpolateRdBu(0));
  });

  it("falls back to viridis for a palette it does not know", () => {
    expect(routeRamp("nope", 1)).toBe(d3.interpolateViridis(1));
  });

  it("holds values beyond the range at its ends", () => {
    expect(scalePosition(5, 0, 10)).toBe(0.5);
    expect(scalePosition(-3, 0, 10)).toBe(0);
    expect(scalePosition(30, 0, 10)).toBe(1);
    expect(scalePosition(4, 4, 4)).toBe(0.5);
  });

  it("reads a typed range end, and a blank as automatic", () => {
    expect(parseRangeEnd(" 46.65 ")).toBe(46.65);
    expect(parseRangeEnd("−2")).toBe(-2);
    expect(parseRangeEnd("")).toBeNull();
    expect(parseRangeEnd("abc")).toBeNull();
  });

  it("uses the typed ends, else the data's, and refuses a reversed range", () => {
    expect(chosenRange([1, 9], null, null)).toEqual([1, 9]);
    expect(chosenRange([1, 9], 2, null)).toEqual([2, 9]);
    expect(chosenRange([1, 9], null, 5)).toEqual([1, 5]);
    expect(chosenRange([1, 9], 6, 5)).toBeNull();
    expect(chosenRange([4, 4], null, null)).toEqual([4, 4]);
  });
});
