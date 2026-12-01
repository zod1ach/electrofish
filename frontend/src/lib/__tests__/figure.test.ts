/**
 * Figures for reports and papers: units and defaults, print-style ticks, the
 * layout (drawn to scale, inside the page, legends and colour bar), and the
 * resolution written into the PNG.
 */

import { describe, expect, it } from "vitest";
import type { PlotData } from "@/components/plot/types";
import {
  aspectRatio,
  convertLength,
  defaultFigureSpec,
  presetFor,
  ptToPx,
  specProblem,
  toPt,
  type FigureSpec,
} from "@/lib/figure/spec";
import { MINUS, figureTicks, linearLabels, logLabel, sciLabel, type Measure } from "@/lib/figure/ticks";
import { layoutFigure, legendRows, type FigureLayout } from "@/lib/figure/layout";
import { crc32, pixelsPerMetre, readDpi, withDpi } from "@/lib/figure/png";
import * as d3 from "d3";

/** Every character as wide as half its size: close enough to Arial for layout tests. */
const measure: Measure = (text, size) => text.length * size * 0.55;

/** A DC map on the polar mesh: a 2:1 window, conductors drawn. */
function map(x: [number, number] = [-20, 20], y: [number, number] = [-5, 15]): PlotData {
  const theta = Array.from({ length: 8 }, (_, i) => i * 45);
  const r = [0.06, 1, 5, 30];
  return {
    type: "heatmap",
    title: "Earth-field direction change",
    xlabel: "x (m)",
    ylabel: "y (m)",
    zlabel: "angle (°)",
    mesh: "polar",
    polar_mesh: { center: [0, 0], r, theta },
    x,
    y,
    z: theta.map(() => r.map((_, i) => 10 - i)),
    zmin: 0,
    zmax: 10,
    colorscale: "viridis",
    contour_levels: [0, 2, 4, 6, 8, 10],
    shapes: [{ type: "circle", cx: 0, cy: 0, r: 0.06 }],
  };
}

function lines(n = 3): PlotData {
  const x = Array.from({ length: 50 }, (_, i) => -25 + i);
  return {
    type: "multi_line",
    title: "|B| against distance",
    xlabel: "Distance from the surface (m)",
    ylabel: "|B| (µT)",
    series: Array.from({ length: n }, (_, k) => ({
      x,
      y: x.map((v) => (k + 1) * 100 / (1 + v * v)),
      label: `${(k + 1) * 500} A`,
      color: "#CCFF00",
    })),
  };
}

const inside = (l: FigureLayout, x: number, y: number) => x >= -1e-9 && x <= l.width + 1e-9 && y >= -1e-9 && y <= l.height + 1e-9;

describe("figure units and defaults", () => {
  it("converts between millimetres, inches, points and pixels", () => {
    expect(toPt(25.4, "mm")).toBeCloseTo(72, 12);
    expect(toPt(1, "in")).toBe(72);
    expect(convertLength(89, "mm", "in")).toBe(3.5);
    expect(convertLength(3.5, "in", "mm")).toBe(89);
    // 89 mm at 300 dpi is the 1051-pixel single column journals ask for.
    expect(ptToPx(toPt(89, "mm"), 300)).toBe(1051);
  });

  it("names the journal width a figure matches", () => {
    expect(presetFor({ unit: "mm", width: 183 })?.id).toBe("double");
    expect(presetFor({ unit: "in", width: 3.5 })?.id).toBe("single");
    expect(presetFor({ unit: "mm", width: 100 })).toBeNull();
  });

  it("starts from the plot as it was on screen: its zoom, colours and print colours for lines", () => {
    const spec = defaultFigureSpec(map(), {
      xDomain: [-5, 5],
      yDomain: [-2, 3],
      baseX: [-20, 20],
      baseY: [-5, 15],
      colorscale: "magma",
      colorRange: [0, 4],
      logColor: false,
    });
    expect([spec.xMin, spec.xMax, spec.yMin, spec.yMax]).toEqual([-5, 5, -2, 3]);
    expect(spec.colorscale).toBe("magma");
    expect([spec.zMin, spec.zMax]).toEqual([0, 4]);
    expect(spec.equalAxes).toBe(true);
    expect(spec.theme).toBe("paper");
    // Not zoomed: the limits follow the data.
    const plain = defaultFigureSpec(map(), { xDomain: [-20, 20], baseX: [-20, 20] });
    expect(plain.xMin).toBeNull();
    // Lime is unreadable on white: lines take print colours, all different.
    const l = defaultFigureSpec(lines(3), { hiddenSeries: [1] });
    expect(new Set(l.series.map((s) => s.color)).size).toBe(3);
    expect(l.series.map((s) => s.visible)).toEqual([true, false, true]);
    expect(l.legend).toBe("top-right");
    expect(l.equalAxes).toBe(false);
  });

  it("says what is wrong with a spec before drawing it", () => {
    const spec = defaultFigureSpec(map());
    expect(specProblem(spec)).toBeNull();
    expect(specProblem({ ...spec, xMin: 5, xMax: 1 })).toMatch(/x max/);
    expect(specProblem({ ...spec, width: 2000, dpi: 600 })).toMatch(/pixels/);
    expect(aspectRatio({ aspect: "16:9", width: 1, height: 1 })).toBeCloseTo(16 / 9, 12);
    expect(aspectRatio({ aspect: "custom", width: 120, height: 60 })).toBe(2);
    expect(aspectRatio({ aspect: "auto", width: 1, height: 1 })).toBeNull();
  });
});

describe("tick labels for print", () => {
  it("uses the true minus sign and one precision per axis", () => {
    expect(linearLabels([-1, -0.5, 0, 0.5, 1], 0.5)).toEqual([`${MINUS}1.0`, `${MINUS}0.5`, "0.0", "0.5", "1.0"]);
    expect(linearLabels([0, 2000, 4000], 2000)).toEqual(["0", "2000", "4000"]);
  });

  it("writes very large and very small values as powers of ten", () => {
    expect(sciLabel(0.0025, 2)).toBe("2.5×10⁻³");
    expect(sciLabel(1e6, 2)).toBe("10⁶");
    expect(sciLabel(-3e7, 1)).toBe(`${MINUS}3×10⁷`);
    expect(linearLabels([0, 2e-4, 4e-4], 2e-4)).toEqual(["0", "2×10⁻⁴", "4×10⁻⁴"]);
    expect(logLabel(1000)).toBe("10³");
    expect(logLabel(0.01)).toBe("10⁻²");
  });

  it("never lets two labels touch, at any length", () => {
    for (const length of [60, 120, 240, 480]) {
      const scale = d3.scaleLinear([-1234.5, 9876.5], [0, length]) as d3.ScaleContinuousNumeric<number, number>;
      const t = figureTicks(scale, length, "x", false, 8, measure);
      expect(t.values.length).toBeGreaterThanOrEqual(2);
      for (let i = 1; i < t.values.length; i++) {
        const gap = scale(t.values[i]) - scale(t.values[i - 1]);
        expect(gap).toBeGreaterThanOrEqual((measure(t.labels[i], 8) + measure(t.labels[i - 1], 8)) / 2 - 1e-9);
      }
    }
  });
});

describe("the figure layout", () => {
  it("draws a cable cross-section to scale, as tall as the map needs", () => {
    const spec = defaultFigureSpec(map());
    const l = layoutFigure(map(), spec, measure);
    const kx = l.frame.w / 40;
    const ky = l.frame.h / 20;
    expect(Math.abs(kx / ky - 1)).toBeLessThan(1e-9);
    expect(l.width).toBeCloseTo(toPt(140, "mm"), 9);
    // The frame fills the width the margins leave; the height follows.
    expect(l.frame.x + l.frame.w).toBeLessThan(l.width);
    expect(l.height).toBeLessThan(l.width);
  });

  it("keeps the scale at a fixed height by shrinking and centring the frame", () => {
    const spec: FigureSpec = { ...defaultFigureSpec(map()), aspect: "1:1" };
    const l = layoutFigure(map(), spec, measure);
    expect(l.height).toBeCloseTo(l.width, 9);
    expect(Math.abs(l.frame.w / 40 / (l.frame.h / 20) - 1)).toBeLessThan(1e-9);
  });

  it("keeps a tall window from making a figure taller than 1.25 widths", () => {
    const tall = map([-1, 1], [-1, 9]);
    const l = layoutFigure(tall, defaultFigureSpec(tall), measure);
    expect(l.height).toBeLessThanOrEqual(1.25 * l.width + 1e-9);
    expect(Math.abs(l.frame.w / 2 / (l.frame.h / 10) - 1)).toBeLessThan(1e-9);
  });

  it("puts the same tick step on both axes of a map drawn to scale", () => {
    const l = layoutFigure(map(), defaultFigureSpec(map()), measure);
    const step = (v: number[]) => v[1] - v[0];
    expect(step(l.xTicks.values)).toBeCloseTo(step(l.yTicks.values), 9);
  });

  it("keeps every label, the colour bar and the title on the page whenever the text leaves room for a plot", () => {
    for (const fontSize of [6, 8, 12, 18]) {
      for (const width of [60, 89, 183]) {
        const spec = { ...defaultFigureSpec(map()), fontSize, width };
        const l = layoutFigure(map(), spec, measure);
        if (l.warning) {
          // Only text far too large for the page is turned away.
          expect(fontSize / width).toBeGreaterThan(0.1);
          continue;
        }
        expect(inside(l, l.frame.x, l.frame.y)).toBe(true);
        expect(inside(l, l.frame.x + l.frame.w, l.frame.y + l.frame.h)).toBe(true);
        const bar = l.colorbar!.rect;
        expect(bar.x).toBeGreaterThan(l.frame.x + l.frame.w);
        expect(l.colorbar!.label!.x + 0.6 * l.size.label).toBeLessThanOrEqual(l.width + 1e-9);
        expect(l.yLabel!.x - 0.6 * l.size.label).toBeGreaterThanOrEqual(-1e-9);
        expect(l.xLabel!.y).toBeLessThanOrEqual(l.height + 1e-9);
        expect(l.title!.y).toBeLessThan(l.frame.y);
      }
    }
  });

  it("says when the text is too large for the figure", () => {
    expect(layoutFigure(map(), { ...defaultFigureSpec(map()), fontSize: 18, width: 60 }, measure).warning).toMatch(/too large/);
    expect(layoutFigure(map(), defaultFigureSpec(map()), measure).warning).toBeNull();
  });

  it("gives larger text more room", () => {
    const small = layoutFigure(map(), { ...defaultFigureSpec(map()), fontSize: 7 }, measure);
    const large = layoutFigure(map(), { ...defaultFigureSpec(map()), fontSize: 14 }, measure);
    expect(large.frame.x).toBeGreaterThan(small.frame.x);
    expect(large.frame.w).toBeLessThan(small.frame.w);
  });

  it("follows the limits it is given, past the data if asked", () => {
    const spec = { ...defaultFigureSpec(map()), xMin: -50, xMax: 50, yMin: -10, yMax: 40 };
    const l = layoutFigure(map(), spec, measure);
    expect(l.scaleX!.domain()).toEqual([-50, 50]);
    expect(l.scaleY!.domain()).toEqual([-10, 40]);
    expect(Math.abs(l.frame.w / 100 / (l.frame.h / 50) - 1)).toBeLessThan(1e-9);
  });

  it("places a legend inside the frame, beside it, or under the axis title", () => {
    const plot = lines(3);
    const base = defaultFigureSpec(plot);
    const inner = layoutFigure(plot, base, measure);
    const r = inner.legend!.rect;
    expect(r.x).toBeGreaterThanOrEqual(inner.frame.x);
    expect(r.x + r.w).toBeLessThanOrEqual(inner.frame.x + inner.frame.w + 1e-9);
    expect(inner.legend!.items.map((i) => i.label)).toEqual(["500 A", "1000 A", "1500 A"]);

    const right = layoutFigure(plot, { ...base, legend: "right" }, measure);
    expect(right.legend!.rect.x).toBeGreaterThan(right.frame.x + right.frame.w);
    expect(right.legend!.rect.x + right.legend!.rect.w).toBeLessThanOrEqual(right.width + 1e-9);

    const below = layoutFigure(plot, { ...base, legend: "below" }, measure);
    expect(below.legend!.rect.y).toBeGreaterThan(below.xLabel!.y);
    expect(below.legend!.rect.y + below.legend!.rect.h).toBeLessThanOrEqual(below.height + 1e-9);

    const hidden = layoutFigure(plot, { ...base, series: base.series.map((s) => ({ ...s, visible: false })) }, measure);
    expect(hidden.legend).toBeNull();
    expect(legendRows([50, 50, 50], 120, 8).rows).toBe(2);
  });

  it("lays a polar plot out as a disc with its angles round it", () => {
    const theta = Array.from({ length: 73 }, (_, i) => i * 5);
    const plot: PlotData = { type: "polar", title: "|B| around the cable", xlabel: "", ylabel: "|B| (µT)", theta, r: theta.map((t) => 2 + Math.cos((t * Math.PI) / 90)) };
    const l = layoutFigure(plot, defaultFigureSpec(plot), measure);
    const p = l.polar!;
    expect(p.angles.map((a) => a.text)).toContain("90°");
    for (const a of p.angles) expect(inside(l, a.x, a.y)).toBe(true);
    expect(inside(l, p.cx - p.radius, p.cy - p.radius)).toBe(true);
    expect(inside(l, p.cx + p.radius, p.cy + p.radius)).toBe(true);
  });
});

describe("colour bar ticks on a bar split at a middle value", () => {
  const bar = (lo: number, mid: number, hi: number, h = 240) => d3.scaleLinear([lo, mid, hi], [h, h / 2, 0]);

  it("gives the land half its own ticks", () => {
    const t = figureTicks(bar(-550, 0, 60), 240, "y", false, 8, measure);
    expect(t.values.filter((v) => v > 0).length).toBeGreaterThanOrEqual(2);
    expect(t.values.filter((v) => v < 0).length).toBeGreaterThanOrEqual(3);
    expect(t.values.filter((v) => v === 0)).toHaveLength(1);
    expect(t.values).toEqual([...t.values].sort((a, b) => a - b));
    expect(Math.max(...t.values)).toBeLessThanOrEqual(60);
    expect(Math.min(...t.values)).toBeGreaterThanOrEqual(-550);
    expect(t.labels).toHaveLength(t.values.length);
  });

  it("keeps the labels clear of each other", () => {
    const scale = bar(-550, 0, 60);
    const t = figureTicks(scale, 240, "y", false, 8, measure);
    for (let i = 1; i < t.values.length; i++) {
      expect(Math.abs(scale(t.values[i]) - scale(t.values[i - 1]))).toBeGreaterThanOrEqual(1.7 * 8);
    }
  });

  it("is sensible for a symmetric range", () => {
    const t = figureTicks(bar(-100, 0, 100), 240, "y", false, 8, measure);
    expect(t.values.filter((v) => v === 0)).toHaveLength(1);
    expect(t.values.filter((v) => v > 0).length).toBe(t.values.filter((v) => v < 0).length);
    expect(t.values.length).toBeGreaterThanOrEqual(5);
  });

  it("adds nothing to a side too short to hold a label", () => {
    const t = figureTicks(bar(-500, 0, 1, 20), 20, "y", false, 8, measure);
    expect(t.values.filter((v) => v > 0)).toEqual([]);
    expect(t.values).toContain(0);
  });

  it("leaves a plain linear bar as it was", () => {
    const t = figureTicks(d3.scaleLinear([0, 1], [240, 0]), 240, "y", false, 8, measure);
    expect(t.values).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1]);
  });
});

describe("the resolution in the PNG", () => {
  /** A minimal PNG: signature, a 1×1 header, an empty IDAT and IEND. */
  function png(): Uint8Array {
    const chunk = (type: string, data: number[]) => {
      const body = new Uint8Array([...type].map((c) => c.charCodeAt(0)).concat(data));
      const crc = crc32(body);
      const len = data.length;
      return [len >>> 24, (len >>> 16) & 255, (len >>> 8) & 255, len & 255, ...body, crc >>> 24, (crc >>> 16) & 255, (crc >>> 8) & 255, crc & 255];
    };
    return new Uint8Array([
      137, 80, 78, 71, 13, 10, 26, 10,
      ...chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]),
      ...chunk("IDAT", []),
      ...chunk("IEND", []),
    ]);
  }

  it("checksums chunks as PNG readers do", () => {
    expect(crc32(new Uint8Array([73, 69, 78, 68]))).toBe(0xae426082);
  });

  it("states the dots per inch, after the header and before the image", () => {
    const out = withDpi(png(), 300);
    expect(out.length).toBe(png().length + 21);
    expect(String.fromCharCode(...out.subarray(37, 41))).toBe("pHYs");
    expect(crc32(out, 37, 50)).toBe(((out[50] << 24) | (out[51] << 16) | (out[52] << 8) | out[53]) >>> 0);
    expect(pixelsPerMetre(300)).toBe(11811);
    expect(readDpi(out)).toBeCloseTo(300, 0);
    expect(readDpi(png())).toBeNull();
    // Once is enough, and anything that is not a PNG passes through.
    expect(withDpi(out, 600)).toBe(out);
    const text = new Uint8Array([1, 2, 3]);
    expect(withDpi(text, 300)).toBe(text);
  });
});
