/**
 * Runs API client.
 * Mirrors the backend `runs.py` endpoints under `/api/local-projects/{project_id}/runs`.
 */

import type { PlotData } from "@/components/D3Plot";
import type {
  CancelRunResponse,
  Run,
  RunCreateInput,
  RunItem,
  RunOptions,
  RunPatchInput,
  RunPlots,
  RunStatus,
  RunSummary,
} from "@/types/runs";
import { TERMINAL_RUN_STATUSES } from "@/types/runs";
import type { ViewRecipe } from "@/types/views";

import { get, isApiError, patch, post } from "./http";
import { downloadCsv } from "./plot-ops";
import { resolvePlotRefs } from "./plot-refs";
import { normalisePlotsText } from "./text-case";
import { getUnitPrefs, unitConversion, type UnitPrefs } from "./unit-prefs";

const API_BASE = "/api/local-projects";

/**
 * Create and start a run. Returns the row immediately (status `queued`);
 * poll `getRun` for progress and results.
 */
export async function createRun(
  projectId: string,
  input: RunCreateInput,
): Promise<Run> {
  return post<Run>(`${API_BASE}/${projectId}/runs`, {
    secondary_input_id: null,
    secondary_snapshot: null,
    file_ids: null,
    ...input,
  });
}

/** Light run rows for the project, newest first (no `plots`, no `input_snapshot`). */
export async function listRuns(projectId: string): Promise<RunSummary[]> {
  return get<RunSummary[]>(`${API_BASE}/${projectId}/runs`);
}

/**
 * Every run of the project with its headline numbers (`summary`: the
 * headline keys of its stored results), newest first. No plots are read.
 */
export async function listRunSummaries(
  projectId: string,
): Promise<Array<RunSummary & { summary: Record<string, unknown> }>> {
  return get<Array<RunSummary & { summary: Record<string, unknown> }>>(`${API_BASE}/${projectId}/runs/summary`);
}

/**
 * Full run row including `plots`, `input_snapshot` and progress. Plot
 * references (`z_ref`) are resolved here, so every consumer sees plain `z`,
 * and every label is phrase-cased (`lib/text-case.ts`), so runs stored before
 * that rule read the same as new ones.
 */
export async function getRun(projectId: string, runId: string): Promise<Run> {
  const run = await get<Run>(`${API_BASE}/${projectId}/runs/${runId}`);
  return run.plots ? { ...run, plots: normalisePlotsText(resolvePlotRefs(run.plots)) } : run;
}

/** One column of `runLineValues`: a quantity sampled along the line. */
export interface LineColumn {
  key: string;
  label: string;
  unit: string;
  values: (number | null)[];
}

/** Exact field values along a straight line on a run's maps. */
export interface LineValues {
  analysis: string;
  start: [number, number];
  end: [number, number];
  length_m: number;
  samples: number;
  distance_m: number[];
  x_m: number[];
  y_m: number[];
  columns: LineColumn[];
}

/**
 * Re-evaluate a single HVAC/DC cross-section run's own model at `samples`
 * points from (x0, y0) to (x1, y1) — the exact values, not an interpolation
 * of the stored map. Nothing is saved.
 */
export async function runLineValues(
  projectId: string,
  runId: string,
  line: { x0: number; y0: number; x1: number; y1: number; samples?: number },
): Promise<LineValues> {
  return post<LineValues>(`${API_BASE}/${projectId}/runs/${runId}/line`, line);
}

/** Exact field values at a list of points on a run's maps. */
export interface PointValues {
  analysis: string;
  count: number;
  x_m: number[];
  y_m: number[];
  /** True where the point is inside a conductor: every column is null there. */
  inside: boolean[];
  columns: LineColumn[];
}

/**
 * Re-evaluate a single HVAC/DC cross-section run's own model at each of
 * `points` (`[x, y]` in metres, at most 5000) — the same exact values as
 * `runLineValues`, at points given one by one. Nothing is saved.
 */
export async function runPointValues(
  projectId: string,
  runId: string,
  points: [number, number][],
): Promise<PointValues> {
  return post<PointValues>(`${API_BASE}/${projectId}/runs/${runId}/points`, { points });
}

/** What a figure changes about the run it was drawn from: file parameters and run options. */
export interface ReplotChanges {
  params?: Record<string, string>;
  options?: RunOptions;
}

/**
 * One of a single-file run's plots, computed again with `changes` laid over
 * the run's own inputs. Nothing is saved: not the file, not the run.
 */
export async function replotRun(
  projectId: string,
  runId: string,
  plotKey: string,
  changes: ReplotChanges = {},
): Promise<PlotData> {
  const body = { plot: plotKey, params: changes.params ?? {}, options: changes.options ?? {} };
  const response = await post<{ plot: string; plots: RunPlots }>(`${API_BASE}/${projectId}/runs/${runId}/replot`, body);
  const plots = normalisePlotsText(resolvePlotRefs(response.plots));
  const plot = plots[plotKey];
  if (!plot) throw new Error(`The recomputed run has no plot "${plotKey}"`);
  return plot;
}

/** Line samples the exact export asks for (the backend allows up to 5000). */
export const LINE_SAMPLES = 1000;

/** A stored single HVAC/DC cross-section run whose model can be re-evaluated. */
export interface ExactLineSource {
  projectId: string;
  runId: string;
}

/**
 * The drawn-line CSV handler for a run's maps: fetch the exact values and
 * download them as `<stem>-line-exact.csv`. Rejects when the backend cannot
 * (the readout then falls back to the map's interpolated values).
 */
export function exactLineCsv(
  source: ExactLineSource,
  stem: string,
): (segment: { x0: number; y0: number; x1: number; y1: number }) => Promise<void> {
  return async (segment) => {
    const line = await runLineValues(source.projectId, source.runId, { ...segment, samples: LINE_SAMPLES });
    downloadCsv(lineValuesToCsv(line), `${stem}-line-exact.csv`);
  };
}

/** Exact-value columns in the viewer's units: each column's values and unit converted. */
export function shownColumns<T extends LineColumn>(columns: readonly T[], prefs: UnitPrefs = getUnitPrefs()): T[] {
  return columns.map((c) => {
    const shown = unitConversion(c.unit, prefs);
    return shown ? { ...c, unit: shown.unit, values: c.values.map((v) => (typeof v === "number" ? v * shown.factor : v)) } : c;
  });
}

/**
 * CSV text of `runLineValues`: position, distance, then one column per
 * quantity, each in the viewer's unit (named in its header).
 */
export function lineValuesToCsv(line: LineValues, prefs: UnitPrefs = getUnitPrefs()): string {
  const field = (text: string) => (/[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
  const num = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? String(v) : "");
  const columns = shownColumns(line.columns, prefs);
  const header = [
    "x (m)",
    "y (m)",
    "distance along line (m)",
    ...columns.map((c) => (c.unit ? `${c.label} (${c.unit})` : c.label)),
  ].map(field);
  const rows = [header.join(",")];
  for (let i = 0; i < line.distance_m.length; i++) {
    rows.push(
      [num(line.x_m[i]), num(line.y_m[i]), num(line.distance_m[i]), ...columns.map((c) => num(c.values[i]))].join(","),
    );
  }
  return rows.join("\n");
}

/** Per-file rows of a batch run, ordered by run number. */
export async function getRunItems(
  projectId: string,
  runId: string,
): Promise<RunItem[]> {
  return get<RunItem[]>(`${API_BASE}/${projectId}/runs/${runId}/items`);
}

/**
 * Ask a queued or running run to stop.
 *
 * Cancellation is cooperative: the flag is checked before a run starts and
 * between batch items, so a single calculation already inside numpy finishes
 * and is *then* marked `cancelled`. Completed batch items are kept.
 *
 * A run that has already finished is **not** an error — the response comes
 * back with `cancel_requested: false` and a `message` such as
 * `"Run is already done."`, which is what the UI should show. A 404 means the
 * run was deleted; that surfaces as an `ApiError` with `status === 404`.
 */
export async function cancelRun(
  projectId: string,
  runId: string,
): Promise<CancelRunResponse> {
  return post<CancelRunResponse>(`${API_BASE}/${projectId}/runs/${runId}/cancel`);
}

/**
 * Rename a run and/or replace its notes. Returns the updated light row.
 *
 * `name` is trimmed and must be 1–200 characters; `notes` is trimmed, capped
 * at 5000 characters, and `""` clears it. The two fields are independent, so a
 * name box and a notes box can debounce separately; sending neither is a 400.
 */
export async function patchRun(
  projectId: string,
  runId: string,
  body: RunPatchInput,
): Promise<RunSummary> {
  const updated = await patch<RunSummary>(
    `${API_BASE}/${projectId}/runs/${runId}`,
    body,
  );
  // The cached full row still carries the old name/notes.
  const hit = runCache.get(cacheKey(projectId, runId));
  if (hit) {
    runCache.set(cacheKey(projectId, runId), {
      ...hit,
      name: updated?.name ?? hit.name,
      notes: updated?.notes ?? null,
    });
  }
  return updated;
}

/**
 * True while the run is not in a terminal state.
 *
 * `cancelled` is terminal as well as `done` and `error`, so anything that
 * decides "keep polling" must go through here rather than testing for
 * `done`/`error` by hand.
 */
export function isRunActive(status: string | undefined | null): boolean {
  return status === "queued" || status === "running";
}

/** True once the run can never change again (`done`, `error`, `cancelled`). */
export function isRunTerminal(status: string | undefined | null): boolean {
  return TERMINAL_RUN_STATUSES.includes(status as RunStatus);
}

/* ── Poller contract ── */

/**
 * How many *consecutive* failed polls are tolerated before the poller gives
 * up. One blip while a batch item saturates the backend is normal; three in a
 * row is not.
 */
export const POLL_MAX_CONSECUTIVE_ERRORS = 3;

/** What a poller should do after a failed `getRun`. */
export type PollDecision = "stop-deleted" | "stop-error" | "retry";

/**
 * Decide whether to keep polling after a failure.
 *
 * - 404 → the run was deleted underneath us; stop silently (`stop-deleted`).
 * - any other failure → retry until {@link POLL_MAX_CONSECUTIVE_ERRORS}
 *   consecutive failures, then `stop-error` and show `error.message`.
 *
 * `consecutiveFailures` counts this failure, so the first call passes 1.
 */
export function pollDecision(
  error: unknown,
  consecutiveFailures: number,
): PollDecision {
  if (isApiError(error) && error.status === 404) return "stop-deleted";
  return consecutiveFailures >= POLL_MAX_CONSECUTIVE_ERRORS ? "stop-error" : "retry";
}

/* ── Derived views (Plot Tools) ── */

/**
 * Replace the run's stored derived-view recipes.
 *
 * The backend validates the shape (max 50, each with a string `id`, a known
 * `kind` and a string `source`) and returns the list it stored, which is what
 * a later `GET /runs/{id}` will hand back.
 */
export async function patchRunViews(
  projectId: string,
  runId: string,
  views: ViewRecipe[],
): Promise<ViewRecipe[]> {
  const body = await patch<{ views: ViewRecipe[] }>(
    `${API_BASE}/${projectId}/runs/${runId}/views`,
    { views },
  );
  const stored = body?.views ?? [];
  // Keep a cached copy consistent so a compare picker does not serve stale views.
  const hit = runCache.get(cacheKey(projectId, runId));
  if (hit) runCache.set(cacheKey(projectId, runId), { ...hit, views: stored });
  viewsCache.set(runId, stored);
  return stored;
}

/**
 * Last views written for a run, by run id.
 *
 * The Plots tab is unmounted whenever the user switches to Results/Log and
 * back, and the `Run` object held by the builder still carries the `views` it
 * was fetched with. Without this, remounting would reset the gallery to the
 * stale list and the next edit would persist that, silently dropping views.
 */
const viewsCache = new Map<string, ViewRecipe[]>();

/** Views written since the page loaded for `runId`, or null if none were. */
export function cachedRunViews(runId: string): ViewRecipe[] | null {
  return viewsCache.get(runId) ?? null;
}

/* ── Cross-run plot cache (compare views) ── */

/**
 * Compare views need the *other* run's plots, which are heavy (~0.75 MB for an
 * HVAC run at grid 200). They never change once a run is `done`, so a small
 * module-level cache keeps a gallery with several compare cards to one fetch
 * per referenced run.
 */
const runCache = new Map<string, Run>();

/** How many full runs to keep — enough for a gallery of compare views. */
const RUN_CACHE_MAX = 12;

function cacheKey(projectId: string, runId: string): string {
  return `${projectId}/${runId}`;
}

/** `getRun`, memoised. Only terminal runs are cached; live ones always refetch. */
export async function getRunCached(projectId: string, runId: string): Promise<Run> {
  const key = cacheKey(projectId, runId);
  const hit = runCache.get(key);
  if (hit) return hit;
  const run = await getRun(projectId, runId);
  if (!isRunActive(run.status)) {
    if (runCache.size >= RUN_CACHE_MAX) {
      const oldest = runCache.keys().next().value;
      if (oldest !== undefined) runCache.delete(oldest);
    }
    runCache.set(key, run);
  }
  return run;
}

/** Drop one run (or everything) from the cache — used after a delete or re-run. */
export function clearRunCache(projectId?: string, runId?: string): void {
  if (!projectId || !runId) {
    runCache.clear();
    return;
  }
  runCache.delete(cacheKey(projectId, runId));
}
