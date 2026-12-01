/**
 * A route profile's summary by distance and its stored samples, as CSV and
 * as the columns the summary table shows.
 */

import { DEFAULT_UNIT_PREFS, displayValue, type UnitPrefs } from "@/lib/unit-prefs";
import { resultField } from "@/lib/units";
import type { RoutePoint, RouteSummaryRow } from "@/types/runs";

/** A stored value and its unit as the viewer's unit preferences show them. */
export function shown(value: unknown, unit: string, prefs: UnitPrefs): { value: unknown; unit: string } {
  if (typeof value !== "number" || !Number.isFinite(value)) return { value, unit: displayValue(1, unit, prefs).unit };
  return displayValue(value, unit, prefs);
}

export interface SummaryColumn {
  key: keyof RouteSummaryRow;
  label: string;
  unit: string;
  digits: number;
}

export const SUMMARY_COLUMNS: SummaryColumn[] = [
  { key: "disturbed_m", label: "Disturbed length", unit: "m", digits: 4 },
  { key: "width_mean_m", label: "Mean width", unit: "m", digits: 4 },
  { key: "width_max_m", label: "Widest", unit: "m", digits: 4 },
  { key: "area_m2", label: "Disturbed area", unit: "m²", digits: 4 },
  { key: "seabed_max_angle_deg", label: "Direction change", unit: "°", digits: 3 },
  { key: "seabed_max_anomaly_nT", label: "Seabed |ΔF|", unit: "nT", digits: 4 },
  { key: "water_depth_min_m", label: "Shallowest", unit: "m", digits: 4 },
  { key: "water_depth_max_m", label: "Deepest", unit: "m", digits: 4 },
  { key: "surface_max_deviation_deg", label: "Compass deviation", unit: "°", digits: 3 },
  { key: "surface_max_cable_field_nT", label: "Surface cable field", unit: "nT", digits: 4 },
  { key: "surface_max_anomaly_nT", label: "Surface |ΔF|", unit: "nT", digits: 4 },
  { key: "sensor_max_deviation_deg", label: "Sensor deviation", unit: "°", digits: 3 },
  { key: "sensor_max_cable_field_nT", label: "Sensor cable field", unit: "nT", digits: 4 },
  { key: "sensor_max_anomaly_nT", label: "Sensor |ΔF|", unit: "nT", digits: 4 },
];

const SAMPLE_COLUMNS: (keyof RoutePoint)[] = [
  "distance_m", "lon", "lat", "bearing_deg", "slope_deg", "elevation_m", "water_depth_m",
  "cover_kind", "cover_m", "seabed_level_m", "earth_field_nT", "declination_deg", "inclination_deg",
  "field_angle_deg", "seabed_max_angle_deg", "seabed_width_m", "seabed_max_anomaly_nT",
  "surface_height_m", "surface_max_deviation_deg", "surface_max_angle_deg", "surface_cable_field_nT",
  "surface_max_anomaly_nT", "sensor_height_m", "sensor_max_deviation_deg", "sensor_max_angle_deg",
  "sensor_cable_field_nT", "sensor_max_anomaly_nT",
];

function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The summary rows as CSV, with the units in the header, in the viewer's units. */
export function summaryCsv(rows: RouteSummaryRow[], prefs: UnitPrefs = DEFAULT_UNIT_PREFS): string {
  const columns = SUMMARY_COLUMNS.filter((c) => rows.some((r) => r[c.key] !== undefined && r[c.key] !== null));
  const header = [
    "From (km)",
    "To (km)",
    "Samples",
    ...columns.map((c) => `${c.label} (${shown(null, c.unit, prefs).unit})`),
    "Installation",
  ];
  const lines = rows.map((r) =>
    [r.from_km, r.to_km, r.samples, ...columns.map((c) => shown(r[c.key], c.unit, prefs).value), r.installation ?? ""]
      .map(cell)
      .join(","),
  );
  return [header.join(","), ...lines].join("\n");
}

/** The stored samples as CSV: every column any sample has, in a fixed order, in the viewer's units. */
export function samplesCsv(points: RoutePoint[], prefs: UnitPrefs = DEFAULT_UNIT_PREFS): string {
  const keys = SAMPLE_COLUMNS.filter((k) => points.some((p) => p[k] !== undefined && p[k] !== null));
  const units = keys.map((k) => (k === "lon" || k === "lat" ? "°" : resultField(String(k)).unit));
  const header = keys.map((k, i) => {
    const label = k === "lon" ? "Longitude" : k === "lat" ? "Latitude" : resultField(String(k)).label;
    const unit = shown(null, units[i], prefs).unit;
    return unit ? `${label} (${unit})` : label;
  });
  return [
    header.map(cell).join(","),
    ...points.map((p) => keys.map((k, i) => cell(shown(p[k], units[i], prefs).value)).join(",")),
  ].join("\n");
}
