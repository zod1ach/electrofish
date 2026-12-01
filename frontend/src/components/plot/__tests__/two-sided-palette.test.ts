/**
 * Two-sided palettes: relief (sea and land) and the reversed diverging maps.
 *
 * Their middle stands for a value — sea level, or zero on a signed map — so
 * each side of that value fills its own half of the palette whatever the
 * range, and a range on one side only uses that side's half.
 */

import * as d3 from "d3";
import { describe, expect, it } from "vitest";

import {
  BELOW_MID,
  colorKey,
  colorSettings,
  colorbarScale,
  colorbarStops,
  rampIndex,
  valueToT,
} from "@/components/plot/color";
import { INTERP, TWO_SIDED } from "@/components/plot/theme";
import { makeInitialView } from "@/components/plot/view-reducer";
import type { PlotData, ViewState } from "@/components/plot/types";

const view = (extra: Partial<ViewState> = {}): ViewState => ({
  ...makeInitialView({ x: [0, 1], y: [0, 1], r: [0, 1] }),
  ...extra,
});

const map = (zmin: number, zmax: number, colorscale: string, zmid?: number): PlotData => ({
  type: "heatmap",
  title: "map",
  xlabel: "x",
  ylabel: "y",
  zlabel: "elevation (m)",
  x: [0, 1],
  y: [0, 1],
  z: [
    [zmin, zmax],
    [zmin, zmax],
  ],
  zmin,
  zmax,
  colorscale,
  ...(zmid !== undefined ? { zmid } : {}),
});

const lightness = (t: number, name = "relief") => d3.lab(INTERP[name](t)).l;

describe("the relief palette", () => {
  it("runs dark to light on each side of sea level, with a step at the coast", () => {
    for (let t = 0; t < 0.49; t += 0.05) expect(lightness(t + 0.05)).toBeGreaterThan(lightness(t));
    for (let t = 0.5; t < 0.95; t += 0.05) expect(lightness(t + 0.05)).toBeGreaterThan(lightness(t));
    // The shallowest sea is much lighter than the lowest land: the coastline shows.
    expect(lightness(0.4999) - lightness(0.5)).toBeGreaterThan(30);
    const sea = d3.rgb(INTERP.relief(0.3));
    const land = d3.rgb(INTERP.relief(0.6));
    expect(sea.b).toBeGreaterThan(sea.r);
    expect(land.g).toBeGreaterThan(land.b);
  });

  it("is two-sided, as are the reversed diverging maps", () => {
    expect([...TWO_SIDED].sort()).toEqual(["RdBu_r", "RdYlBu_r", "relief", "seaLand"]);
  });
});

describe("a range that spans sea level", () => {
  const s = colorSettings(map(-700, 2400, "relief", 0), view());

  it("puts sea level in the middle and gives each side its own half", () => {
    expect(s.mid).toBe(0);
    expect(valueToT(-700, s)).toBe(0);
    expect(valueToT(-350, s)).toBeCloseTo(0.25, 12);
    expect(valueToT(0, s)).toBe(0.5);
    expect(valueToT(1200, s)).toBeCloseTo(0.75, 12);
    expect(valueToT(2400, s)).toBe(1);
  });

  it("colours just below sea level as sea and sea level itself as land", () => {
    expect(rampIndex(valueToT(-0.5, s) as number)).toBeLessThan(512);
    expect(rampIndex(valueToT(0, s) as number)).toBe(512);
  });

  it("draws sea level halfway up the colour bar, with a sharp step there", () => {
    const scale = colorbarScale(s, 200);
    expect(scale(0)).toBe(100);
    expect(scale(-700)).toBe(200);
    expect(scale(2400)).toBe(0);
    const stops = colorbarStops(s);
    const atCoast = stops.filter((stop) => stop.offset === 0.5);
    expect(atCoast).toHaveLength(2);
    expect(atCoast[0].color).not.toBe(atCoast[1].color);
    expect(d3.lab(atCoast[0].color).l).toBeGreaterThan(d3.lab(atCoast[1].color).l);
  });
});

describe("a range on one side of sea level", () => {
  it("draws an area that is all sea in the sea colours only", () => {
    const s = colorSettings(map(-80, -20, "relief", 0), view());
    expect(s.mid).toBeNull();
    expect(s.tSpan).toEqual([0, BELOW_MID]);
    expect(valueToT(-80, s)).toBe(0);
    // The shallowest point is the lightest sea colour, not the first land colour.
    expect(rampIndex(valueToT(-20, s) as number)).toBe(511);
    expect(rampIndex(valueToT(-5, s) as number)).toBe(511);
    const stops = colorbarStops(s);
    expect(stops[stops.length - 1].color).toBe(INTERP.relief(BELOW_MID));
  });

  it("draws an area that is all land in the land colours only", () => {
    const s = colorSettings(map(5, 900, "relief", 0), view());
    expect(s.tSpan).toEqual([0.5, 1]);
    expect(valueToT(5, s)).toBe(0.5);
    expect(valueToT(900, s)).toBe(1);
  });
});

describe("signed maps on a diverging palette", () => {
  it("centre on zero when the range runs from negative to positive", () => {
    const s = colorSettings(map(-0.4, 1.2, "RdBu_r"), view());
    expect(s.mid).toBe(0);
    expect(valueToT(0, s)).toBe(0.5);
    expect(valueToT(-0.4, s)).toBe(0);
    expect(valueToT(0.6, s)).toBeCloseTo(0.75, 12);
  });

  it("keep their full palette for an unsigned range, such as an angle", () => {
    const s = colorSettings(map(0, 180, "RdYlBu_r"), view());
    expect(s.mid).toBeNull();
    expect(s.tSpan).toEqual([0, 1]);
    expect(valueToT(90, s)).toBe(0.5);
  });

  it("are left alone on a one-sided palette, and under log colour", () => {
    expect(colorSettings(map(-0.4, 1.2, "viridis"), view()).mid).toBeNull();
    const log = colorSettings(map(1, 1000, "RdBu_r", 10), view({ logColor: true }));
    expect(log.log).toBe(true);
    expect(log.mid).toBeNull();
  });

  it("follow a range the user sets", () => {
    const s = colorSettings(map(-0.4, 1.2, "RdBu_r"), view({ colorRange: [-1, 1] }));
    expect(s.mid).toBe(0);
    expect(valueToT(0.5, s)).toBeCloseTo(0.75, 12);
  });

  it("key the raster on the mapping", () => {
    const centred = colorKey(colorSettings(map(-0.4, 1.2, "RdBu_r"), view()));
    const plain = colorKey(colorSettings(map(-0.4, 1.2, "viridis"), view()));
    expect(centred).toContain("mid:0");
    expect(plain).toContain("lin:0,1");
  });
});
