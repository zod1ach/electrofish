/**
 * Tick values and labels — shared by the axes, the grid, the colour bar and
 * the layout (which needs the label widths before anything is drawn).
 *
 * The count adapts to the pixel length of the axis
 * (≈ one tick per 90 px across, one per 48 px up) and is reduced until the
 * formatted labels no longer collide, so no width ≥ 320 px ever shows
 * overlapping tick text. Labels on one axis share one precision (d3's
 * `tickFormat`), so a zoomed axis reads `1.20 1.25 1.30`, not `1.2 1.25 1.3`.
 *
 * Pure: no DOM. Widths come from `monoWidth` (the tick font is monospace).
 */

import * as d3 from "d3";
import { monoWidth, TICK_FONT_PX } from "./theme";

/** Either scale kind — `d3.scaleLinear` and `d3.scaleLog` share this shape. */
export type NumScale = d3.ScaleContinuousNumeric<number, number>;

export interface Ticks {
  values: number[];
  labels: string[];
}

/** Minimum clear space between two neighbouring x labels, in px. */
const X_GAP = 10;
/** Minimum centre-to-centre distance between two y labels, in px. */
const Y_GAP = TICK_FONT_PX + 6;

/* ── Formatting ─────────────────────────────────────────────────────────── */

/*
 * One minus sign for every number on a plot: the hyphen-minus the readouts,
 * the results and the CSV files use. `d3.format` defaults to U+2212, while
 * the scales' own `tickFormat` comes from an older d3-format that uses the
 * hyphen, so without this an axis and its colour bar could disagree.
 */
const PLOT_NUMBERS = d3.formatLocale({
  decimal: ".",
  thousands: ",",
  grouping: [3],
  currency: ["", ""],
  minus: "-",
});

/** `d3.format` with the plots' minus sign. */
export const formatNumber = PLOT_NUMBERS.format;

const SUP = ["⁰", "¹", "²", "³", "⁴", "⁵", "⁶", "⁷", "⁸", "⁹"];

function superscript(exp: number): string {
  const digits = Math.abs(exp)
    .toString()
    .split("")
    .map((d) => SUP[Number(d)])
    .join("");
  return exp < 0 ? `⁻${digits}` : digits;
}

/** `n` in scientific form with `digits` significant digits: `3.24×10⁶`. */
export function sciLabel(n: number, digits: number): string {
  const [mantissa, exp] = formatNumber(`.${Math.max(0, digits - 1)}~e`)(n).split("e");
  return `${mantissa}×10${superscript(Number(exp))}`;
}

/** Single-value tick text, used where there is no shared step (log ticks). */
export const fmtTick = (v: d3.NumberValue) => {
  const n = Number(v);
  if (n === 0) return "0";
  if (Math.abs(n) >= 1e4 || (Math.abs(n) < 1e-2 && n !== 0)) return sciLabel(n, 4);
  return formatNumber(".4~g")(n);
};

/** `1000` → `10³`; anything that is not an exact decade keeps `fmtTick`. */
export function fmtLogTick(v: d3.NumberValue): string {
  const n = Number(v);
  if (!(n > 0)) return fmtTick(n);
  const e = Math.log10(n);
  const r = Math.round(e);
  return Math.abs(e - r) < 1e-9 ? `10${superscript(r)}` : fmtTick(n);
}

/**
 * Labels for linear ticks with one shared precision. Very large or very small
 * magnitudes switch to exponent form.
 */
function linearLabels(scale: NumScale, values: number[], count: number): string[] {
  const maxAbs = values.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const unique = (labels: string[]) => new Set(labels).size === labels.length;

  // Ordinary magnitudes: d3's step-aware format ("49,340", "0.0125").
  if (maxAbs < 1e6 && !(maxAbs > 0 && maxAbs < 1e-3)) {
    const format = scale.tickFormat(count);
    const labels = values.map((v) => format(v));
    if (unique(labels)) return labels;
  }

  // Very large or very small: exponent form, with just enough digits that
  // neighbouring ticks never print the same text.
  for (let p = 3; p <= 9; p++) {
    const labels = values.map((v) => (v === 0 ? "0" : sciLabel(v, p)));
    if (unique(labels)) return labels;
  }
  return values.map((v) => String(v));
}

/* ── Log decades ────────────────────────────────────────────────────────── */

/**
 * Decade tick values for a log scale. Falls back to d3's own log ticks when
 * the visible range does not span two full decades, so a zoomed-in log axis is
 * never left with a single label.
 */
export function logTickValues(scale: NumScale): number[] {
  const dom = scale.domain() as number[];
  const lo = Math.min(dom[0], dom[1]);
  const hi = Math.max(dom[0], dom[1]);
  if (!(lo > 0) || !(hi > lo)) return scale.ticks(6) as number[];
  const e0 = Math.ceil(Math.log10(lo) - 1e-9);
  const e1 = Math.floor(Math.log10(hi) + 1e-9);
  const decades: number[] = [];
  for (let e = e0; e <= e1 && decades.length < 12; e++) decades.push(Math.pow(10, e));
  if (decades.length >= 2) return decades;
  return (scale.ticks(6) as number[]).filter((v) => v >= lo && v <= hi);
}

/* ── Collision checks ───────────────────────────────────────────────────── */

function collidesX(scale: NumScale, t: Ticks): boolean {
  for (let i = 1; i < t.values.length; i++) {
    const d = Math.abs(scale(t.values[i]) - scale(t.values[i - 1]));
    const need = (monoWidth(t.labels[i]) + monoWidth(t.labels[i - 1])) / 2 + X_GAP;
    if (d < need) return true;
  }
  return false;
}

function collidesY(scale: NumScale, t: Ticks): boolean {
  for (let i = 1; i < t.values.length; i++) {
    if (Math.abs(scale(t.values[i]) - scale(t.values[i - 1])) < Y_GAP) return true;
  }
  return false;
}

/** Keep every k-th value (k ≥ 1) — used to thin log decades. */
function thin(t: Ticks, k: number): Ticks {
  return {
    values: t.values.filter((_, i) => i % k === 0),
    labels: t.labels.filter((_, i) => i % k === 0),
  };
}

/* ── Public ─────────────────────────────────────────────────────────────── */

/**
 * Ticks for one axis.
 *
 * `length` is the axis length in px; `orient` picks the spacing rule. The
 * count starts at the adaptive target and drops until nothing collides; at
 * worst two ticks remain (and a single tick for a degenerate domain).
 */
export function axisTicks(
  scale: NumScale,
  length: number,
  orient: "x" | "y",
  log: boolean,
): Ticks {
  const collides = orient === "x" ? collidesX : collidesY;

  if (log) {
    const values = logTickValues(scale);
    const all: Ticks = { values, labels: values.map((v) => fmtLogTick(v)) };
    for (let k = 1; k <= Math.max(1, values.length); k++) {
      const t = thin(all, k);
      if (t.values.length <= 2 || !collides(scale, t)) return t;
    }
    return thin(all, values.length);
  }

  const target = Math.max(2, Math.round(length / (orient === "x" ? 90 : 48)));
  let last: Ticks = { values: [], labels: [] };
  for (let count = target; count >= 1; count--) {
    const values = scale.ticks(count) as number[];
    const t: Ticks = { values, labels: linearLabels(scale, values, count) };
    last = t;
    if (values.length <= 2) return t;
    // d3 treats the count as a hint and may return up to ~1.5× as many; an
    // axis denser than the target reads as noise, so take the next step up.
    if (values.length > target + 1 && count > 1) continue;
    if (!collides(scale, t)) return t;
  }
  return last;
}

/**
 * Ticks for a colour bar split at a middle value (domain `[low, middle, high]`,
 * each side filling half the bar): each side gets round ticks of its own, the
 * middle value is always present once, and the labels share one precision.
 * Null for any other scale.
 */
function splitColorbarTicks(scale: NumScale): Ticks | null {
  const dom = scale.domain() as number[];
  if (dom.length !== 3) return null;
  const mid = dom[1];
  const steps: number[] = [];

  const side = (end: number): number[] => {
    const lo = Math.min(mid, end);
    const hi = Math.max(mid, end);
    const len = Math.abs(scale(end) - scale(mid));
    if (!(hi > lo) || !(len >= Y_GAP)) return [];
    const sub = d3.scaleLinear([lo, hi], [0, 1]);
    for (let n = Math.max(1, Math.min(6, Math.round(len / 40))); n >= 1; n--) {
      const step = d3.tickStep(lo, hi, n);
      const vals = ticksWithStep(sub, step).values.filter((v) => Math.abs(v - mid) > step * 1e-6);
      if (!vals.length) continue;
      const px = [mid, ...vals].map((v) => scale(v)).sort((a, b) => a - b);
      if (px.some((p, i) => i > 0 && p - px[i - 1] < Y_GAP)) continue;
      steps.push(step);
      return vals;
    }
    return [];
  };

  const below = side(dom[0]);
  const above = side(dom[2]);
  const values = [...below, mid, ...above].sort((a, b) => a - b);
  const step = steps.length ? Math.min(...steps) : Math.abs(dom[2] - dom[0]) || 1;
  const p = d3.precisionFixed(step);
  const maxAbs = values.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const fmt = maxAbs >= 1e6 || (maxAbs > 0 && maxAbs < 1e-3) ? formatNumber(".3~e") : formatNumber(`,.${p}f`);
  return { values, labels: values.map((v) => fmt(v === 0 ? 0 : v)) };
}

/**
 * Colour-bar ticks: 4–6 labels where the bar is tall enough for them, fewer
 * on a short bar.
 */
export function colorbarTicks(scale: NumScale, barHeight: number, log: boolean): Ticks {
  if (log) return axisTicks(scale, barHeight, "y", true);
  const split = splitColorbarTicks(scale);
  if (split) return split;
  const fits = (t: Ticks) => !collidesY(scale, t);
  let fallback: Ticks | null = null;
  for (const count of [5, 4, 6, 3, 7, 2]) {
    const values = scale.ticks(count) as number[];
    const t: Ticks = { values, labels: linearLabels(scale, values, count) };
    if (!fits(t)) continue;
    if (values.length >= 4 && values.length <= 6) return t;
    if (!fallback || Math.abs(values.length - 5) < Math.abs(fallback.values.length - 5)) {
      fallback = t;
    }
  }
  return fallback ?? axisTicks(scale, barHeight, "y", false);
}

/** Widest label of a tick set, in px. */
export function widestLabel(t: Ticks): number {
  return t.labels.reduce((m, l) => Math.max(m, monoWidth(l)), 0);
}

/** Spacing of a linear tick set, or 0 when it has fewer than two ticks. */
export function tickStep(t: Ticks): number {
  return t.values.length >= 2 ? Math.abs(t.values[1] - t.values[0]) : 0;
}

/**
 * Linear ticks at a given spacing over the scale's domain — used to give both
 * axes of an equal-aspect plot the same step, so the grid cells are squares.
 */
export function ticksWithStep(scale: NumScale, step: number): Ticks {
  const [d0, d1] = scale.domain() as number[];
  const lo = Math.min(d0, d1);
  const hi = Math.max(d0, d1);
  if (!(step > 0) || !Number.isFinite(lo) || !Number.isFinite(hi)) return { values: [], labels: [] };
  const eps = step * 1e-9;
  const values: number[] = [];
  for (let k = Math.ceil((lo - eps) / step); k * step <= hi + eps && values.length < 200; k++) {
    // Rebuild from the integer index so 0.1-steps do not accumulate error.
    values.push(Number((k * step).toPrecision(12)));
  }
  const p = d3.precisionFixed(step);
  const maxAbs = values.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const fmt =
    maxAbs >= 1e6 || (maxAbs > 0 && maxAbs < 1e-3) ? formatNumber(".3~e") : formatNumber(`,.${p}f`);
  return { values, labels: values.map((v) => (v === 0 ? fmt(0) : fmt(v))) };
}
