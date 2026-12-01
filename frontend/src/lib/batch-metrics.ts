/**
 * The numbers a batch run records for each member, and what they are called.
 *
 * Every batch item keeps its peak |B| and |E| (`peak_b`, `peak_e`) and every
 * finite scalar of its results in `metrics`, with `distance_to_level_uT`
 * flattened to `distance_to_level_uT.<level>`. Batch runs stored before
 * `metrics` existed carry only the peaks; everything here reads both kinds.
 *
 * Labels and units come from `lib/units.ts`, so a metric is named the same in
 * the summary charts, the item table and the CSV.
 */

import { displayValue, getUnitPrefs, type UnitPrefs } from "@/lib/unit-prefs";
import { displayUnit, resultField, type ResultFieldDef } from "@/lib/units";

/** One member of a batch run: a summary series point or a run item. */
export interface MetricPoint {
  params?: Record<string, number | string> | null;
  peak_b?: number | null;
  peak_e?: number | null;
  metrics?: Record<string, number | null> | null;
  run_number?: number | null;
  status?: string;
}

/** The two peaks every batch item has stored from the start. */
export const PEAK_METRICS = ["peak_b", "peak_e"] as const;

/**
 * Results never offered as a metric to chart: the peaks again under their
 * calculator names, and numbers describing the computation, not the field.
 */
const NOT_OFFERED = new Set([
  "max_bfield_uT",
  "max_cable_uT",
  "max_bipole_uT",
  "max_efield_Vm",
  "harmonics",
  "mesh_nodes",
  "mesh_surface_step_m",
  "r_max_m",
]);

const LEVEL_PREFIX = "distance_to_level_uT.";

/** Label, unit and precision of a metric key, including the flattened levels. */
export function metricField(key: string, prefs: UnitPrefs = getUnitPrefs()): ResultFieldDef {
  if (key.startsWith(LEVEL_PREFIX)) {
    const raw = key.slice(LEVEL_PREFIX.length);
    const level = Number(raw);
    // The level is in µT; it is named in the viewer's unit.
    const shown = Number.isFinite(level) ? displayValue(level, "µT", prefs) : null;
    const text = shown ? `${Number(shown.value.toPrecision(6))} ${shown.unit}` : `${raw} µT`;
    return { label: `Distance to ${text}`, unit: "m", precision: 3, kind: "distance" };
  }
  return resultField(key);
}

/** "Peak |B| (µT)", or the bare label for a dimensionless metric. */
export function metricLabelWithUnit(key: string): string {
  const field = metricField(key);
  return field.unit ? `${field.label} (${field.unit})` : field.label;
}

/** The value of `key` on one member, or null when it has none. */
export function metricValue(point: MetricPoint, key: string): number | null {
  const raw =
    key === "peak_b" ? point.peak_b : key === "peak_e" ? point.peak_e : point.metrics?.[key];
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

/** Every metric key any member recorded, in the order the results list them. */
export function metricKeys(points: readonly MetricPoint[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const point of points) {
    for (const key of Object.keys(point.metrics ?? {})) {
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

function isConstant(values: number[]): boolean {
  const first = values[0];
  const scale = Math.max(...values.map((v) => Math.abs(v)), 1e-300);
  return values.every((v) => Math.abs(v - first) <= scale * 1e-12);
}

export interface MetricOption {
  key: string;
  label: string;
  unit: string;
}

/**
 * The metrics worth charting for this batch: the peaks first (when any member
 * has them), then every recorded result that changes from member to member.
 * A result that is the same for every member says nothing about the sweep.
 */
export function metricOptions(points: readonly MetricPoint[]): MetricOption[] {
  const keys: string[] = PEAK_METRICS.filter((key) =>
    points.some((p) => metricValue(p, key) !== null),
  );
  for (const key of metricKeys(points)) {
    if (NOT_OFFERED.has(key)) continue;
    const values = points.map((p) => metricValue(p, key)).filter((v): v is number => v !== null);
    if (values.length === 0) continue;
    if (values.length > 1 && isConstant(values)) continue;
    keys.push(key);
  }
  return keys.map((key) => {
    const field = metricField(key);
    return { key, label: field.label, unit: displayUnit(field.unit) };
  });
}
