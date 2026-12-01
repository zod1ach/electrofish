/**
 * The project summary: one row per run with its headline numbers.
 *
 * Rows come from `GET /runs/summary` (the light run row plus `summary`, the
 * headline keys of the run's stored results). This module decides which of
 * those numbers a run of each kind shows, how they read, how the table sorts
 * and what goes into the CSV. Labels, units and precision come from
 * `lib/units.ts`, so a number reads the same here as on the Results tab.
 *
 * Pure (no DOM), so `lib/__tests__/project-summary.test.ts` can pin it down.
 */

import type { AnalysisId, RunStatus, RunSummary } from "@/types/runs";
import { ANALYSES, getAnalysis, MESH_PRESETS } from "./analyses";
import { csvNumberIn, displayUnit, formatDistanceToLevel, formatNumberIn, formatValue, resultField } from "./units";

/** A row of `GET /runs/summary`. */
export type SummaryRun = RunSummary & { summary?: Record<string, unknown> | null };

/** One headline number of a run. */
export interface Headline {
  /** Column key: a result key, or `distance_to_level_uT` for the first level. */
  key: string;
  label: string;
  unit: string;
  /** The number, for sorting and the CSV; null when there is none. */
  value: number | null;
  /** How it reads in the table, unit included. */
  text: string;
}

/** Result keys shown for each kind of run, in column order. */
const HEADLINE_KEYS: Record<AnalysisId, readonly string[]> = {
  "hvac-cross-section": ["max_bfield_uT", "max_efield_Vm", "distance_to_level_uT"],
  "dc-cross-section": ["max_cable_uT", "max_angle_seabed_deg"],
  "dc-route-profile": ["seabed_width_max_m", "surface_max_deviation_deg", "seabed_max_angle_deg"],
  "dc-area-map": ["surface_deviation_max_deg", "seabed_width_max_m", "surface_field_max_nT"],
  "wmm-grid-map": ["f_max", "f_min"],
  "wmm-line-profile": ["f_max", "f_min"],
  "bathymetry-map": ["water_depth_max_m", "elevation_max_m"],
  "batch-sweep": ["items", "peak_b_range"],
};

/** Families whose analyses share a catalogue label ("Cross-section field map"). */
const FAMILY: Partial<Record<AnalysisId, string>> = {
  "hvac-cross-section": "HVAC",
  "dc-cross-section": "DC",
};

/**
 * The analysis as the summary names it: the catalogue label, with the cable
 * kind in front when two analyses share one ("DC cross-section field map").
 */
export function summaryAnalysisLabel(id: AnalysisId | string): string {
  const def = getAnalysis(id as AnalysisId);
  if (!def) return String(id);
  const shared = ANALYSES.filter((a) => a.label === def.label).length > 1;
  const family = FAMILY[def.id];
  if (!shared || !family) return def.label;
  return `${family} ${def.label.charAt(0).toLowerCase()}${def.label.slice(1)}`;
}

/** "Standard", "Fine", "Ultra" for a map run; "" when the run has no mesh. */
export function meshLabel(run: SummaryRun): string {
  if (run.analysis !== "hvac-cross-section" && run.analysis !== "dc-cross-section") return "";
  const preset = String(run.options?.mesh ?? run.summary?.mesh_preset ?? "").trim();
  if (!preset) return "";
  const choice = MESH_PRESETS.find((p) => p.value === preset);
  const label = choice ? choice.label.split(" (")[0] : preset;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** "Done", "Failed", "Running 3 of 9"… */
export function statusLabel(run: Pick<RunSummary, "status" | "progress_done" | "progress_total">): string {
  switch (run.status) {
    case "queued":
      return "Queued";
    case "running":
      return run.progress_total > 1 ? `Running ${run.progress_done} of ${run.progress_total}` : "Running";
    case "error":
      return "Failed";
    case "cancelled":
      return "Stopped";
    default:
      return "Done";
  }
}

const STATUS_ORDER: Record<RunStatus, number> = { running: 0, queued: 1, error: 2, cancelled: 3, done: 4 };

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A result in the viewer's units: its value, unit and text all converted. */
function plain(key: string, value: unknown): Headline {
  const field = resultField(key);
  const number = finite(value);
  return {
    key,
    label: field.label,
    unit: displayUnit(field.unit),
    value: finite(csvNumberIn(number, field.unit)),
    text: formatValue(number, field.unit, field.precision),
  };
}

/** Distance at which |B| falls to the first (lowest) level, e.g. "Distance to 1 µT". */
function distanceHeadline(results: Record<string, unknown>): Headline {
  const rows = formatDistanceToLevel(results.distance_to_level_uT);
  const first = rows[0];
  if (!first) {
    return { key: "distance_to_level_uT", label: "Distance to level", unit: "m", value: null, text: "—" };
  }
  const reach = finite(results.r_max_m);
  const text =
    first.metres === null
      ? reach === null
        ? "Not reached"
        : `Not reached within ${formatValue(reach, "m", 3)}`
      : first.text;
  return { key: "distance_to_level_uT", label: `Distance to ${first.label}`, unit: "m", value: first.metres, text };
}

/** The headline numbers of one run, in column order. Empty while it has no results. */
export function headlines(run: SummaryRun): Headline[] {
  const results = run.summary ?? {};
  const keys = HEADLINE_KEYS[run.analysis as AnalysisId] ?? [];
  const out: Headline[] = [];
  for (const key of keys) {
    if (key === "distance_to_level_uT") {
      if (results.distance_to_level_uT !== undefined) out.push(distanceHeadline(results));
      continue;
    }
    if (key === "max_cable_uT") {
      const value = results.max_cable_uT ?? results.max_bipole_uT;
      if (value !== undefined) out.push({ ...plain("max_cable_uT", value) });
      continue;
    }
    if (key === "items") {
      const total = finite(results.total);
      if (total === null) continue;
      const done = finite(results.done) ?? 0;
      const failed = finite(results.failed) ?? 0;
      out.push({
        key: "items",
        label: "Items done",
        unit: "",
        value: done,
        text: failed > 0 ? `${done} of ${total}, ${failed} failed` : `${done} of ${total}`,
      });
      continue;
    }
    if (key === "peak_b_range") {
      const low = finite(results.peak_b_min);
      const high = finite(results.peak_b_max);
      if (low === null && high === null) continue;
      const unit = resultField("peak_b_max").unit;
      out.push({
        key: "peak_b_range",
        label: "Peak |B| range",
        unit: displayUnit(unit),
        value: finite(csvNumberIn(high, unit)),
        text:
          low !== null && high !== null && low !== high
            ? `${formatNumberIn(low, unit)} to ${formatValue(high, unit)}`
            : formatValue(high ?? low, unit),
      });
      continue;
    }
    if (results[key] !== undefined) out.push(plain(key, results[key]));
  }
  return out;
}

/** The headline columns for a set of rows: every key any of them shows, in first-seen order. */
export function headlineColumns(runs: readonly SummaryRun[]): { key: string; label: string; unit: string }[] {
  const seen = new Map<string, { key: string; label: string; unit: string }>();
  for (const run of runs) {
    for (const h of headlines(run)) {
      const known = seen.get(h.key);
      if (!known) seen.set(h.key, { key: h.key, label: h.label, unit: h.unit });
      /* Runs reporting different first levels share one, more general, column. */
      else if (h.key === "distance_to_level_uT" && known.label !== h.label) known.label = "Distance to the lowest level";
    }
  }
  return [...seen.values()];
}

/** The time a row is dated by: when it finished, else when it was created. */
export function rowTime(run: SummaryRun): string {
  return run.finished_at ?? run.created_at ?? "";
}

export type SortDir = "asc" | "desc";

/** The fixed columns the table sorts by; any other key is a headline key. */
export type SummarySortKey = "name" | "input" | "analysis" | "status" | "finished" | "mesh" | (string & {});

function sortValue(run: SummaryRun, key: SummarySortKey): string | number | null {
  switch (key) {
    case "name":
      return run.name;
    case "input":
      return run.input_label || "";
    case "analysis":
      return summaryAnalysisLabel(run.analysis);
    case "status":
      return STATUS_ORDER[run.status] ?? 9;
    case "finished": {
      const t = Date.parse(rowTime(run));
      return Number.isFinite(t) ? t : null;
    }
    case "mesh":
      return meshLabel(run) || null;
    default:
      return headlines(run).find((h) => h.key === key)?.value ?? null;
  }
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Rows sorted by one column. Blanks always go last, whichever way it runs. */
export function sortRuns(runs: readonly SummaryRun[], key: SummarySortKey, dir: SortDir): SummaryRun[] {
  const sign = dir === "asc" ? 1 : -1;
  return runs
    .map((run, index) => ({ run, index, value: sortValue(run, key) }))
    .sort((a, b) => {
      const av = a.value;
      const bv = b.value;
      const aBlank = av === null || av === "";
      const bBlank = bv === null || bv === "";
      if (aBlank || bBlank) return aBlank === bBlank ? a.index - b.index : aBlank ? 1 : -1;
      const order =
        typeof av === "number" && typeof bv === "number" ? av - bv : collator.compare(String(av), String(bv));
      return order !== 0 ? sign * order : a.index - b.index;
    })
    .map((entry) => entry.run);
}

/** The analyses present in the rows, for the filter, in catalogue order. */
export function analysesPresent(runs: readonly SummaryRun[]): { value: string; label: string }[] {
  const present = new Set(runs.map((r) => r.analysis));
  return ANALYSES.filter((a) => present.has(a.id)).map((a) => ({ value: a.id, label: summaryAnalysisLabel(a.id) }));
}

function csvField(text: string): string {
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * The summary as CSV: the fixed columns, then one column per headline (its
 * unit in the header, the bare number in the cells). `formatTime` renders the
 * date column; an ISO timestamp by default.
 */
export function summaryCsv(runs: readonly SummaryRun[], formatTime: (iso: string) => string = (iso) => iso): string {
  const columns = headlineColumns(runs);
  const header = [
    "Run",
    "Input",
    "Analysis",
    "Status",
    "Finished",
    "Mesh",
    ...columns.map((c) => (c.unit ? `${c.label} (${c.unit})` : c.label)),
    "Notes",
  ];
  const lines = [header.map(csvField).join(",")];
  for (const run of runs) {
    const values = new Map(headlines(run).map((h) => [h.key, h] as const));
    const cells = [
      run.name,
      run.input_label || "",
      summaryAnalysisLabel(run.analysis),
      statusLabel(run),
      run.finished_at ? formatTime(run.finished_at) : "",
      meshLabel(run),
      ...columns.map((c) => {
        const h = values.get(c.key);
        if (!h) return "";
        if (h.value !== null && c.key !== "items" && c.key !== "peak_b_range") return String(h.value);
        return h.value === null && h.text === "—" ? "" : h.text;
      }),
      run.notes ?? "",
    ];
    lines.push(cells.map((cell) => csvField(String(cell))).join(","));
  }
  return lines.join("\n");
}

/** `<project>-runs.csv`, safe as a file name. */
export function summaryCsvName(projectName: string): string {
  const stem = projectName
    .normalize("NFKD")
    .replace(/[^\w\- ]+/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60);
  return `${stem || "project"}-runs.csv`;
}
