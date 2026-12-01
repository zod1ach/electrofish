/**
 * The readout strip fits the values at the cursor into its width without any
 * of them overlapping, and line plots can share a y scale.
 */

import { describe, expect, it } from "vitest";
import { fitReadout } from "@/components/plot/format";
import { dataExtents } from "@/components/plot/scales";
import type { PlotData } from "@/components/plot/types";

const x = [{ label: "Distance along route", value: "312.1 km" }];
const series = [
  { label: "Heading", value: "37.10 °" },
  { label: "Angle to horizontal field", value: "34.72 °" },
  { label: "Declination", value: "2.375 °" },
  { label: "Inclination", value: "69.50 °" },
];

/** Width the strip needs for a fit, as the readout lays it out. */
function widthOf(fit: ReturnType<typeof fitReadout>): number {
  const C = 7.2;
  const plain = x.reduce(
    (w, r) => w + Math.min(r.label.length, fit.plainLabelChars) * C + 6 + Math.max(9, r.value.length) * C + 16,
    0,
  );
  const shown = series
    .slice(0, fit.count)
    .reduce((w, s) => w + 8 + 6 + Math.min(s.label.length, fit.labelChars) * C + (fit.labelChars ? 6 : 0) + Math.max(8, s.value.length) * C + 16, 0);
  const more = series.length - fit.count;
  return plain + shown + (more > 0 ? `+${more}`.length * C + 16 : 0);
}

describe("fitting the readout to its width", () => {
  it("lists every series with full labels when there is room", () => {
    const fit = fitReadout(1400, x, series);
    expect(fit.count).toBe(4);
    expect(fit.labelChars).toBe(22);
    expect(fit.plainLabelChars).toBe(99);
  });

  it("shortens labels, then drops them, before leaving a series out", () => {
    const mid = fitReadout(820, x, series);
    expect(mid.count).toBe(4);
    expect(mid.labelChars).toBeGreaterThanOrEqual(4);
    expect(mid.labelChars).toBeLessThan(22);
    const narrow = fitReadout(460, x, series);
    expect(narrow.count).toBe(4);
    expect(narrow.labelChars).toBe(0);
    expect(narrow.plainLabelChars).toBe(0);
  });

  it("never needs more room than it has, so nothing overlaps", () => {
    for (const width of [300, 360, 420, 480, 560, 700, 900, 1200]) {
      const fit = fitReadout(width, x, series);
      expect(fit.count).toBeGreaterThanOrEqual(1);
      if (fit.count > 1) expect(widthOf(fit)).toBeLessThanOrEqual(width + 1e-9);
    }
  });

  it("keeps the old short labels until the strip has been measured", () => {
    expect(fitReadout(0, x, series)).toEqual({ count: 4, labelChars: 10, plainLabelChars: 99 });
  });
});

describe("a shared y scale", () => {
  const line = (y: number[], range?: [number, number]): PlotData => ({
    type: "line",
    title: "p",
    xlabel: "x (m)",
    ylabel: "angle (°)",
    x: y.map((_, i) => i),
    y,
    ...(range ? { y_range: range } : {}),
  });

  it("spans the range given, and still widens to the data", () => {
    const a = dataExtents(line([0, 105], [0, 127]));
    const b = dataExtents(line([0, 127], [0, 127]));
    expect(a.y).toEqual(b.y);
    const wider = dataExtents(line([0, 200], [0, 127]));
    expect(wider.y[1]).toBeGreaterThan(200);
  });
});
