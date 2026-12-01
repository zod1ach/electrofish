/**
 * Tick values and labels for a figure.
 *
 * Unlike the on-screen axes (`components/plot/ticks.ts`, a monospace font at
 * a fixed pixel size), a figure's ticks are spaced for its own font and size,
 * measured, and written for print: the true minus sign (−), no thousands
 * separator, and very large or small values as 2.5×10⁻³ rather than 2.5e-3.
 * Labels on one axis share one precision.
 *
 * Pure: text widths come from a `Measure` the caller supplies.
 */

import * as d3 from "d3";
import { logTickValues } from "@/components/plot/ticks";

export type NumScale = d3.ScaleContinuousNumeric<number, number>;

/** Width in points of `text` set at `sizePt`. */
export type Measure = (text: string, sizePt: number) => number;

export interface FigTicks {
  values: number[];
  labels: string[];
}

export const MINUS = "−";

const PRINT = d3.formatLocale({
  decimal: ".",
  thousands: "",
  grouping: [3],
  currency: ["", ""],
  minus: MINUS,
});

const SUP = ["⁰", "¹", "²", "³", "⁴", "⁵", "⁶", "⁷", "⁸", "⁹"];

export function superscript(n: number): string {
  const digits = String(Math.abs(n))
    .split("")
    .map((d) => SUP[Number(d)])
    .join("");
  return n < 0 ? `⁻${digits}` : digits;
}

/** `0.0025` → `2.5×10⁻³`; a mantissa of 1 is left out (`10⁻³`). */
export function sciLabel(v: number, digits: number): string {
  if (v === 0) return "0";
  const [mant, exp] = PRINT.format(`.${Math.max(0, digits - 1)}e`)(v).split("e");
  const e = Number(exp);
  const m = mant.replace(/\.?0+$/, "");
  if (m === "1") return `10${superscript(e)}`;
  if (m === `${MINUS}1`) return `${MINUS}10${superscript(e)}`;
  return `${m}×10${superscript(e)}`;
}

/** A value on its own (a colour range end, a readout), at `digits` significant figures. */
export function printNumber(v: number, digits = 4): string {
  if (!Number.isFinite(v)) return "";
  if (v === 0) return "0";
  const a = Math.abs(v);
  if (a >= 1e5 || a < 1e-3) return sciLabel(v, digits);
  return PRINT.format(`.${digits}~g`)(v);
}

const unique = (labels: string[]) => new Set(labels).size === labels.length;

/** Labels for linear ticks `step` apart, one precision for all of them. */
export function linearLabels(values: number[], step: number): string[] {
  const maxAbs = values.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  if (maxAbs === 0 || (maxAbs < 1e5 && maxAbs >= 1e-3)) {
    const fmt = PRINT.format(`.${d3.precisionFixed(step)}f`);
    // A tick a hair off zero is zero, not "−0.0".
    const labels = values.map((v) => fmt(Math.abs(v) < Math.abs(step) * 1e-9 ? 0 : v));
    if (unique(labels)) return labels;
  }
  for (let d = 1; d <= 8; d++) {
    const labels = values.map((v) => (Math.abs(v) < Math.abs(step) * 1e-9 ? "0" : sciLabel(v, d)));
    if (unique(labels)) return labels;
  }
  return values.map((v) => String(v));
}

/** A decade as 10ⁿ; anything else in plain print form. */
export function logLabel(v: number): string {
  if (!(v > 0)) return printNumber(v);
  const e = Math.log10(v);
  const r = Math.round(e);
  return Math.abs(e - r) < 1e-9 ? `10${superscript(r)}` : printNumber(v, 3);
}

/** Ticks `step` apart across the scale's domain. */
export function ticksForStep(scale: NumScale, step: number): FigTicks {
  const [d0, d1] = scale.domain() as [number, number];
  const lo = Math.min(d0, d1);
  const hi = Math.max(d0, d1);
  const values: number[] = [];
  if (step > 0 && Number.isFinite(step)) {
    const first = Math.ceil(lo / step - 1e-9);
    for (let k = first; k * step <= hi + Math.abs(step) * 1e-9 && values.length < 50; k++) {
      values.push(Number((k * step).toPrecision(12)));
    }
  }
  return { values, labels: linearLabels(values, step) };
}

/** The step between ticks (0 for fewer than two). */
export function stepOf(t: FigTicks): number {
  return t.values.length > 1 ? Math.abs(t.values[1] - t.values[0]) : 0;
}

/** True when neighbouring labels would touch on this axis. */
export function collides(
  scale: NumScale,
  t: FigTicks,
  orient: "x" | "y",
  sizePt: number,
  measure: Measure,
): boolean {
  for (let i = 1; i < t.values.length; i++) {
    const d = Math.abs(scale(t.values[i]) - scale(t.values[i - 1]));
    const need =
      orient === "x"
        ? (measure(t.labels[i], sizePt) + measure(t.labels[i - 1], sizePt)) / 2 + 0.8 * sizePt
        : 1.7 * sizePt;
    if (d < need) return true;
  }
  return false;
}

/**
 * Ticks for a colour bar whose scale is split at a middle value (domain
 * `[low, middle, high]`, each side filling half the bar). Each side gets round
 * ticks of its own, the middle value is always there once, and all labels share
 * one precision. Null when the scale is not split.
 */
export function splitScaleTicks(scale: NumScale, sizePt: number): FigTicks | null {
  const dom = scale.domain() as number[];
  if (dom.length !== 3) return null;
  const mid = dom[1];
  const minGap = 1.7 * sizePt;
  const steps: number[] = [];

  const side = (end: number): number[] => {
    const lo = Math.min(mid, end);
    const hi = Math.max(mid, end);
    const len = Math.abs(scale(end) - scale(mid));
    if (!(hi > lo) || !(len >= minGap)) return [];
    const sub = d3.scaleLinear([lo, hi], [0, 1]);
    const nMax = Math.max(1, Math.min(12, Math.round(len / (2.6 * sizePt))));
    for (let n = nMax; n >= 1; n--) {
      const step = d3.tickStep(lo, hi, n);
      const vals = ticksForStep(sub, step).values.filter((v) => Math.abs(v - mid) > step * 1e-6);
      if (!vals.length) continue;
      const px = [mid, ...vals].map((v) => scale(v)).sort((a, b) => a - b);
      let clear = true;
      for (let i = 1; i < px.length; i++) if (px[i] - px[i - 1] < minGap) clear = false;
      if (!clear) continue;
      steps.push(step);
      return vals;
    }
    return [];
  };

  const below = side(dom[0]);
  const above = side(dom[2]);
  const values = [...below, mid, ...above].sort((a, b) => a - b);
  const step = steps.length ? Math.min(...steps) : Math.abs(dom[2] - dom[0]) || 1;
  return { values, labels: linearLabels(values, step) };
}

/**
 * Ticks for an axis `lengthPt` long. Starts from about one tick per six
 * characters across (two and a half lines up) and drops the count until the
 * labels no longer touch; never fewer than two.
 */
export function figureTicks(
  scale: NumScale,
  lengthPt: number,
  orient: "x" | "y",
  log: boolean,
  sizePt: number,
  measure: Measure,
): FigTicks {
  if (log) {
    const values = logTickValues(scale);
    let t: FigTicks = { values, labels: values.map(logLabel) };
    for (let k = 2; collides(scale, t, orient, sizePt, measure) && t.values.length > 2; k++) {
      t = { values: values.filter((_, i) => i % k === 0), labels: values.filter((_, i) => i % k === 0).map(logLabel) };
    }
    return t;
  }
  const split = splitScaleTicks(scale, sizePt);
  if (split) return split;
  const [d0, d1] = scale.domain() as [number, number];
  const lo = Math.min(d0, d1);
  const hi = Math.max(d0, d1);
  if (!(hi > lo)) return { values: [lo], labels: linearLabels([lo], 1) };
  const per = orient === "x" ? 6 * sizePt : 2.6 * sizePt;
  let n = Math.max(2, Math.min(12, Math.round(lengthPt / per)));
  let best: FigTicks | null = null;
  for (; n >= 2; n--) {
    const step = d3.tickStep(lo, hi, n);
    const t = ticksForStep(scale, step);
    if (t.values.length < 2) continue;
    best = t;
    if (!collides(scale, t, orient, sizePt, measure)) return t;
  }
  return best ?? ticksForStep(scale, d3.tickStep(lo, hi, 2));
}

/** The widest label of a set, in points. */
export function widest(t: FigTicks, sizePt: number, measure: Measure): number {
  return t.labels.reduce((w, label) => Math.max(w, measure(label, sizePt)), 0);
}
