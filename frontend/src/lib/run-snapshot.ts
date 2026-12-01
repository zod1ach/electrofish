/**
 * Snapshot building and labelling for the Run Builder.
 *
 * A "snapshot" is the file/batch data that is sent with a run and stored with it, so a run
 * keeps showing the exact parameters it used even after the source file is edited.
 */

import type { BatchFolder, ProjectFile, SweepParameter } from "@/types/project-files";
import type { BatchSnapshot, FileSnapshot, RunSnapshot } from "@/types/runs";
import {
  ALL_DC_PARAMS,
  CHOICE_LABELS,
  DC_CONFIG_ONLY,
  ALL_HVAC_PARAMS,
  HVAC_CORE_PARAMS,
  HVAC_MAGNETIC_PARAMS,
  type ParamDef,
} from "@/lib/shared-param-defs";
import { EARTH_FIELD_KEY, includesEarthField, isEarthOnlyKey } from "@/lib/earth-field";

/* ── Input reference ── */

export type RunInputRef =
  | { kind: "file"; file: ProjectFile }
  | { kind: "batch"; folder: BatchFolder; parentFile: ProjectFile };

/** Display label for an input (also stored on the run as `input_label`). */
export function inputLabel(input: RunInputRef): string {
  return input.kind === "file" ? input.file.name : input.folder.name;
}

/** The id stored on the run as `input_id`. */
export function inputId(input: RunInputRef): string {
  return input.kind === "file" ? input.file.id : input.folder.id;
}

/* ── Snapshot builders ── */

/**
 * Tolerant object coercion.
 *
 * Batch JSON columns are parsed at the source (`lib/batch-files.ts`), but
 * older snapshots stored with runs may still hold raw JSON strings, so the
 * readers below accept either shape.
 */
function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    if (!value.trim()) return null;
    try {
      const parsed: unknown = JSON.parse(value);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function asStringMap(value: unknown): Record<string, string> {
  const object = asObject(value);
  if (!object) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(object)) {
    if (v === null || v === undefined) continue;
    out[k] = typeof v === "string" ? v : String(v);
  }
  return out;
}

/**
 * Build the snapshot for a project file.
 *
 * `fileData` is the `file_data` JSON returned by `GET /files/{id}/data`
 * (`{ name, tag, magnetic, params }`). WMM files keep `mode`, `coordinates`
 * and `waypoints` inside `params`.
 */
export function buildFileSnapshot(
  file: ProjectFile,
  fileData: Record<string, unknown> | null | undefined,
): FileSnapshot {
  const data = fileData ?? {};
  return {
    kind: "file",
    category: file.category,
    sub_type: file.sub_type,
    name: typeof data.name === "string" && data.name ? data.name : file.name,
    tag: typeof data.tag === "string" ? data.tag : "",
    magnetic: data.magnetic === true,
    params: asStringMap(data.params),
  };
}

/** Build the snapshot for a batch folder. */
export function buildBatchSnapshot(
  folder: BatchFolder,
  parentFile: ProjectFile,
): BatchSnapshot {
  return {
    kind: "batch",
    name: folder.name,
    tag: folder.tag,
    cable_model_type: folder.cable_model_type,
    batch_mode: folder.batch_mode,
    total_runs: folder.total_runs,
    base_params: asStringMap(folder.base_params),
    sweep_config: folder.sweep_config ?? { parameters: [] },
    parent_file_name: parentFile.name,
  };
}

/** Type guard: is this snapshot a batch snapshot? */
export function isBatchSnapshot(
  snapshot: RunSnapshot | null | undefined,
): snapshot is BatchSnapshot {
  return !!snapshot && (snapshot as BatchSnapshot).kind === "batch";
}

/** Type guard: is this snapshot a file snapshot? */
export function isFileSnapshot(
  snapshot: RunSnapshot | null | undefined,
): snapshot is FileSnapshot {
  return !!snapshot && !isBatchSnapshot(snapshot);
}

/* ── Run naming ── */

/**
 * `"<input>: <analysis> <n>"` where n is one past the highest existing number
 * for the same input + analysis pair. Names in the older `"<input> · <analysis>
 * · #<n>"` form count towards the series, so it carries on from them.
 */
export function defaultRunName(
  inputLabelText: string,
  analysisLabel: string,
  existingRuns: ReadonlyArray<{ name: string }> | ReadonlyArray<string> = [],
): string {
  const prefix = `${inputLabelText}: ${analysisLabel} `;
  const older = `${inputLabelText} · ${analysisLabel} · #`;
  let max = 0;
  for (const entry of existingRuns) {
    const name = typeof entry === "string" ? entry : entry?.name;
    if (!name) continue;
    const rest = name.startsWith(prefix) ? name.slice(prefix.length) : name.startsWith(older) ? name.slice(older.length) : null;
    if (rest === null || !/^\d+$/.test(rest)) continue;
    const n = parseInt(rest, 10);
    if (n > max) max = n;
  }
  return `${prefix}${max + 1}`;
}

/** A run name split before its number ("…: Area map" and " 3"), so a truncated name keeps the number. */
export function splitRunNumber(name: string): { head: string; tail: string } {
  const m = /^(.*?)(\s*·\s*#\d+|\s#?\d+)$/.exec(name);
  return m && m[1] ? { head: m[1], tail: m[2] } : { head: name, tail: "" };
}

/* ── Parameter labelling ── */

export interface LabelledParam {
  key: string;
  label: string;
  unit: string;
  value: string;
}

/** WMM params are not in `shared-param-defs.ts` — small local map. */
const WMM_GRID_PARAMS: readonly ParamDef[] = [
  { key: "lon0", label: "Lon Min", unit: "\u00b0", default: "" },
  { key: "lon1", label: "Lon Max", unit: "\u00b0", default: "" },
  { key: "lat0", label: "Lat Min", unit: "\u00b0", default: "" },
  { key: "lat1", label: "Lat Max", unit: "\u00b0", default: "" },
  { key: "date", label: "Date", unit: "DD/MM/YYYY", default: "" },
];

const BATHYMETRY_PARAMS: readonly ParamDef[] = [
  { key: "lon0", label: "Lon Min", unit: "\u00b0", default: "" },
  { key: "lon1", label: "Lon Max", unit: "\u00b0", default: "" },
  { key: "lat0", label: "Lat Min", unit: "\u00b0", default: "" },
  { key: "lat1", label: "Lat Max", unit: "\u00b0", default: "" },
];

const WMM_LINE_PARAMS: readonly ParamDef[] = [
  { key: "n_points", label: "Interpolation Points", unit: "", default: 200 },
  { key: "date_line", label: "Date", unit: "DD/MM/YYYY", default: "" },
];

/**
 * Keys that are structural rather than numeric parameters — plus retired ones
 * (`N_calc`, fixed at 10; `t`, derived from the wire geometry; `R_h`, the
 * helix radius, derived from the conductor spacing; `dpi`, the image
 * resolution from when the server drew the plots), which older files still
 * carry but no calculation reads.
 */
export const HIDDEN_PARAM_KEYS = new Set([
  "mode", "coordinates", "waypoints", "name", "tag", "magnetic", "N_calc", "t", "R_h", "dpi",
]);

/**
 * Labels for keys a snapshot may carry that are not in `shared-param-defs.ts`.
 *
 * The second-circuit geometry (`circuit_separation`, `circuit_polarity`) is set
 * as a run option in `lib/analyses.ts`, and older runs may carry `pole_spacing`
 * as one too. They are listed so the File Info card never shows a raw
 * snake_case key with no unit beside it.
 */
const EXTRA_PARAM_LABELS: Record<string, { label: string; unit: string }> = {
  pole_spacing: { label: "Pole Spacing", unit: "m" },
  circuit_separation: { label: "Circuit Separation", unit: "m" },
  circuit_polarity: { label: "Second Circuit Polarity", unit: "" },
  z_pos: { label: "Axial Plane z", unit: "m" },
  eval_distance: { label: "Evaluation Distance", unit: "m" },
  // The DC form's map pin, where its Earth field was looked up.
  lat: { label: "Location Latitude", unit: "°" },
  lng: { label: "Location Longitude", unit: "°" },
};

/** Every cable parameter of any kind of cable file. */
const CABLE_PARAM_KEYS = new Set([...ALL_HVAC_PARAMS, ...HVAC_MAGNETIC_PARAMS, ...ALL_DC_PARAMS].map((p) => p.key));

/** The parameter definitions for a file of this kind (labels, units, choices). */
export function paramDefsFor(snapshot: FileSnapshot): readonly ParamDef[] {
  if (snapshot.category === "cable") {
    if (snapshot.sub_type === "dc_bipole") return ALL_DC_PARAMS;
    return snapshot.magnetic
      ? [...HVAC_CORE_PARAMS, ...HVAC_MAGNETIC_PARAMS]
      : HVAC_CORE_PARAMS;
  }
  if (snapshot.category === "wmm") {
    return snapshot.sub_type === "line" || snapshot.params.mode === "line"
      ? WMM_LINE_PARAMS
      : WMM_GRID_PARAMS;
  }
  if (snapshot.category === "bathymetry") return BATHYMETRY_PARAMS;
  return [];
}

function labelFrom(
  defs: readonly ParamDef[],
  params: Record<string, string>,
): LabelledParam[] {
  const out: LabelledParam[] = [];
  const seen = new Set<string>();
  const buried = params.buried === "true";
  const config = params.cable_config || "bipole";
  // A DC cable without the background field uses neither the Earth field nor
  // the cable direction nor its map pin; a file without the switch has it on.
  const dc = defs.some((d) => d.key === EARTH_FIELD_KEY);
  const earth = !dc || includesEarthField(params);
  for (const def of defs) {
    if (def.key === EARTH_FIELD_KEY) {
      seen.add(def.key);
      out.push({ key: def.key, label: def.label, unit: "", value: earth ? "Yes" : "No" });
      continue;
    }
    const raw = params[def.key];
    if (raw === undefined || raw === "") continue;
    if (!earth && isEarthOnlyKey(def.key)) {
      seen.add(def.key);
      continue;
    }
    seen.add(def.key);
    // The depth only means something for a buried cable.
    if (def.key === "burial_depth" && !buried) continue;
    // Nor does a bipole's pole spacing on a monopole, and so on.
    const only = DC_CONFIG_ONLY[def.key];
    if (only && !only.includes(config)) continue;
    const value =
      def.kind === "toggle"
        ? raw === "true"
          ? "Yes"
          : "No"
        : def.choices && CHOICE_LABELS[raw] && def.choices.some((c) => typeof c === "string")
          ? CHOICE_LABELS[raw]
          : raw;
    out.push({ key: def.key, label: def.label, unit: def.kind === "toggle" ? "" : def.unit, value });
  }
  // Anything the file carries that is not in the definitions, so nothing is
  // hidden, except parameters of another kind of file (the armour of a cable
  // that has none), which the calculation does not read.
  for (const [key, value] of Object.entries(params)) {
    if (seen.has(key) || HIDDEN_PARAM_KEYS.has(key) || CABLE_PARAM_KEYS.has(key) || value === "") continue;
    if (dc && !earth && isEarthOnlyKey(key)) continue;
    const extra = EXTRA_PARAM_LABELS[key];
    out.push({ key, label: extra?.label ?? key, unit: extra?.unit ?? "", value });
  }
  return out;
}

/** Labelled, unit-annotated parameters for a snapshot (file or batch base params). */
export function labelledParams(snapshot: RunSnapshot | null | undefined): LabelledParam[] {
  if (!snapshot) return [];
  if (isBatchSnapshot(snapshot)) {
    const defs = snapshot.cable_model_type === "dc_bipole" ? ALL_DC_PARAMS : ALL_HVAC_PARAMS;
    return labelFrom(defs, asStringMap(snapshot.base_params));
  }
  return labelFrom(paramDefsFor(snapshot), asStringMap(snapshot.params));
}

/* ── Batch swept axes ── */

/**
 * Swept parameter definitions of a batch snapshot.
 * Tolerant of older snapshots whose JSON columns are still raw strings.
 */
export function batchSweepParameters(
  snapshot: RunSnapshot | null | undefined,
): SweepParameter[] {
  if (!isBatchSnapshot(snapshot)) return [];
  const config = asObject(snapshot.sweep_config);
  const parameters = config?.parameters;
  return Array.isArray(parameters) ? (parameters as SweepParameter[]) : [];
}

export interface SweptAxis {
  key: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  count: number;
  values: number[];
}

/** Swept axes of a batch snapshot, for the File Info card. */
export function batchSweptAxes(snapshot: BatchSnapshot): SweptAxis[] {
  return batchSweepParameters(snapshot).map((p) => ({
    key: p.key,
    label: p.label || p.key,
    unit: p.unit ?? "",
    min: p.min,
    max: p.max,
    count: p.values?.length ?? 0,
    values: p.values ?? [],
  }));
}

/** Base params of a batch that are not swept (i.e. fixed for every run). */
export function batchFixedParams(snapshot: BatchSnapshot): LabelledParam[] {
  const swept = new Set(batchSweptAxes(snapshot).map((a) => a.key));
  return labelledParams(snapshot).filter((p) => !swept.has(p.key));
}
