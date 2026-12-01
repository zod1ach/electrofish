/**
 * Run Builder form state.
 *
 * Pure reducer (same style as `components/batch/batch-wizard-reducer.ts`) plus a thin hook
 * with convenience dispatchers. The reducer owns input, analysis, options, name and
 * validation; the workspace owns the runs list and passes a run in for review mode.
 */

import { useCallback, useEffect, useMemo, useReducer, type Dispatch } from "react";
import type { ProjectFile } from "@/types/project-files";
import type {
  AnalysisId,
  FileSnapshot,
  Run,
  RunCreateInput,
  RunInputKind,
  RunOptions,
  RunOptionValue,
  RunSnapshot,
} from "@/types/runs";
import {
  analysesFor,
  analysisUnavailableReason,
  AREA_MAP_NODE_LIMIT,
  defaultOptions,
  estimateAreaNodes,
  estimateWmmLookups,
  getAnalysis,
  WMM_LOOKUP_LIMIT,
  type AnalysisDef,
} from "@/lib/analyses";
import { parseCoverSegments, segmentProblem } from "@/lib/cover-segments";
import {
  defaultRunName,
  inputId as refInputId,
  inputLabel as refInputLabel,
  type RunInputRef,
} from "@/lib/run-snapshot";
import { useAdvanced } from "@/lib/project-mode";

/* ── State ── */

export type RunBuilderMode = "edit" | "review";

export interface RunBuilderState {
  mode: RunBuilderMode;
  input: RunInputRef | null;
  inputSnapshot: RunSnapshot | null;
  secondary: ProjectFile | null;
  secondarySnapshot: FileSnapshot | null;
  analysisId: AnalysisId | null;
  options: RunOptions;
  name: string;
  nameTouched: boolean;
  /** Subset of batch file ids to run (from the Batch Explorer selection). */
  subsetFileIds: string[] | null;
  /** Names of runs already in the project, used to number auto-generated names. */
  existingRunNames: string[];
  /** The run being reviewed, when `mode === 'review'`. */
  reviewRun: Run | null;
  /** Human-readable reasons the form cannot run yet. Empty means runnable. */
  validation: string[];
}

export interface RunBuilderInit {
  input?: RunInputRef | null;
  inputSnapshot?: RunSnapshot | null;
  subsetFileIds?: string[] | null;
  existingRunNames?: string[];
}

/* ── Actions ── */

export type RunBuilderAction =
  | { type: "SET_INPUT"; input: RunInputRef | null; snapshot: RunSnapshot | null }
  | { type: "SET_SECONDARY"; file: ProjectFile | null; snapshot: FileSnapshot | null }
  | { type: "SET_ANALYSIS"; analysisId: AnalysisId | null }
  | { type: "SET_OPTION"; key: string; value: RunOptionValue }
  | { type: "SET_NAME"; name: string }
  | { type: "SET_SUBSET"; fileIds: string[] | null }
  | { type: "SET_EXISTING_RUN_NAMES"; names: string[] }
  | { type: "LOAD_REVIEW"; run: Run; input: RunInputRef | null }
  | { type: "EDIT_AS_NEW" }
  | { type: "RESET"; init?: RunBuilderInit };

/* ── Initial state ── */

export function createInitialRunBuilderState(init?: RunBuilderInit): RunBuilderState {
  const base: RunBuilderState = {
    mode: "edit",
    input: init?.input ?? null,
    inputSnapshot: init?.inputSnapshot ?? null,
    secondary: null,
    secondarySnapshot: null,
    analysisId: null,
    options: {},
    name: "",
    nameTouched: false,
    subsetFileIds: init?.subsetFileIds ?? null,
    existingRunNames: init?.existingRunNames ?? [],
    reviewRun: null,
    validation: [],
  };
  if (base.input) return finalise(applyAutoAnalysis(base));
  return finalise(base);
}

/* ── Reducer ── */

export function runBuilderReducer(
  state: RunBuilderState,
  action: RunBuilderAction,
): RunBuilderState {
  switch (action.type) {
    case "SET_INPUT": {
      // A new input invalidates analysis, secondary input and options.
      const next: RunBuilderState = {
        ...state,
        mode: "edit",
        reviewRun: null,
        input: action.input,
        inputSnapshot: action.snapshot,
        secondary: null,
        secondarySnapshot: null,
        analysisId: null,
        options: {},
        subsetFileIds: action.input?.kind === "batch" ? state.subsetFileIds : null,
      };
      return finalise(applyAutoAnalysis(next));
    }

    case "SET_SECONDARY":
      return finalise({
        ...state,
        secondary: action.file,
        secondarySnapshot: action.snapshot,
      });

    case "SET_ANALYSIS": {
      const def = getAnalysis(action.analysisId);
      return finalise({
        ...state,
        analysisId: action.analysisId,
        options: defaultOptions(def, state.inputSnapshot),
        secondary: def?.needsSecondary ? state.secondary : null,
        secondarySnapshot: def?.needsSecondary ? state.secondarySnapshot : null,
      });
    }

    case "SET_OPTION":
      return finalise({
        ...state,
        options: { ...state.options, [action.key]: action.value },
      });

    case "SET_NAME":
      return finalise({ ...state, name: action.name, nameTouched: true });

    case "SET_SUBSET":
      return finalise({ ...state, subsetFileIds: action.fileIds });

    case "SET_EXISTING_RUN_NAMES":
      return finalise({ ...state, existingRunNames: action.names });

    case "LOAD_REVIEW": {
      const run = action.run;
      const subset = run.options?.subset_file_ids;
      // `input` is the live file/batch the run pointed at, resolved by the
      // builder. Keeping it selected is what makes EDIT AS NEW land on a
      // usable form (Input dropdown filled, `analysesFor` non-empty) instead
      // of a placeholder. It is null when the source has since been deleted.
      return finalise({
        ...state,
        mode: "review",
        reviewRun: run,
        input: action.input,
        inputSnapshot: run.input_snapshot ?? null,
        secondary: null,
        secondarySnapshot: run.secondary_snapshot ?? null,
        analysisId: run.analysis,
        options: run.options ?? {},
        name: run.name,
        // Not `nameTouched`: the stored name is protected by `mode === 'review'`
        // (see `finalise`). Marking it as typed would leak past review mode —
        // SET_INPUT clears `mode`/`reviewRun` but keeps the name flags, so a Play
        // click on a tree row after opening a run would freeze the reviewed run's
        // name instead of auto-naming the new one.
        nameTouched: false,
        subsetFileIds: Array.isArray(subset) ? (subset as string[]) : null,
      });
    }

    case "EDIT_AS_NEW":
      return finalise({
        ...state,
        mode: "edit",
        nameTouched: false,
        name: "",
      });

    case "RESET":
      return createInitialRunBuilderState(action.init);

    default:
      return state;
  }
}

/* ── Derivation helpers ── */

/** Auto-select the analysis when exactly one applies to the current input. */
function applyAutoAnalysis(state: RunBuilderState): RunBuilderState {
  if (!state.input || state.analysisId) return state;
  const candidates = analysesFor(state.input).filter(
    (a) => !analysisUnavailableReason(a, state.inputSnapshot),
  );
  if (candidates.length !== 1) return state;
  const def = candidates[0];
  return {
    ...state,
    analysisId: def.id,
    options: defaultOptions(def, state.inputSnapshot),
  };
}

/** Recompute the auto name (unless the name is the user's or a stored run's) and the validation list. */
function finalise(state: RunBuilderState): RunBuilderState {
  // `nameTouched` means the user typed a name; review mode shows the stored
  // run's own name. Everything else is auto-named from input + analysis, so it
  // renumbers as soon as the existing run names arrive.
  const keepName = state.nameTouched || state.mode === "review";
  const named = keepName ? state : { ...state, name: autoName(state) };
  return { ...named, validation: validate(named) };
}

function autoName(state: RunBuilderState): string {
  const def = getAnalysis(state.analysisId);
  const label = currentInputLabel(state);
  if (!label || !def) return "";
  return defaultRunName(label, def.label, state.existingRunNames);
}

function currentInputLabel(state: RunBuilderState): string {
  if (state.input) return refInputLabel(state.input);
  if (state.reviewRun) return state.reviewRun.input_label;
  if (state.inputSnapshot) return state.inputSnapshot.name;
  return "";
}

function currentInputId(state: RunBuilderState): string | null {
  if (state.input) return refInputId(state.input);
  if (state.reviewRun) return state.reviewRun.input_id;
  return null;
}

function currentInputKind(state: RunBuilderState): RunInputKind | null {
  if (state.input) return state.input.kind;
  if (state.reviewRun) return state.reviewRun.input_kind;
  return null;
}

/* ── Validation ── */

const DDMMYYYY = /^\d{2}\/\d{2}\/\d{4}$/;

/** Is this a real calendar date in DD/MM/YYYY form? */
export function isValidDDMMYYYY(value: string): boolean {
  if (!DDMMYYYY.test(value)) return false;
  const [d, m, y] = value.split("/").map(Number);
  if (m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

function toNumber(value: RunOptionValue | undefined): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") return Number(value);
  return NaN;
}

export function validate(state: RunBuilderState): string[] {
  // A stored run is always valid: review mode only re-runs what already ran.
  if (state.mode === "review") return [];

  const problems: string[] = [];

  if (!state.input && !state.inputSnapshot) {
    problems.push("Choose an input file or batch");
  }

  const def = getAnalysis(state.analysisId);
  if (!def) {
    problems.push("Choose an analysis");
    return problems;
  }

  const unavailable = analysisUnavailableReason(def, state.inputSnapshot);
  if (unavailable) {
    problems.push(unavailable);
    return problems;
  }

  if (def.needsSecondary && !state.secondarySnapshot) {
    problems.push(`Choose a ${def.needsSecondary.label}`);
  }

  for (const field of def.options) {
    const value = state.options[field.key];
    if (field.type === "date") {
      const text = typeof value === "string" ? value.trim() : "";
      if (text && !isValidDDMMYYYY(text)) {
        problems.push(`${field.label} must be DD/MM/YYYY`);
      }
      continue;
    }
    if (field.type === "segments") {
      parseCoverSegments(typeof value === "string" ? value : "").forEach((row, i) => {
        const problem = segmentProblem(row);
        if (problem) problems.push(`${field.label}, row ${i + 1}: ${problem.charAt(0).toLowerCase()}${problem.slice(1)}`);
      });
      continue;
    }
    if (field.type === "number") {
      const n = toNumber(value);
      if (!Number.isFinite(n)) {
        problems.push(`${field.label} must be a number`);
        continue;
      }
      if (field.min !== undefined && n < field.min) {
        problems.push(`${field.label} must be at least ${field.min}`);
      }
      if (field.max !== undefined && n > field.max) {
        problems.push(`${field.label} must be at most ${field.max}`);
      }
    }
  }

  if (def.id === "dc-area-map") {
    const resolution = state.options.resolution;
    const nodes = estimateAreaNodes(
      state.secondarySnapshot,
      typeof resolution === "string" || typeof resolution === "number" ? resolution : 0.1,
    );
    if (nodes > AREA_MAP_NODE_LIMIT) {
      problems.push(
        `The area needs ${nodes.toLocaleString()} grid points (max ${AREA_MAP_NODE_LIMIT.toLocaleString()}). Use a coarser resolution`,
      );
    }
  }

  if (def.id === "wmm-grid-map") {
    const resolution = state.options.resolution;
    const lookups = estimateWmmLookups(
      state.inputSnapshot,
      typeof resolution === "string" || typeof resolution === "number" ? resolution : 0.5,
    );
    if (lookups > WMM_LOOKUP_LIMIT) {
      problems.push(
        `Grid needs ${lookups.toLocaleString()} WMM lookups (max ${WMM_LOOKUP_LIMIT.toLocaleString()}) — use a coarser resolution`,
      );
    }
  }

  if (!state.name.trim()) {
    problems.push("Give the run a name");
  }

  return problems;
}

/* ── Request building ── */

/**
 * Build the `POST /runs` body from the form state.
 * Returns null when the form is not complete enough to run.
 */
export function buildCreateInput(state: RunBuilderState): RunCreateInput | null {
  const def = getAnalysis(state.analysisId);
  const id = currentInputId(state);
  const kind = currentInputKind(state);
  const snapshot = state.inputSnapshot;
  if (!def || !id || !kind || !snapshot) return null;

  const options: RunOptions = { ...state.options };
  const fileIds =
    kind === "batch" && state.subsetFileIds && state.subsetFileIds.length > 0
      ? state.subsetFileIds
      : null;
  if (fileIds) options.subset_file_ids = fileIds;
  else delete options.subset_file_ids;

  // Re-run from review mode is a *new* run: it takes the next number in the
  // series instead of repeating the reviewed run's name (which had left four
  // runs all called "… · #1").
  const name = state.mode === "review" ? autoName(state) || state.name.trim() : state.name.trim();

  return {
    name,
    input_kind: kind,
    input_id: id,
    input_label: currentInputLabel(state),
    secondary_input_id: state.secondary?.id ?? state.reviewRun?.secondary_input_id ?? null,
    analysis: def.id,
    options,
    input_snapshot: snapshot,
    secondary_snapshot: state.secondarySnapshot ?? null,
    file_ids: fileIds,
  };
}

/* ── Hook ── */

export interface UseRunBuilder {
  state: RunBuilderState;
  dispatch: Dispatch<RunBuilderAction>;
  /** The selected analysis definition, if any. */
  analysis: AnalysisDef | null;
  /**
   * Analyses applicable to the current input in the project's mode. In basic
   * mode a selected advanced-only analysis stays listed, so a switch of mode
   * never empties the dropdown under a choice already made.
   */
  availableAnalyses: AnalysisDef[];
  /** True when the form can be submitted. */
  canRun: boolean;
  /** First validation problem, for the hint next to the Run button. */
  firstProblem: string | null;
  setInput: (input: RunInputRef | null, snapshot: RunSnapshot | null) => void;
  setSecondary: (file: ProjectFile | null, snapshot: FileSnapshot | null) => void;
  setAnalysis: (analysisId: AnalysisId | null) => void;
  setOption: (key: string, value: RunOptionValue) => void;
  setName: (name: string) => void;
  setSubset: (fileIds: string[] | null) => void;
  setExistingRunNames: (names: string[]) => void;
  /** Enter review mode on a stored run, with its input resolved when it still exists. */
  loadReview: (run: Run, input: RunInputRef | null) => void;
  editAsNew: () => void;
  reset: (init?: RunBuilderInit) => void;
}

export function useRunBuilder(init?: RunBuilderInit): UseRunBuilder {
  const [state, dispatch] = useReducer(
    runBuilderReducer,
    init,
    createInitialRunBuilderState,
  );

  const analysis = useMemo(() => getAnalysis(state.analysisId), [state.analysisId]);
  const advanced = useAdvanced();
  const availableAnalyses = useMemo(() => {
    const list = analysesFor(state.input, { advanced });
    if (advanced || !analysis || list.some((a) => a.id === analysis.id)) return list;
    return analysesFor(state.input).filter((a) => list.includes(a) || a.id === analysis.id);
  }, [state.input, advanced, analysis]);

  const setInput = useCallback(
    (input: RunInputRef | null, snapshot: RunSnapshot | null) =>
      dispatch({ type: "SET_INPUT", input, snapshot }),
    [],
  );
  const setSecondary = useCallback(
    (file: ProjectFile | null, snapshot: FileSnapshot | null) =>
      dispatch({ type: "SET_SECONDARY", file, snapshot }),
    [],
  );
  const setAnalysis = useCallback(
    (analysisId: AnalysisId | null) => dispatch({ type: "SET_ANALYSIS", analysisId }),
    [],
  );
  const setOption = useCallback(
    (key: string, value: RunOptionValue) => dispatch({ type: "SET_OPTION", key, value }),
    [],
  );
  const setName = useCallback((name: string) => dispatch({ type: "SET_NAME", name }), []);
  const setSubset = useCallback(
    (fileIds: string[] | null) => dispatch({ type: "SET_SUBSET", fileIds }),
    [],
  );
  const setExistingRunNames = useCallback(
    (names: string[]) => dispatch({ type: "SET_EXISTING_RUN_NAMES", names }),
    [],
  );
  const loadReview = useCallback(
    (run: Run, input: RunInputRef | null) => dispatch({ type: "LOAD_REVIEW", run, input }),
    [],
  );
  const editAsNew = useCallback(() => dispatch({ type: "EDIT_AS_NEW" }), []);
  const reset = useCallback((i?: RunBuilderInit) => dispatch({ type: "RESET", init: i }), []);

  // In basic mode an input may have several analyses of which only one is
  // offered (a DC cable); choose it as the reducer does when only one applies.
  const onlyBasic =
    !advanced && state.mode === "edit" && !state.analysisId && availableAnalyses.length === 1
      ? availableAnalyses[0].id
      : null;
  useEffect(() => {
    if (onlyBasic) dispatch({ type: "SET_ANALYSIS", analysisId: onlyBasic });
  }, [onlyBasic]);

  return {
    state,
    dispatch,
    analysis,
    availableAnalyses,
    canRun: state.validation.length === 0 && buildCreateInput(state) !== null,
    firstProblem: state.validation[0] ?? null,
    setInput,
    setSecondary,
    setAnalysis,
    setOption,
    setName,
    setSubset,
    setExistingRunNames,
    loadReview,
    editAsNew,
    reset,
  };
}
