/**
 * A run's facts as labelled rows: the input file's parameters, the options it
 * ran with, its results and its provenance. The File info and Results tabs
 * draw them as key/value grids, and the run report prints them as tables, so
 * both say the same thing in the same words.
 *
 * Pure: no React, no DOM. Labels, units and precision come from
 * `lib/units.ts`, `lib/run-snapshot.ts` and the analysis catalogue.
 */

import { getAnalysis } from "@/lib/analyses";
import { batchFixedParams, batchSweptAxes, isBatchSnapshot, labelledParams } from "@/lib/run-snapshot";
import { earthFieldLeftOut } from "@/lib/earth-field";
import { phraseCase } from "@/lib/text-case";
import {
  displayResult,
  displayUnit,
  formatDistanceToLevel,
  formatNumberIn,
  formatResult,
  formatValue,
  humaniseKey,
  resultField,
} from "@/lib/units";
import type {
  AnalysisId,
  BatchSummary,
  ProvenanceWindow,
  Run,
  RunOptionValue,
  RunProvenance,
  RunSnapshot,
  SingleRunResults,
} from "@/types/runs";

export interface FactRow {
  key: string;
  label: string;
  /** Formatted value, without its unit. */
  value: string;
  unit?: string;
  /** Prose rather than a number (set in the text face, not mono). */
  plain?: boolean;
  /** Quiet: a default, an absent value. */
  muted?: boolean;
}

export interface FactGroup {
  title: string;
  rows: FactRow[];
  /** A sentence under the rows. */
  note?: string;
}

/**
 * "Cable Radius" → "Cable radius". Only plain capitalised words are lowered, so
 * acronyms (HVAC, WMM, B_EARTH_X), symbols and words with digits stay.
 */
export function sentenceCase(text: string): string {
  return text
    .split(" ")
    .map((word, i) => (i > 0 && /^[A-Z][a-z]+$/.test(word) ? word.toLowerCase() : word))
    .join(" ");
}

/* ── Input ── */

/** What kind of input a snapshot is: "HVAC", "DC cable", "WMM line", "Batch"… */
export function inputKindLabel(snapshot: RunSnapshot): string {
  if (isBatchSnapshot(snapshot)) return "Batch";
  if (snapshot.category === "cable") return snapshot.sub_type === "dc_bipole" ? "DC cable" : "HVAC";
  if (snapshot.category === "wmm") return snapshot.sub_type === "line" ? "WMM line" : "WMM grid";
  if (snapshot.category === "bathymetry") return "Bathymetry area";
  return snapshot.category ?? "File";
}

/** The input's parameters (a batch's fixed ones), labelled, with units. */
export function inputRows(snapshot: RunSnapshot | null | undefined): FactRow[] {
  if (!snapshot) return [];
  const params = isBatchSnapshot(snapshot) ? batchFixedParams(snapshot) : labelledParams(snapshot);
  return params.map((p) => ({
    key: p.key,
    label: sentenceCase(p.label),
    value: p.value === "" ? "—" : p.value,
    unit: p.value === "" ? undefined : p.unit || undefined,
  }));
}

/** A batch's swept axes: from → to, with the number of values. */
export function sweptAxisRows(snapshot: RunSnapshot | null | undefined): FactRow[] {
  if (!snapshot || !isBatchSnapshot(snapshot)) return [];
  return batchSweptAxes(snapshot).map((a) => ({
    key: a.key,
    label: sentenceCase(a.label),
    value: `${a.min} → ${a.max}`,
    unit: `${a.unit ? `${a.unit}, ` : ""}${a.count} Values`,
  }));
}

/* ── Options ── */

/** The run's options as labelled rows, in the analysis catalogue's own words and units. */
export function optionRows(run: Pick<Run, "analysis" | "options"> & { results?: Run["results"] }): FactRow[] {
  const fields = getAnalysis(run.analysis)?.options ?? [];
  // Options about the Earth's field are left out when the run did without it.
  const leftOut = earthFieldLeftOut(run.results as Record<string, unknown> | null | undefined);
  const earthOnly = new Set(fields.filter((f) => f.earthOnly).map((f) => f.key));
  return Object.entries(run.options ?? {})
    .filter(([key]) => !(leftOut && earthOnly.has(key)))
    .map(([key, value]: [string, RunOptionValue]) => {
    const field = fields.find((f) => f.key === key);
    const label = field?.label ?? (key === "subset_file_ids" ? "Subset" : humaniseKey(key));
    if (Array.isArray(value)) return { key, label, value: `${value.length} Selected`, plain: true };
    const text = String(value);
    if (text === "") return { key, label, value: "Auto (backend default)", plain: true, muted: true };
    const choice = field?.options?.find((o) => o.value === text);
    if (choice) return { key, label, value: choice.label, plain: true };
    const unit = field?.unit && field.type !== "date" ? field.unit : undefined;
    return { key, label, value: text, unit };
  });
}

/* ── Results ── */

/** Keys that never belong in the plain table. */
const HANDLED_SEPARATELY = new Set([
  "b_norm_definition",
  "distance_to_level_uT",
  "points",
  "explorer",
  "km_summary",
  "location_summary",
  "summary_kind",
  /* Said once, as a paragraph, when the background field was left out. */
  "earth_field_included",
]);

/** A list of records (route samples, a summary by distance): a table, never a row. */
function isRecordList(value: unknown): boolean {
  return Array.isArray(value) && value.some((item) => item !== null && typeof item === "object");
}

/** Candidates for the headline readout, in order of preference. */
export const HEADLINE_KEYS = [
  "max_bfield_uT",
  "max_cable_uT",
  "max_bipole_uT",
  "max_anomaly_nT",
  "max_cable_field_uT",
  "f_max",
];

const POLARISATION_GROUPS: { title: string; keys: string[] }[] = [
  { title: "Magnetic polarisation", keys: ["max_b_instantaneous_uT", "min_b_instantaneous_uT", "ellipticity"] },
  { title: "Electric polarisation", keys: ["max_e_instantaneous_Vm", "min_e_instantaneous_Vm", "e_ellipticity"] },
];

const ENVELOPE_KEYS = ["max_bfield_envelope_uT", "envelope_r_at_max_m", "envelope_z_at_max_m", "z_pos_m"];

/** One result as a row, its unit split from the number. */
export function resultRow(key: string, value: unknown): FactRow {
  const field = resultField(key);
  const label = field.label;
  if (typeof value === "number") {
    if (field.kind === "count" && Number.isFinite(value)) {
      return { key, label, value: Math.round(value).toLocaleString("en-GB") };
    }
    // In the viewer's units, as the Results tab shows it.
    const { text, unit } = displayResult(key, value);
    return { key, label, value: text, unit: text === "—" ? undefined : unit || undefined };
  }
  const { text } = formatResult(key, value);
  // A value that opens with a number ("5 m above the seabed") is already a
  // phrase; casing it would capitalise the word after the unit.
  if (typeof value === "string") return { key, label, value: /^[\d.+-]/.test(text) ? text : phraseCase(text), plain: true };
  return { key, label, value: text };
}

/**
 * The note under the headline. The backend's definition is written for a
 * script, so the one it sends today is said in words.
 */
export function definitionText(raw: string): string {
  if (raw.includes("sqrt(|Br|^2+|Bphi|^2+|Bz|^2)")) {
    return (
      "The phasor norm √(|Br|² + |Bφ|² + |Bz|²), an RMS-like magnitude. The true peak over a cycle is " +
      `reported as ${resultField("max_b_instantaneous_uT").label}.`
    );
  }
  return phraseCase(raw);
}

export interface ResultLayout {
  headline: FactRow | null;
  /** What the headline number is, in words. */
  definition: string | null;
  /** Summary, distance to level, polarisation, envelope — those that have rows. */
  groups: FactGroup[];
}

/** A single run's results laid out as the Results tab shows them. */
export function resultLayout(results: SingleRunResults | null | undefined): ResultLayout {
  const all = results ?? {};
  const raw = typeof all.b_norm_definition === "string" ? all.b_norm_definition.trim() : "";
  const definition = raw ? definitionText(raw) : null;
  const headlineKey = HEADLINE_KEYS.find((key) => all[key] !== undefined) ?? null;
  const headline = headlineKey ? resultRow(headlineKey, all[headlineKey]) : null;

  const grouped = new Set<string>([
    ...(headlineKey ? [headlineKey] : []),
    ...POLARISATION_GROUPS.flatMap((g) => g.keys),
    ...ENVELOPE_KEYS,
  ]);
  const pick = (keys: string[]) => keys.filter((key) => all[key] !== undefined).map((key) => resultRow(key, all[key]));

  const groups: FactGroup[] = [];
  const rest = Object.entries(all)
    .filter(([key, value]) => !HANDLED_SEPARATELY.has(key) && !grouped.has(key) && !isRecordList(value))
    .filter(([, value]) => !(value !== null && typeof value === "object" && !Array.isArray(value)) || formatDistanceToLevel(value).length > 0)
    .map(([key, value]) => resultRow(key, value));
  if (rest.length) groups.push({ title: "Summary", rows: rest });

  const levels = formatDistanceToLevel(all.distance_to_level_uT, 3);
  if (levels.length) {
    const rMaxText = formatValue(all.r_max_m ?? all.r_max, "m", 3);
    const rMax = rMaxText === "—" ? null : rMaxText;
    groups.push({
      title: "Distance to reference level",
      rows: levels.map((row) =>
        row.metres === null
          ? {
              key: String(row.level),
              label: `Distance to ${row.label}`,
              value: rMax ? `Not reached within ${rMax}` : "Not reached in the profile",
              plain: true,
              muted: true,
            }
          : { key: String(row.level), label: `Distance to ${row.label}`, value: formatValue(row.metres, "", 3), unit: "m" },
      ),
      note: `Measured from the cable axis along the radial profile${rMax ? `, searched out to ${rMax}` : ""}.`,
    });
  }
  for (const g of POLARISATION_GROUPS) {
    const rows = pick(g.keys);
    if (rows.length) groups.push({ title: g.title, rows });
  }
  const envelope = pick(ENVELOPE_KEYS);
  if (envelope.length) groups.push({ title: "Axial plane and envelope", rows: envelope });
  return { headline, definition, groups };
}

/* ── A route's summary by distance ── */

export interface FactTable {
  title: string;
  columns: { key: string; label: string; unit: string; numeric: boolean }[];
  rows: string[][];
  note?: string;
}

/** Headings of the summary-by-distance columns (`results.km_summary`). */
const ROUTE_SUMMARY_COLUMNS: Record<string, { label: string; unit: string }> = {
  from_km: { label: "From", unit: "km" },
  to_km: { label: "To", unit: "km" },
  samples: { label: "Samples", unit: "" },
  disturbed_m: { label: "Disturbed length", unit: "m" },
  width_mean_m: { label: "Mean disturbed width", unit: "m" },
  width_max_m: { label: "Largest disturbed width", unit: "m" },
  area_m2: { label: "Disturbed area", unit: "m²" },
  seabed_max_angle_deg: { label: "Seabed, largest direction change", unit: "°" },
  seabed_max_anomaly_nT: { label: "Seabed, largest ΔF", unit: "nT" },
  water_depth_min_m: { label: "Shallowest water", unit: "m" },
  water_depth_max_m: { label: "Deepest water", unit: "m" },
  land_m: { label: "On land", unit: "m" },
  surface_max_deviation_deg: { label: "Surface, largest compass deviation", unit: "°" },
  surface_max_cable_field_nT: { label: "Surface, largest cable field", unit: "nT" },
  surface_max_anomaly_nT: { label: "Surface, largest ΔF", unit: "nT" },
  sensor_max_deviation_deg: { label: "Sensor, largest compass deviation", unit: "°" },
  sensor_max_cable_field_nT: { label: "Sensor, largest cable field", unit: "nT" },
  sensor_max_anomaly_nT: { label: "Sensor, largest ΔF", unit: "nT" },
  installation: { label: "Installation", unit: "" },
};

/** A unit read off a key's suffix, for a column this module does not name. */
function unitOfKey(key: string): string {
  const m = /_(km|m2|m|deg|nT|uT|Vm|pct)$/.exec(key);
  if (!m) return "";
  return { km: "km", m2: "m²", m: "m", deg: "°", nT: "nT", uT: "µT", Vm: "V/m", pct: "%" }[m[1]] ?? "";
}

/** A route profile's summary by distance as a table, or null when the run has none. */
export function routeSummaryTable(results: SingleRunResults | null | undefined): FactTable | null {
  const rows = results?.km_summary;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const records = (rows as unknown[]).filter(
    (r): r is Record<string, unknown> => r !== null && typeof r === "object" && !Array.isArray(r),
  );
  const keys: string[] = [];
  for (const record of records) for (const key of Object.keys(record)) if (!keys.includes(key)) keys.push(key);
  const columns = keys.map((key) => {
    const known = ROUTE_SUMMARY_COLUMNS[key];
    const numeric = records.some((r) => typeof r[key] === "number");
    const stored = known?.unit ?? unitOfKey(key);
    return { key, label: known?.label ?? humaniseKey(key), unit: displayUnit(stored), stored, numeric };
  });
  const cell = (value: unknown, stored: string) =>
    typeof value === "number"
      ? formatNumberIn(value, stored, 4)
      : value === null || value === undefined || value === ""
        ? "—"
        : phraseCase(String(value));
  const bin = typeof results?.summary_bin_km === "number" ? formatValue(results.summary_bin_km, "", 3) : null;
  return {
    title: "Summary by distance",
    columns: columns.map(({ stored: _stored, ...c }) => c),
    rows: records.map((r) => columns.map((c) => cell(r[c.key], c.stored))),
    note: bin ? `Stretches of ${bin} km along the route.` : undefined,
  };
}

/** A batch run's summary numbers. */
export function batchSummaryRows(summary: BatchSummary | null | undefined): FactRow[] {
  if (!summary) return [];
  const keys: (keyof BatchSummary)[] = [
    "total",
    "done",
    "failed",
    "cancelled",
    "peak_b_max",
    "peak_b_min",
    "peak_e_max",
    "peak_e_min",
  ];
  return keys.filter((key) => summary[key] !== undefined && summary[key] !== null).map((key) => resultRow(key, summary[key]));
}

/* ── Provenance ── */

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** A WMM release date, ISO or pygeomag's US form, as `13 Nov 2024`. */
export function releaseDateLabel(raw: string | undefined): string | null {
  const text = (raw || "").trim();
  if (!text) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  let year: number, month: number, day: number;
  if (iso) [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (us) [month, day, year] = [Number(us[1]), Number(us[2]), Number(us[3])];
  else return text;
  if (month < 1 || month > 12 || day < 1 || day > 31) return text;
  return `${day} ${MONTH_ABBR[month - 1]} ${year}`;
}

/** `"WMM-2025, 2025.0 – 2030.0, released 13 Nov 2024"`. */
export function wmmSummary(wmm: RunProvenance["wmm"] | undefined): string {
  if (!wmm) return "—";
  if (wmm.error) return `Unavailable: ${wmm.error}`;
  const span = wmm.valid_from != null && wmm.valid_to != null ? `valid ${wmm.valid_from} – ${wmm.valid_to}` : null;
  const released = releaseDateLabel(wmm.release_date ?? wmm.release_date_raw);
  return [wmm.model, span, released ? `released ${released}` : null].filter(Boolean).join(", ");
}

const PACKAGE_NAMES: Record<string, string> = {
  fastapi: "FastAPI",
  numpy: "NumPy",
  pydantic: "Pydantic",
  scipy: "SciPy",
  uvicorn: "Uvicorn",
};

function shortPython(text: string | undefined): string {
  if (!text) return "—";
  return text.trim().split(/\s+/)[0] || text.trim();
}

function windowRows(win: ProvenanceWindow | undefined): FactRow[] {
  if (!win) return [];
  const rows: FactRow[] = [];
  if (win.mesh) rows.push({ key: "mesh", label: "Mesh", value: phraseCase(win.mesh), plain: true });
  else if (win.grid_size != null) rows.push({ key: "grid", label: "Grid", value: String(win.grid_size) });
  if (win.x_min != null && win.x_max != null) {
    rows.push({ key: "x", label: "x range", value: `${formatValue(win.x_min, "", 4)} → ${formatValue(win.x_max, "", 4)}`, unit: "m" });
  }
  if (win.y_min != null && win.y_max != null) {
    rows.push({ key: "y", label: "y range", value: `${formatValue(win.y_min, "", 4)} → ${formatValue(win.y_max, "", 4)}`, unit: "m" });
  }
  if (win.r_max != null) rows.push({ key: "r", label: "Radial profile r max", value: formatValue(win.r_max, "", 4), unit: "m" });
  if (win.z_pos != null) rows.push({ key: "z", label: "Axial plane z", value: formatValue(win.z_pos, "", 4), unit: "m" });
  return rows;
}

export interface ProvenanceFacts {
  recordedAt: string | null;
  warnings: string[];
  groups: FactGroup[];
}

/** The provenance record as the File info tab shows it, or null when the run has none. */
export function provenanceFacts(run: Pick<Run, "analysis" | "endpoint" | "provenance">): ProvenanceFacts | null {
  const p = run.provenance;
  if (!p) return null;
  const analysisId = (p.analysis || run.analysis) as AnalysisId;
  const def = getAnalysis(analysisId);
  const packages = p.packages ?? {};
  const model: FactRow[] = [
    { key: "wmm", label: "Geomagnetic model", value: wmmSummary(p.wmm), plain: true },
    {
      key: "date",
      label: "Date used",
      value: p.resolved_date || "Not applicable",
      plain: !p.resolved_date,
      muted: !p.resolved_date,
    },
    { key: "ncalc", label: "Harmonics", value: p.N_calc == null ? "—" : Math.round(p.N_calc).toLocaleString("en-GB") },
    { key: "analysis", label: "Analysis", value: def ? `${def.label} (${analysisId})` : String(analysisId), plain: true },
    { key: "endpoint", label: "Endpoint", value: p.endpoint || run.endpoint || "—" },
    { key: "workers", label: "Batch workers", value: p.batch_workers ? String(p.batch_workers) : "1 (single run)" },
  ];
  const build: FactRow[] = [
    { key: "app", label: "App version", value: p.app_version || "—" },
    { key: "python", label: "Python", value: shortPython(p.python) },
    { key: "platform", label: "Platform", value: p.platform || "—", plain: true },
    ...Object.keys(packages)
      .sort()
      .map((name) => ({ key: `pkg-${name}`, label: PACKAGE_NAMES[name] ?? name, value: packages[name] || "—" })),
  ];
  const window = windowRows(p.resolved_window);
  const groups: FactGroup[] = [{ title: "Model and computation", rows: model }];
  groups.push(window.length ? { title: "Window actually used", rows: window } : { title: "Window actually used", rows: [], note: "Not recorded." });
  groups.push({ title: "Build", rows: build });
  return { recordedAt: p.recorded_at ?? null, warnings: p.geometry_warnings ?? [], groups };
}
