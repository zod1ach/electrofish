/**
 * State management for the 4-step batch creation wizard.
 * Pure reducer — all state transitions are explicit and testable.
 */

import type { BatchMode, CableSubType } from "@/types/project-files";
import { generateValues, countCombinations } from "@/lib/sweep-utils";
import type { ParamDef } from "@/lib/shared-param-defs";
import {
  DEFAULT_PERCENT,
  sensitivityBounds,
  sensitivityMemberCount,
  type SensitivityMode,
} from "@/lib/sensitivity";

/* ── Sweep Row State ── */

export interface SweepRow {
  key: string;
  label: string;
  unit: string;
  enabled: boolean;
  mode: "range" | "list";
  min: string;
  max: string;
  step: string;
  listValues: string; // comma-separated
  values: number[];   // computed discrete values
  /**
   * The only values this parameter may take (e.g. the frequency is 50 or
   * 60 Hz). Such a row is list-only and anything else typed is dropped.
   */
  choices?: number[];
}

/* ── Design: every combination, or one parameter at a time ── */

export type BatchDesign = "every_combination" | "one_at_a_time";

/**
 * One parameter of a one-at-a-time (sensitivity) batch: varied by ± a
 * percentage of its base value, or between an absolute low and high.
 */
export interface SensitivityRow {
  key: string;
  label: string;
  unit: string;
  enabled: boolean;
  mode: SensitivityMode;
  percent: string;
  low: string;
  high: string;
  /** The parent file's value (the parameter's default when the file has none). */
  base: number | null;
  /** The resolved low and high, or null while `error` says what is missing. */
  bounds: { low: number; high: number } | null;
  error: string | null;
}

/* ── Location Mode State ── */

export type DateSweepMode = "single" | "daily" | "monthly";

export interface LocationState {
  waypoints: { lat: number; lng: number }[];
  numPoints: number;
  dateSweepMode: DateSweepMode;
  startDate: string;    // DD/MM/YYYY
  endDate: string;      // DD/MM/YYYY (for daily mode)
  numMonths: number;    // for monthly mode
}

/* ── Wizard State ── */

export interface WizardState {
  step: 1 | 2 | 3 | 4;
  name: string;
  tag: string;
  tagError: string;
  cableModelType: CableSubType;
  batchMode: BatchMode;
  sweepRows: SweepRow[];
  /** Cartesian product of `sweepRows`, or base ± each of `sensitivityRows`. */
  design: BatchDesign;
  sensitivityRows: SensitivityRow[];
  totalCombinations: number;
  isGenerating: boolean;
  error: string;
  location: LocationState;
}

/* ── Actions ── */

export type WizardAction =
  | { type: "SET_NAME"; name: string }
  | { type: "SET_TAG"; tag: string }
  | { type: "SET_TAG_ERROR"; error: string }
  | { type: "SET_BATCH_MODE"; mode: BatchMode }
  | { type: "TOGGLE_SWEEP"; key: string }
  | { type: "SET_SWEEP_MODE"; key: string; mode: "range" | "list" }
  | { type: "SET_SWEEP_MIN"; key: string; value: string }
  | { type: "SET_SWEEP_MAX"; key: string; value: string }
  | { type: "SET_SWEEP_STEP"; key: string; value: string }
  | { type: "SET_SWEEP_LIST"; key: string; values: string }
  | { type: "NEXT_STEP" }
  | { type: "PREV_STEP" }
  | { type: "GO_TO_STEP"; step: 1 | 2 | 3 | 4 }
  | { type: "SET_GENERATING"; generating: boolean }
  | { type: "SET_ERROR"; error: string }
  | { type: "INIT_SWEEP_ROWS"; params: ParamDef[]; baseValues?: Record<string, string> }
  | { type: "SET_DESIGN"; design: BatchDesign }
  | { type: "TOGGLE_SENSITIVITY"; key: string }
  | { type: "SET_SENSITIVITY_MODE"; key: string; mode: SensitivityMode }
  | { type: "SET_SENSITIVITY_PERCENT"; key: string; value: string }
  | { type: "SET_SENSITIVITY_LOW"; key: string; value: string }
  | { type: "SET_SENSITIVITY_HIGH"; key: string; value: string }
  | { type: "SET_WAYPOINTS"; waypoints: { lat: number; lng: number }[] }
  | { type: "SET_NUM_POINTS"; numPoints: number }
  | { type: "SET_DATE_SWEEP_MODE"; mode: DateSweepMode }
  | { type: "SET_START_DATE"; date: string }
  | { type: "SET_END_DATE"; date: string }
  | { type: "SET_NUM_MONTHS"; months: number };

/* ── Initial State Factory ── */

export function createInitialState(
  cableModelType: CableSubType,
  batchMode: BatchMode,
): WizardState {
  return {
    step: 1,
    name: "",
    tag: "",
    tagError: "",
    cableModelType,
    batchMode,
    sweepRows: [],
    design: "every_combination",
    sensitivityRows: [],
    totalCombinations: 0,
    isGenerating: false,
    error: "",
    location: {
      waypoints: [],
      numPoints: 10,
      dateSweepMode: "single",
      startDate: "",
      endDate: "",
      numMonths: 1,
    },
  };
}

/* ── Reducer ── */

export function wizardReducer(state: WizardState, action: WizardAction): WizardState {
  switch (action.type) {
    case "SET_NAME": {
      const tag = action.name
        .toLowerCase()
        .replace(/\s+/g, "_")
        .replace(/[^a-z0-9_]/g, "")
        .slice(0, 50);
      return { ...state, name: action.name, tag, tagError: "" };
    }

    case "SET_TAG":
      return { ...state, tag: action.tag, tagError: "" };

    case "SET_TAG_ERROR":
      return { ...state, tagError: action.error };

    case "SET_BATCH_MODE":
      // A location batch samples a route: it has no one-at-a-time design.
      return action.mode === "location"
        ? { ...state, batchMode: action.mode, design: "every_combination" }
        : { ...state, batchMode: action.mode };

    case "INIT_SWEEP_ROWS": {
      const rows: SweepRow[] = action.params.map((p) => {
        const choices = p.choices?.every((c) => typeof c === "number")
          ? (p.choices as number[]).slice()
          : undefined;
        return {
          key: p.key,
          label: p.label,
          unit: p.unit,
          enabled: false,
          mode: choices ? "list" : "range",
          min: "",
          max: "",
          step: "",
          listValues: choices ? choices.join(", ") : "",
          values: choices ? choices.slice() : [],
          ...(choices ? { choices } : {}),
        };
      });
      // Fixed-choice parameters (the frequency) cannot move by a percentage.
      const sensitivityRows = action.params
        .filter((p) => !p.choices)
        .map((p) => initSensitivityRow(p, action.baseValues));
      return { ...state, sweepRows: rows, sensitivityRows, totalCombinations: 0 };
    }

    case "SET_DESIGN":
      if (state.batchMode === "location") return state;
      return recomputeCombinations({ ...state, design: action.design });

    case "TOGGLE_SENSITIVITY":
      return updateSensitivityRow(state, action.key, (r) => ({ ...r, enabled: !r.enabled }));

    case "SET_SENSITIVITY_MODE":
      return updateSensitivityRow(state, action.key, (r) => {
        if (r.mode === action.mode) return r;
        // Switching to absolute values starts from the percentage's low and
        // high, so the user edits numbers rather than typing them afresh.
        const seed = action.mode === "absolute" && r.bounds !== null && !r.low.trim() && !r.high.trim();
        return {
          ...r,
          mode: action.mode,
          ...(seed && r.bounds ? { low: String(r.bounds.low), high: String(r.bounds.high) } : {}),
        };
      });

    case "SET_SENSITIVITY_PERCENT":
      return updateSensitivityRow(state, action.key, (r) => ({ ...r, percent: action.value }));

    case "SET_SENSITIVITY_LOW":
      return updateSensitivityRow(state, action.key, (r) => ({ ...r, low: action.value }));

    case "SET_SENSITIVITY_HIGH":
      return updateSensitivityRow(state, action.key, (r) => ({ ...r, high: action.value }));

    case "TOGGLE_SWEEP": {
      const rows = state.sweepRows.map((r) =>
        r.key === action.key ? { ...r, enabled: !r.enabled } : r,
      );
      return recomputeCombinations({ ...state, sweepRows: rows });
    }

    case "SET_SWEEP_MODE": {
      const rows = state.sweepRows.map((r) =>
        r.key === action.key && !r.choices ? { ...r, mode: action.mode, values: [] } : r,
      );
      return recomputeCombinations({ ...state, sweepRows: rows });
    }

    case "SET_SWEEP_MIN": {
      const rows = state.sweepRows.map((r) => {
        if (r.key !== action.key) return r;
        const updated = { ...r, min: action.value };
        return recomputeRowValues(updated);
      });
      return recomputeCombinations({ ...state, sweepRows: rows });
    }

    case "SET_SWEEP_MAX": {
      const rows = state.sweepRows.map((r) => {
        if (r.key !== action.key) return r;
        const updated = { ...r, max: action.value };
        return recomputeRowValues(updated);
      });
      return recomputeCombinations({ ...state, sweepRows: rows });
    }

    case "SET_SWEEP_STEP": {
      const rows = state.sweepRows.map((r) => {
        if (r.key !== action.key) return r;
        const updated = { ...r, step: action.value };
        return recomputeRowValues(updated);
      });
      return recomputeCombinations({ ...state, sweepRows: rows });
    }

    case "SET_SWEEP_LIST": {
      const rows = state.sweepRows.map((r) => {
        if (r.key !== action.key) return r;
        const values = action.values
          .split(",")
          .map((v) => parseFloat(v.trim()))
          .filter((v) => !isNaN(v))
          .filter((v) => !r.choices || r.choices.includes(v));
        return { ...r, listValues: action.values, values };
      });
      return recomputeCombinations({ ...state, sweepRows: rows });
    }

    case "NEXT_STEP":
      return state.step < 4
        ? { ...state, step: (state.step + 1) as WizardState["step"] }
        : state;

    case "PREV_STEP":
      return state.step > 1
        ? { ...state, step: (state.step - 1) as WizardState["step"] }
        : state;

    case "GO_TO_STEP":
      // Only allow going back to already-visited steps
      return action.step < state.step
        ? { ...state, step: action.step }
        : state;

    case "SET_GENERATING":
      return { ...state, isGenerating: action.generating };

    case "SET_ERROR":
      return { ...state, error: action.error };

    case "SET_WAYPOINTS":
      return recomputeLocationCombinations({
        ...state,
        location: { ...state.location, waypoints: action.waypoints },
      });

    case "SET_NUM_POINTS":
      return recomputeLocationCombinations({
        ...state,
        location: { ...state.location, numPoints: Math.max(1, Math.min(action.numPoints, 500)) },
      });

    case "SET_DATE_SWEEP_MODE":
      return recomputeLocationCombinations({
        ...state,
        location: { ...state.location, dateSweepMode: action.mode },
      });

    case "SET_START_DATE":
      return recomputeLocationCombinations({
        ...state,
        location: { ...state.location, startDate: action.date },
      });

    case "SET_END_DATE":
      return recomputeLocationCombinations({
        ...state,
        location: { ...state.location, endDate: action.date },
      });

    case "SET_NUM_MONTHS":
      return recomputeLocationCombinations({
        ...state,
        location: { ...state.location, numMonths: Math.max(1, action.months) },
      });

    default:
      return state;
  }
}

/* ── Helpers ── */

function recomputeRowValues(row: SweepRow): SweepRow {
  if (row.mode === "list") return row;

  const min = parseFloat(row.min);
  const max = parseFloat(row.max);
  const step = parseFloat(row.step);

  if (isNaN(min) || isNaN(max) || isNaN(step) || step <= 0) {
    return { ...row, values: [] };
  }

  return { ...row, values: generateValues(min, max, step) };
}

/**
 * Recompute `totalCombinations` from the enabled sweep rows.
 *
 * Zero sweeps means zero files, not one. `countCombinations([])` is 1 — the
 * empty cartesian product, "the single base run" — but the backend's
 * `generate_batch_files` returns early on an empty axis list and writes no
 * rows at all, so a wizard that reported 1 would be promising a file that
 * never exists. `INIT_SWEEP_ROWS` also starts at 0, so short-circuiting here
 * makes the counter read the same before and after the user touches a row.
 */
function recomputeCombinations(state: WizardState): WizardState {
  if (state.design === "one_at_a_time") {
    const usable = state.sensitivityRows.filter((r) => r.enabled && r.bounds).length;
    return { ...state, totalCombinations: sensitivityMemberCount(usable) };
  }
  const enabled = state.sweepRows.filter((r) => r.enabled && r.values.length > 0);
  if (enabled.length === 0) return { ...state, totalCombinations: 0 };
  const valueSets = enabled.map((r) => r.values);
  const total = countCombinations(valueSets);
  return { ...state, totalCombinations: total };
}

/* ── One parameter at a time ─────────────────────────────────────────────── */

/** The base value the backend will use: the parent's, else the default. */
function baseValueOf(param: ParamDef, baseValues?: Record<string, string>): number | null {
  const raw = baseValues?.[param.key];
  const text = raw !== undefined && String(raw).trim() !== "" ? String(raw) : String(param.default ?? "");
  if (!text.trim()) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function resolveSensitivityRow(row: SensitivityRow): SensitivityRow {
  const bounds = sensitivityBounds(row.base, row);
  return bounds.error === null
    ? { ...row, bounds: { low: bounds.low, high: bounds.high }, error: null }
    : { ...row, bounds: null, error: bounds.error };
}

function initSensitivityRow(param: ParamDef, baseValues?: Record<string, string>): SensitivityRow {
  return resolveSensitivityRow({
    key: param.key,
    label: param.label,
    unit: param.unit,
    enabled: false,
    mode: "percent",
    percent: String(DEFAULT_PERCENT),
    low: "",
    high: "",
    base: baseValueOf(param, baseValues),
    bounds: null,
    error: null,
  });
}

function updateSensitivityRow(
  state: WizardState,
  key: string,
  change: (row: SensitivityRow) => SensitivityRow,
): WizardState {
  const sensitivityRows = state.sensitivityRows.map((r) =>
    r.key === key ? resolveSensitivityRow(change(r)) : r,
  );
  return recomputeCombinations({ ...state, sensitivityRows });
}

/**
 * Why a one-at-a-time batch cannot be generated yet, or null when it can:
 * nothing ticked, or a ticked parameter without a usable low and high.
 * `labelOf` names the parameter (the UI passes its display label).
 */
export function sensitivityProblem(
  state: WizardState,
  labelOf: (row: SensitivityRow) => string = (row) => row.label,
): string | null {
  const enabled = state.sensitivityRows.filter((r) => r.enabled);
  if (enabled.length === 0) return "Tick at least one parameter to vary";
  const bad = enabled.find((r) => r.error);
  if (!bad || !bad.error) return null;
  return `${labelOf(bad)}: ${bad.error.charAt(0).toLowerCase()}${bad.error.slice(1)}`;
}

/* ── Date validation ──────────────────────────────────────────────────────
 *
 * The backend is the source of truth: `batch_generation.check_batch_dates`
 * refuses the whole request and `lib/http.ts` hands us its sentence verbatim
 * as `ApiError.message`. That message is what the wizard renders when a
 * request fails. The mirror below exists only so Generate can be disabled
 * *before* the round trip, with the same wording, and so a typo is caught
 * while the user is still looking at the field.
 *
 * `pygeomag` reports `life_span` (2025.0, 2030.0) for the WMM-2025
 * coefficients, which the backend renders as the two dates below. Bump these
 * when the shipped coefficient file changes; a stale constant here only costs
 * an extra round trip, never a wrong result.
 */

/** Mirror of the backend's WMM life span, for early feedback only. */
export const WMM_WINDOW = {
  model: "WMM-2025",
  /** Inclusive decimal-year bounds, matching `pygeomag`'s `life_span`. */
  lowDecimal: 2025.0,
  highDecimal: 2030.0,
  lowLabel: "01/01/2025",
  highLabel: "01/01/2030",
} as const;

/** Backend's `DATE_FORMAT_HINT`, word for word. */
export const DATE_FORMAT_HINT =
  "dates must be written DD/MM/YYYY (for example 01/06/2026)";

/** Backend's `wmm_window_hint()`, word for word. */
export function wmmWindowHint(): string {
  return `${WMM_WINDOW.model} is valid for dates from ${WMM_WINDOW.lowLabel} to ${WMM_WINDOW.highLabel}`;
}

/** Strict DD/MM/YYYY, anchored at both ends like the backend's `DDMMYYYY_RE`. */
export const DDMMYYYY_RE = /^(\d{2})\/(\d{2})\/(\d{4})$/;

/**
 * Parse DD/MM/YYYY to a Date object. Returns null if invalid.
 *
 * Rejects a rolled-over date (`31/02/2026` becoming 3 March) the way
 * Python's `date()` constructor does, rather than silently accepting it.
 */
export function parseDDMMYYYY(s: string): Date | null {
  const m = (s ?? "").trim().match(DDMMYYYY_RE);
  if (!m) return null;
  const [day, month, year] = [+m[1], +m[2], +m[3]];
  const d = new Date(year, month - 1, day);
  if (isNaN(d.getTime())) return null;
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) {
    return null;
  }
  return d;
}

/** DD/MM/YYYY string for a Date, the format the API expects. */
function formatDDMMYYYY(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

/** Decimal year, computed exactly as `_date_str_to_decimal` does server-side. */
export function decimalYear(d: Date): number {
  const yearStart = new Date(d.getFullYear(), 0, 1);
  const yearEnd = new Date(d.getFullYear() + 1, 0, 1);
  const day = 24 * 60 * 60 * 1000;
  const elapsed = Math.round((d.getTime() - yearStart.getTime()) / day);
  const length = Math.round((yearEnd.getTime() - yearStart.getTime()) / day);
  return d.getFullYear() + elapsed / length;
}

/** True when the date parses and sits inside the WMM life span. */
export function dateIsUsable(s: string): boolean {
  const d = parseDDMMYYYY(s);
  if (!d) return false;
  const dec = decimalYear(d);
  return dec >= WMM_WINDOW.lowDecimal && dec <= WMM_WINDOW.highDecimal;
}

/** The backend's out-of-window sentence for a list of bad dates. */
function outOfWindowMessage(bad: string[]): string {
  return `${bad.length} date(s) cannot be used: ${bad.join(", ")}. ${wmmWindowHint()}; ${DATE_FORMAT_HINT}.`;
}

/** The last date a monthly sweep will ask for (same arithmetic as the backend). */
function lastMonthlyDate(start: Date, numMonths: number): Date {
  const i = Math.max(1, numMonths) - 1;
  const year = start.getFullYear() + Math.floor((start.getMonth() + i) / 12);
  const month = (start.getMonth() + i) % 12;
  // `min(start.day, days_in_month)` — day 0 of the next month is the last day.
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(start.getDate(), daysInMonth));
}

/**
 * Validate a location batch's date sweep. `null` means it is good to send.
 *
 * Only the endpoints are checked: the window is a contiguous interval, so if
 * the first and last dates of a daily or monthly sweep both sit inside it,
 * every date between them does too.
 */
export function validateDateSweep(loc: LocationState): string | null {
  const startLabel = loc.dateSweepMode === "single" ? "date" : "start date";
  const startRaw = (loc.startDate ?? "").trim();

  if (!startRaw) return `Enter a ${startLabel} — ${DATE_FORMAT_HINT}.`;

  const start = parseDDMMYYYY(startRaw);
  if (!start) return `"${startRaw}" is not a valid ${startLabel}: ${DATE_FORMAT_HINT}.`;

  if (loc.dateSweepMode === "single") {
    return dateIsUsable(startRaw) ? null : outOfWindowMessage([startRaw]);
  }

  if (loc.dateSweepMode === "daily") {
    const endRaw = (loc.endDate ?? "").trim();
    if (!endRaw) return `Enter an end date — ${DATE_FORMAT_HINT}.`;
    const end = parseDDMMYYYY(endRaw);
    if (!end) return `"${endRaw}" is not a valid end date: ${DATE_FORMAT_HINT}.`;
    if (end < start) return "The end date must not be before the start date.";
    const bad = [startRaw, endRaw].filter((d) => !dateIsUsable(d));
    return bad.length ? outOfWindowMessage(bad) : null;
  }

  // Monthly: the sweep walks forward from the start date, so the last month
  // can leave the window even when the start date is comfortably inside it.
  const lastRaw = formatDDMMYYYY(lastMonthlyDate(start, loc.numMonths));
  const bad = [startRaw, lastRaw].filter((d) => !dateIsUsable(d));
  return bad.length ? outOfWindowMessage(Array.from(new Set(bad))) : null;
}

/** Count dates produced by the date sweep config. */
export function countDates(loc: LocationState): number {
  if (loc.dateSweepMode === "single") {
    return loc.startDate ? 1 : 0;
  }
  if (loc.dateSweepMode === "daily") {
    const start = parseDDMMYYYY(loc.startDate);
    const end = parseDDMMYYYY(loc.endDate);
    if (!start || !end || end < start) return 0;
    const diff = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24));
    return diff + 1; // inclusive
  }
  if (loc.dateSweepMode === "monthly") {
    return loc.startDate ? Math.max(1, loc.numMonths) : 0;
  }
  return 0;
}

function recomputeLocationCombinations(state: WizardState): WizardState {
  const loc = state.location;
  if (loc.waypoints.length < 2) return { ...state, totalCombinations: 0 };
  const numDates = countDates(loc);
  const total = loc.numPoints * numDates;
  return { ...state, totalCombinations: total };
}
