/**
 * One-at-a-time (sensitivity) batches.
 *
 * A sensitivity batch holds 2N + 1 members: the parent file's values, then
 * each chosen parameter at its low and at its high value with every other one
 * at base. The batch keeps the design in `sweep_config` (`design:
 * "one_at_a_time"`, `sensitivity: [{key, low, base, high, …}]`) and a batch
 * run copies it into its summary, so the explorer and the run's charts know
 * which member moved which parameter.
 *
 * Pure functions only: the wizard's low/high (a mirror of the backend's
 * `resolve_sensitivity_axes`, so a problem shows before the request), which
 * member is which, and the tornado with its elasticities.
 */

import { metricValue, type MetricPoint } from "@/lib/batch-metrics";

export const ONE_AT_A_TIME = "one_at_a_time";

export type SensitivityMode = "percent" | "absolute";

/** The ± percentage a new row starts with. */
export const DEFAULT_PERCENT = 10;
/** The largest percentage the backend accepts. */
export const MAX_PERCENT = 100;

/** One varied parameter, as stored in `sweep_config.sensitivity`. */
export interface SensitivityAxis {
  key: string;
  label: string;
  unit: string;
  mode: SensitivityMode;
  /** The ± percentage, or null for absolute low/high values. */
  percent: number | null;
  low: number;
  base: number;
  high: number;
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      return asObject(JSON.parse(value));
    } catch {
      return null;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finite(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * The varied parameters of a one-at-a-time batch, read from its
 * `sweep_config` or from a batch run's summary (both carry `design` and
 * `sensitivity`). Null for any other batch.
 */
export function sensitivityAxes(source: unknown): SensitivityAxis[] | null {
  const config = asObject(source);
  if (!config || config.design !== ONE_AT_A_TIME || !Array.isArray(config.sensitivity)) return null;
  const axes: SensitivityAxis[] = [];
  for (const raw of config.sensitivity) {
    const item = asObject(raw);
    if (!item || typeof item.key !== "string") continue;
    const low = finite(item.low);
    const base = finite(item.base);
    const high = finite(item.high);
    if (low === null || base === null || high === null) continue;
    axes.push({
      key: item.key,
      label: typeof item.label === "string" && item.label ? item.label : item.key,
      unit: typeof item.unit === "string" ? item.unit : "",
      mode: item.mode === "absolute" ? "absolute" : "percent",
      percent: finite(item.percent),
      low,
      base,
      high,
    });
  }
  return axes.length > 0 ? axes : null;
}

/** 2N + 1 members for N usable parameters; nothing to generate without one. */
export function sensitivityMemberCount(parameters: number): number {
  return parameters > 0 ? 2 * parameters + 1 : 0;
}

/** Rounded to 12 significant figures, as the backend stores a computed bound. */
export function tidy(value: number): number {
  return Number(value.toPrecision(12));
}

export interface BoundsInput {
  mode: SensitivityMode;
  percent: string;
  low: string;
  high: string;
}

export type Bounds =
  | { low: number; high: number; error: null }
  | { low: null; high: null; error: string };

const problem = (error: string): Bounds => ({ low: null, high: null, error });

function parseNumber(text: string): number | null {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/**
 * The low and high values of one row, or why there are none yet. The rules
 * are the backend's: a percentage of a base of 0 changes nothing, and
 * absolute values need low below high, both different from the base.
 */
export function sensitivityBounds(base: number | null, input: BoundsInput): Bounds {
  if (base === null || !Number.isFinite(base)) {
    return problem("The parent file has no value for this parameter");
  }
  if (input.mode === "percent") {
    const percent = parseNumber(input.percent);
    if (percent === null || percent <= 0) return problem("Enter a percentage above 0");
    if (percent > MAX_PERCENT) return problem(`Keep the percentage at ${MAX_PERCENT} or below`);
    const delta = (Math.abs(base) * percent) / 100;
    if (delta === 0) {
      return problem("The base value is 0, so a percentage does not change it. Give a low and a high");
    }
    return { low: tidy(base - delta), high: tidy(base + delta), error: null };
  }
  const low = parseNumber(input.low);
  const high = parseNumber(input.high);
  if (low === null || high === null) return problem("Enter a low and a high value");
  if (low >= high) return problem("The low value must be below the high value");
  if (low === base || high === base) {
    return problem("The low and high values must both differ from the base value");
  }
  return { low, high, error: null };
}

/* ── Which member is which ── */

export type OatLevel = "base" | "low" | "high";

export interface OatRole {
  /** The parameter that moved, or null for the base member. */
  key: string | null;
  level: OatLevel;
}

function close(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
}

/**
 * The role of one member: the base (every parameter at base) or one
 * parameter at its low or high value. Null when the member's parameters do
 * not fit the design (a parameter missing, or more than one moved).
 */
export function oatRole(
  params: Record<string, number | string> | null | undefined,
  axes: readonly SensitivityAxis[],
): OatRole | null {
  if (!params) return null;
  const moved: { axis: SensitivityAxis; value: number }[] = [];
  for (const axis of axes) {
    const value = finite(params[axis.key]);
    if (value === null) return null;
    if (!close(value, axis.base)) moved.push({ axis, value });
  }
  if (moved.length === 0) return { key: null, level: "base" };
  if (moved.length > 1) return null;
  const { axis, value } = moved[0];
  const level: OatLevel = close(value, axis.low)
    ? "low"
    : close(value, axis.high)
      ? "high"
      : value < axis.base
        ? "low"
        : "high";
  return { key: axis.key, level };
}

/* ── Tornado ── */

export interface TornadoRow {
  key: string;
  label: string;
  unit: string;
  /** Parameter values. */
  low: number;
  base: number;
  high: number;
  /** The metric with this parameter at its low and at its high value. */
  metricLow: number | null;
  metricHigh: number | null;
  /** Change from the base metric, in % of it (null without a base or at 0). */
  changeLowPct: number | null;
  changeHighPct: number | null;
  /** |metric at high − metric at low|; a missing side counts as the base. */
  swing: number | null;
  /**
   * (ΔM / M) / (Δp / p) between the low and the high member: the % change of
   * the metric per % change of the parameter. A missing side counts as the
   * base; null when the base metric or the base parameter is 0.
   */
  elasticity: number | null;
}

export interface TornadoData {
  metric: string;
  /** The metric on the base member. */
  metricBase: number | null;
  /** Largest swing first; parameters with no result at all last. */
  rows: TornadoRow[];
}

/** Tornado rows for `metric` over the members of a one-at-a-time batch. */
export function tornadoData(
  points: readonly MetricPoint[],
  axes: readonly SensitivityAxis[],
  metric: string,
): TornadoData {
  let metricBase: number | null = null;
  const sides = new Map<string, { low: number | null; high: number | null }>();
  for (const axis of axes) sides.set(axis.key, { low: null, high: null });

  for (const point of points) {
    const value = metricValue(point, metric);
    if (value === null) continue;
    const role = oatRole(point.params, axes);
    if (!role) continue;
    if (role.key === null) {
      if (metricBase === null) metricBase = value;
      continue;
    }
    const side = sides.get(role.key);
    if (side && role.level !== "base" && side[role.level] === null) side[role.level] = value;
  }

  const pct = (value: number | null): number | null =>
    value === null || metricBase === null || metricBase === 0
      ? null
      : ((value - metricBase) / Math.abs(metricBase)) * 100;

  const rows = axes.map((axis, order): TornadoRow & { order: number } => {
    const { low: metricLow, high: metricHigh } = sides.get(axis.key) ?? { low: null, high: null };
    const lowEnd = metricLow ?? metricBase;
    const highEnd = metricHigh ?? metricBase;
    const anySide = metricLow !== null || metricHigh !== null;
    const swing = anySide && lowEnd !== null && highEnd !== null ? Math.abs(highEnd - lowEnd) : null;

    const pLow = metricLow !== null ? axis.low : axis.base;
    const pHigh = metricHigh !== null ? axis.high : axis.base;
    const elasticity =
      anySide &&
      lowEnd !== null &&
      highEnd !== null &&
      metricBase !== null &&
      metricBase !== 0 &&
      axis.base !== 0 &&
      pHigh !== pLow
        ? ((highEnd - lowEnd) / metricBase) / ((pHigh - pLow) / axis.base)
        : null;

    return {
      key: axis.key,
      label: axis.label,
      unit: axis.unit,
      low: axis.low,
      base: axis.base,
      high: axis.high,
      metricLow,
      metricHigh,
      changeLowPct: pct(metricLow),
      changeHighPct: pct(metricHigh),
      swing,
      elasticity,
      order,
    };
  });

  rows.sort((a, b) => {
    if (a.swing === null || b.swing === null) {
      return a.swing === b.swing ? a.order - b.order : a.swing === null ? 1 : -1;
    }
    return b.swing - a.swing || a.order - b.order;
  });

  return { metric, metricBase, rows: rows.map(({ order: _order, ...row }) => row) };
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "number" ? (Number.isFinite(value) ? String(value) : "") : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * The tornado with its metric multiplied by `k`: a stored unit shown in
 * another (µT as mG). Changes in % and elasticities do not change.
 */
export function scaleTornado(data: TornadoData, k: number): TornadoData {
  if (k === 1) return data;
  const mul = (v: number | null) => (v === null ? null : v * k);
  return {
    ...data,
    metricBase: mul(data.metricBase),
    rows: data.rows.map((r) => ({
      ...r,
      metricLow: mul(r.metricLow),
      metricHigh: mul(r.metricHigh),
      swing: r.swing === null ? null : Math.abs(r.swing * k),
    })),
  };
}

/** The tornado's table as CSV, one row per parameter in tornado order. */
export function tornadoCsv(data: TornadoData, metricLabel: string, metricUnit: string): string {
  const unit = metricUnit ? ` (${metricUnit})` : "";
  const header = [
    "Parameter",
    "Key",
    "Unit",
    "Low",
    "Base",
    "High",
    `${metricLabel} at low${unit}`,
    `${metricLabel} at base${unit}`,
    `${metricLabel} at high${unit}`,
    "Change at low (%)",
    "Change at high (%)",
    `Swing${unit}`,
    "Elasticity",
  ];
  const lines = [header.map(csvCell).join(",")];
  for (const row of data.rows) {
    lines.push(
      [
        row.label,
        row.key,
        row.unit,
        row.low,
        row.base,
        row.high,
        row.metricLow,
        data.metricBase,
        row.metricHigh,
        row.changeLowPct,
        row.changeHighPct,
        row.swing,
        row.elasticity,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  return lines.join("\n");
}
