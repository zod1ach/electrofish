/**
 * Unit tests for `components/plot/layout.ts` and `ticks.ts`.
 *
 * What is checked:
 *   - spatial heatmaps render with equal aspect (a circle is a circle ±2 %),
 *     and a cable cross-section does whatever the shape of its window;
 *   - the height follows the width, clamped 280–640, without stretching;
 *   - x tick labels never collide at any width ≥ 320 px;
 *   - line plots default to ≈ 0.55 × width, clamped 260–420;
 *   - every tick label writes a negative number with the same minus sign.
 */

import { describe, expect, it } from "vitest";

import { HEAT_H, LINE_H, isCableSection, isSpatialHeatmap, layoutPlot } from "@/components/plot/layout";
import { dataExtents } from "@/components/plot/scales";
import { monoWidth } from "@/components/plot/theme";
import { axisTicks, colorbarTicks, fmtTick, ticksWithStep } from "@/components/plot/ticks";
import { makeInitialView, viewReducer } from "@/components/plot/view-reducer";
import type { PlotData } from "@/components/plot/types";
import * as d3 from "d3";

function linspace(a: number, b: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
}

function heatmap(
  x: [number, number],
  y: [number, number],
  xlabel = "x (m)",
  ylabel = "y (m)",
): PlotData {
  const xs = linspace(x[0], x[1], 41);
  const ys = linspace(y[0], y[1], 31);
  return {
    type: "heatmap",
    title: "|B|",
    xlabel,
    ylabel,
    zlabel: "|B| (µT)",
    x: xs,
    y: ys,
    z: ys.map((yy) => xs.map((xx) => Math.hypot(xx, yy))),
    zmin: 0,
    zmax: 10,
  };
}

function line(x: [number, number]): PlotData {
  const xs = linspace(x[0], x[1], 50);
  return { type: "line", title: "Radial", xlabel: "r (m)", ylabel: "|B| (µT)", x: xs, y: xs.map((v) => v * v) };
}

/** Pixels per data unit on each axis. */
function unitPx(data: PlotData, width: number, height: number | null) {
  const view = makeInitialView(dataExtents(data));
  const lay = layoutPlot({ data, view, width, height });
  const xSpan = view.xDomain[1] - view.xDomain[0];
  const ySpan = view.yDomain[1] - view.yDomain[0];
  return { lay, kx: lay.geom.plotW / xSpan, ky: lay.geom.plotH / ySpan };
}

describe("equal aspect", () => {
  it("recognises spatial heatmaps by a shared length unit", () => {
    expect(isSpatialHeatmap(heatmap([-5, 5], [-5, 5]))).toBe(true);
    expect(isSpatialHeatmap(heatmap([-5, 5], [-5, 5], "Longitude (°)", "Latitude (°)"))).toBe(false);
    expect(isSpatialHeatmap(heatmap([0, 5], [0, 5], "Burial (m)", "Current (A)"))).toBe(false);
  });

  for (const width of [360, 480, 560, 720, 980, 1400]) {
    it(`draws a circle as a circle at ${width} px (auto height)`, () => {
      const { lay, kx, ky } = unitPx(heatmap([-5, 5], [-5, 5]), width, null);
      expect(lay.aspectLocked).toBe(true);
      expect(Math.abs(kx / ky - 1)).toBeLessThan(0.02);
      expect(lay.geom.height).toBeGreaterThanOrEqual(HEAT_H.min);
      expect(lay.geom.height).toBeLessThanOrEqual(HEAT_H.max);
    });
  }

  it("keeps equal aspect for a 2:1 window and in a fixed box", () => {
    for (const height of [null, 300, 700]) {
      const { kx, ky } = unitPx(heatmap([-10, 10], [-5, 5]), 900, height);
      expect(Math.abs(kx / ky - 1)).toBeLessThan(0.02);
    }
  });

  it("centres a shrunk frame instead of stretching it when the height is clamped", () => {
    const { lay } = unitPx(heatmap([-5, 5], [-5, 5]), 1600, null);
    expect(lay.geom.height).toBe(HEAT_H.max);
    expect(lay.geom.plotW).toBeLessThan(1600 - 120);
    expect(Math.abs(lay.geom.plotW - lay.geom.plotH)).toBeLessThan(1);
  });

  it("keeps equal aspect after a free box zoom (LOCK_ASPECT)", () => {
    const data = heatmap([-5, 5], [-5, 5]);
    let view = makeInitialView(dataExtents(data));
    view = viewReducer(view, { type: "BOX_ZOOM", rect: { x0: -1, y0: -3, x1: 1, y1: 3 } });
    view = viewReducer(view, { type: "LOCK_ASPECT" });
    const lay = layoutPlot({ data, view, width: 600, height: null });
    const kx = lay.geom.plotW / (view.xDomain[1] - view.xDomain[0]);
    const ky = lay.geom.plotH / (view.yDomain[1] - view.yDomain[0]);
    expect(Math.abs(kx / ky - 1)).toBeLessThan(0.02);
    // "contain": the dragged box is still fully visible
    expect(view.yDomain[0]).toBeLessThanOrEqual(-3 + 1e-9);
    expect(view.yDomain[1]).toBeGreaterThanOrEqual(3 - 1e-9);
  });

  it("draws a lat/lon map with the ground's aspect at its middle latitude", () => {
    // 5.8° of longitude by 6.2° of latitude round 55.5° N is taller than wide on the ground.
    for (const height of [null, 556]) {
      const { lay, kx, ky } = unitPx(heatmap([1.27, 7.09], [52.43, 58.62], "Longitude (°)", "Latitude (°)"), 1100, height);
      expect(lay.aspectLocked).toBe(true);
      const cosLat = Math.cos((55.525 * Math.PI) / 180);
      expect(Math.abs(kx / ky / cosLat - 1)).toBeLessThan(0.02);
    }
    // The whole world is twice as wide as it is tall.
    const world = unitPx(heatmap([-180, 180], [-90, 90], "Longitude (°)", "Latitude (°)"), 900, 500).lay.geom;
    expect(Math.abs(world.plotW / world.plotH - 2)).toBeLessThan(0.02);
  });

  it("draws a cable cross-section at equal aspect however wide its window", () => {
    // A 600 m by 81 m sea-surface window: 7.4:1, past the limit for other maps.
    const polar: PlotData = {
      type: "heatmap",
      title: "Direction change",
      xlabel: "x (m)",
      ylabel: "y (m)",
      zlabel: "angle (°)",
      mesh: "polar",
      polar_mesh: { center: [0, 0], r: [0.06, 1, 10, 400], theta: [0, 90, 180, 270] },
      x: [-300, 300],
      y: [-12, 69],
      z: [0, 1, 2, 3].map(() => [1, 1, 1, 1]),
    };
    const grid = { ...heatmap([-300, 300], [-12, 69]), shapes: [{ type: "circle" as const, cx: 0, cy: 0, r: 0.06 }] };
    for (const data of [polar, grid]) {
      expect(isCableSection(data)).toBe(true);
      for (const height of [null, 300, 640]) {
        const { lay, kx, ky } = unitPx(data, 1100, height);
        expect(lay.aspectLocked).toBe(true);
        expect(Math.abs(kx / ky - 1)).toBeLessThan(0.02);
      }
      // Zoomed in on the cable, by wheel or by a box, it stays round.
      let view = makeInitialView(dataExtents(data));
      view = viewReducer(view, { type: "ZOOM", factor: 40, cx: 0, cy: 0, axes: "xy" });
      view = viewReducer(view, { type: "BOX_ZOOM", rect: { x0: -0.5, y0: -0.1, x1: 0.5, y1: 0.1 } });
      view = viewReducer(view, { type: "LOCK_ASPECT" });
      const lay = layoutPlot({ data, view, width: 900, height: 420 });
      const kx = lay.geom.plotW / (view.xDomain[1] - view.xDomain[0]);
      const ky = lay.geom.plotH / (view.yDomain[1] - view.yDomain[0]);
      expect(Math.abs(kx / ky - 1)).toBeLessThan(0.02);
    }
    // The same strip with no cable in it keeps a free aspect.
    expect(isCableSection(heatmap([-300, 300], [-12, 69]))).toBe(false);
    expect(unitPx(heatmap([-300, 300], [-12, 69]), 1100, null).lay.aspectLocked).toBe(false);
  });

  it("leaves other heatmaps, and maps reaching the poles, free", () => {
    expect(unitPx(heatmap([0, 5], [0, 5], "Burial (m)", "Current (A)"), 800, null).lay.aspectLocked).toBe(false);
    expect(unitPx(heatmap([-10, 10], [88, 90], "Longitude (°)", "Latitude (°)"), 800, null).lay.aspectLocked).toBe(false);
  });
});

describe("heights", () => {
  it("line plots follow ≈ 0.55 × width, clamped", () => {
    for (const width of [300, 600, 1200]) {
      const view = makeInitialView(dataExtents(line([0, 50])));
      const lay = layoutPlot({ data: line([0, 50]), view, width, height: null });
      expect(lay.geom.height).toBe(Math.round(Math.min(LINE_H.max, Math.max(LINE_H.min, width * 0.55))));
    }
  });

  it("a caller's fixed height wins", () => {
    const data = line([0, 50]);
    const lay = layoutPlot({ data, view: makeInitialView(dataExtents(data)), width: 600, height: 333 });
    expect(lay.geom.height).toBe(333);
  });
});

describe("tick labels never collide", () => {
  const domains: [number, number][] = [
    [-5, 5],
    [0, 123456],
    [-0.00125, 0.00125],
    [0, 1],
    [-2500.5, 9999.25],
    [1e5, 4.2e5],
    [0.333, 0.334],
    [49330, 49360],
    [2e-7, 9e-6],
  ];
  for (const domain of domains) {
    it(`x axis over [${domain.join(", ")}]`, () => {
      for (let width = 320; width <= 1600; width += 40) {
        const scale = d3.scaleLinear(domain, [0, width]);
        const t = axisTicks(scale, width, "x", false);
        expect(t.values.length).toBeGreaterThanOrEqual(1);
        for (let i = 1; i < t.values.length; i++) {
          const gap = scale(t.values[i]) - scale(t.values[i - 1]);
          const need = (monoWidth(t.labels[i]) + monoWidth(t.labels[i - 1])) / 2;
          expect(gap).toBeGreaterThan(need);
        }
      }
    });
  }

  it("log x axis thins its decades on a narrow plot", () => {
    const scale = d3.scaleLog([1e-6, 1e6], [0, 320]);
    const t = axisTicks(scale, 320, "x", true);
    for (let i = 1; i < t.values.length; i++) {
      const gap = scale(t.values[i]) - scale(t.values[i - 1]);
      expect(gap).toBeGreaterThan((monoWidth(t.labels[i]) + monoWidth(t.labels[i - 1])) / 2);
    }
  });

  it("never prints the same label twice (49 330–49 360 nT)", () => {
    for (const length of [200, 400, 800]) {
      const scale = d3.scaleLinear([49330, 49360], [length, 0]);
      const t = axisTicks(scale, length, "y", false);
      expect(new Set(t.labels).size).toBe(t.labels.length);
    }
  });

  it("labels on one axis share one precision", () => {
    const scale = d3.scaleLinear([1.2, 1.3], [0, 600]);
    const t = axisTicks(scale, 600, "x", false);
    const decimals = new Set(t.labels.map((l) => (l.split(".")[1] ?? "").length));
    expect(decimals.size).toBe(1);
  });
});

describe("negative tick labels", () => {
  it("use the hyphen-minus on every axis, the colour bar and in exponent form", () => {
    const scale = d3.scaleLinear([-400, 400], [0, 600]);
    const labels = [
      ...axisTicks(scale, 600, "x", false).labels,
      ...ticksWithStep(scale, 200).labels,
      ...colorbarTicks(d3.scaleLinear([-0.5, 1.5], [300, 0]), 300, false).labels,
      fmtTick(-2.5e-5),
      fmtTick(-12),
    ];
    const negative = labels.filter((l) => /^[-−]/.test(l));
    expect(negative.length).toBeGreaterThan(4);
    for (const label of negative) expect(label.startsWith("-"), label).toBe(true);
  });
});

describe("colour bar ticks on a bar split at a middle value", () => {
  it("gives each side its own ticks and the middle once", () => {
    const scale = d3.scaleLinear([-550, 0, 60], [300, 150, 0]);
    const t = colorbarTicks(scale, 300, false);
    expect(t.values.filter((v) => v > 0).length).toBeGreaterThanOrEqual(2);
    expect(t.values.filter((v) => v < 0).length).toBeGreaterThanOrEqual(3);
    expect(t.values.filter((v) => v === 0)).toHaveLength(1);
    expect(t.values).toEqual([...t.values].sort((a, b) => a - b));
    expect(new Set(t.labels).size).toBe(t.labels.length);
  });
});
