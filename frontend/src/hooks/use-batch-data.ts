/**
 * Hook to load batch folder metadata and all runs from API.
 * Loads all runs client-side (max 500) for instant filtering.
 */

import { useState, useEffect, useCallback } from "react";
import { getBatch, getBatchRuns, type BatchRunsResponse } from "@/lib/batch-files";
import type { BatchFolder, BatchRun, SweepParameter } from "@/types/project-files";

interface BatchData {
  batch: BatchFolder | null;
  sweepAxes: SweepParameter[];
  allRuns: BatchRun[];
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
}

/* ── Sweep-axis rows ──
 * `GET /batches/{id}` returns `sweep_axes` rows straight off the SQL table
 * (`param_key`, `min_val`, `values_json`, …) while every consumer wants the
 * `SweepParameter` shape (`key`, `min`, `values`). The client types the rows as
 * `unknown[]` because the column set is not guaranteed, so narrow field by
 * field here and fall back to the batch's own `sweep_config` when a row does
 * not carry a usable key. */

/** A `sweep_axes` row, as either the SQL column names or the mapped names. */
interface RawSweepAxis {
  param_key?: unknown;
  key?: unknown;
  param_label?: unknown;
  label?: unknown;
  unit?: unknown;
  min_val?: unknown;
  min?: unknown;
  max_val?: unknown;
  max?: unknown;
  step_val?: unknown;
  step?: unknown;
  values_json?: unknown;
  values?: unknown;
}

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

const asNumber = (value: unknown): number | undefined => {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : undefined;
};

/** The numeric list of an axis, from `values_json` (TEXT) or `values` (array). */
function axisValues(raw: RawSweepAxis): number[] {
  let source: unknown = raw.values;
  if (typeof raw.values_json === "string") {
    try {
      source = JSON.parse(raw.values_json);
    } catch {
      source = undefined;
    }
  }
  if (!Array.isArray(source)) return [];
  return source.map(asNumber).filter((v): v is number => v !== undefined);
}

/** Map one raw row to a `SweepParameter`, or `null` when it has no key. */
function toSweepParameter(row: unknown): SweepParameter | null {
  if (typeof row !== "object" || row === null) return null;
  const raw = row as RawSweepAxis;
  const key = asString(raw.param_key) ?? asString(raw.key);
  if (!key) return null;
  return {
    key,
    label: asString(raw.param_label) ?? asString(raw.label) ?? key,
    unit: asString(raw.unit) ?? "",
    min: asNumber(raw.min_val) ?? asNumber(raw.min) ?? 0,
    max: asNumber(raw.max_val) ?? asNumber(raw.max) ?? 0,
    step: asNumber(raw.step_val) ?? asNumber(raw.step) ?? null,
    values: axisValues(raw),
  };
}

/** Distinct finite numbers a run parameter takes across the batch, ascending. */
function numericValues(runs: BatchRun[], key: string): number[] {
  const seen = new Set<number>();
  for (const run of runs) {
    const raw: number | string | undefined = run.params[key];
    if (raw === undefined || raw === null || String(raw).trim() === "") continue;
    const num = typeof raw === "number" ? raw : Number(raw);
    if (Number.isFinite(num)) seen.add(num);
  }
  return Array.from(seen).sort((a, b) => a - b);
}

/** Fill in min/max/values for axes the API stored as an empty 0..0 range. */
function repairAxes(axes: SweepParameter[], runs: BatchRun[]): SweepParameter[] {
  return axes.map((axis) => {
    const stored = axis.values ?? [];
    const looksEmpty = stored.length === 0 || axis.min === axis.max;
    if (!looksEmpty) return axis;
    const values = numericValues(runs, axis.key);
    if (values.length === 0) return axis;
    return { ...axis, min: values[0], max: values[values.length - 1], values };
  });
}

export function useBatchData(projectId: string, batchId: string): BatchData {
  const [batch, setBatch] = useState<BatchFolder | null>(null);
  const [sweepAxes, setSweepAxes] = useState<SweepParameter[]>([]);
  const [allRuns, setAllRuns] = useState<BatchRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const batchData = await getBatch(projectId, batchId);
      setBatch(batchData);
      // Map API sweep_axes (param_key, min_val, etc.) to SweepParameter shape (key, min, etc.)
      const rawAxes: unknown[] = batchData.sweep_axes ?? [];
      const fromAxes = rawAxes
        .map(toSweepParameter)
        .filter((a): a is SweepParameter => a !== null);
      const mappedAxes: SweepParameter[] = fromAxes.length > 0
        ? fromAxes
        : (batchData.sweep_config?.parameters ?? []);
      setSweepAxes(mappedAxes);

      /* The runs endpoint returns the SQL column name `batch_run_number`,
       * while `BatchRun` (and every consumer: the table's default sort, the
       * grid cell labels, the row labels) calls it `run_number`. Without a
       * mapping `run.run_number` would be undefined and the default sort
       * would compare NaN. Normalise here, next to the sweep-axis
       * mapping above, and keep `run_number` if a future backend sends it. */
      // Load ALL runs client-side (max 500 — well within client capacity)
      // Hard cap at 10 pages (10 × 100 = 1000) to prevent infinite loops
      const MAX_PAGES = 10;
      const allPages: BatchRun[] = [];
      let page = 1;
      let hasMore = true;
      while (hasMore && page <= MAX_PAGES) {
        const resp: BatchRunsResponse = await getBatchRuns(
          projectId,
          batchId,
          page,
          100,
        );
        allPages.push(
          ...resp.runs.map((run) => ({
            ...run,
            run_number:
              run.run_number ?? (run as { batch_run_number?: number }).batch_run_number ?? 0,
          })),
        );
        hasMore = allPages.length < resp.total;
        page++;
      }
      setAllRuns(allPages);

      /* Repair degenerate axis bounds from the runs themselves.
       *
       * A location batch's synthetic axes (lat, lng, wmm_date, B_EARTH_*) are
       * stored with min_val = max_val = 0 and an empty values_json, so every
       * slider read "0 - 0" and could not filter anything. The runs carry the
       * real values, so derive the bounds from them. Axes with no numeric
       * reading at all - `wmm_date` is DD/MM/YYYY text - are left alone; the
       * filter panel shows those as value pills instead of a slider. */
      setSweepAxes(repairAxes(mappedAxes, allPages));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load batch data");
    } finally {
      setLoading(false);
    }
  }, [projectId, batchId]);

  useEffect(() => {
    load();
  }, [load]);

  return { batch, sweepAxes, allRuns, loading, error, reload: load };
}
