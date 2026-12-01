/**
 * Client-side batch run filtering with progressive narrowing.
 * Filters all runs in memory (max 500), computes distinct remaining values.
 */

import { useState, useMemo, useCallback } from "react";
import type { BatchRun, SweepParameter } from "@/types/project-files";

/**
 * One active filter.
 *
 * `min`/`max` are numbers for a range. They may also be a string when the
 * filter pins a non-numeric swept value to one exact entry: location batches
 * sweep `wmm_date`, whose values are DD/MM/YYYY strings, and pinning one of
 * those is the only sensible filter on it.
 */
export interface RangeFilter {
  key: string;
  min?: FilterValue;
  max?: FilterValue;
}

/** A swept value as it arrives from the API: numeric, or a date-like string. */
export type FilterValue = number | string;

/** True when both ends are the same value, i.e. the axis is pinned. */
export function isExactFilter(f: RangeFilter): boolean {
  if (f.min === undefined || f.max === undefined) return false;
  if (typeof f.min === "number" && typeof f.max === "number") {
    return Math.abs(f.min - f.max) < 1e-9;
  }
  return String(f.min) === String(f.max);
}

/** The numeric reading of a swept value, or NaN when it has none. */
function numeric(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string" && value.trim() !== "") return Number(value);
  return NaN;
}

interface FilterState {
  filters: RangeFilter[];
  sortKey: string;
  sortDir: "asc" | "desc";
  page: number;
  perPage: number;
}

interface BatchFilterResult {
  filteredRuns: BatchRun[];
  totalFiltered: number;
  pageRuns: BatchRun[];
  totalPages: number;
  filters: RangeFilter[];
  sortKey: string;
  sortDir: "asc" | "desc";
  page: number;
  distinctRemaining: Record<string, FilterValue[]>;
  setFilter: (key: string, min?: FilterValue, max?: FilterValue) => void;
  clearFilter: (key: string) => void;
  clearAllFilters: () => void;
  setSort: (key: string) => void;
  setPage: (page: number) => void;
  setExactFilter: (key: string, value: FilterValue) => void;
}

export function useBatchFilter(
  allRuns: BatchRun[],
  sweepAxes: SweepParameter[],
  perPage = 50,
): BatchFilterResult {
  const [state, setState] = useState<FilterState>({
    filters: [],
    sortKey: "run_number",
    sortDir: "asc",
    page: 1,
    perPage,
  });

  // Apply all active filters (AND logic)
  const filteredRuns = useMemo(() => {
    if (state.filters.length === 0) return allRuns;

    return allRuns.filter((run) =>
      state.filters.every((f) => {
        const val: FilterValue | undefined = run.params[f.key];
        if (val === undefined || val === null) return false;

        /* A pinned axis is matched by value, so it works for `wmm_date` and
         * any other swept field whose values are not numbers. Numbers still
         * compare numerically, so a parameter stored as the string "2.50"
         * matches a pin of 2.5. */
        if (isExactFilter(f)) {
          const target = numeric(f.min);
          const num = numeric(val);
          if (Number.isFinite(target) && Number.isFinite(num)) {
            return Math.abs(num - target) < 1e-9;
          }
          return String(val) === String(f.min);
        }

        const num = numeric(val);
        if (!Number.isFinite(num)) return false;
        const lo = f.min === undefined ? undefined : numeric(f.min);
        const hi = f.max === undefined ? undefined : numeric(f.max);
        if (lo !== undefined && Number.isFinite(lo) && num < lo - 1e-9) return false;
        if (hi !== undefined && Number.isFinite(hi) && num > hi + 1e-9) return false;
        return true;
      }),
    );
  }, [allRuns, state.filters]);

  // Sort filtered runs
  const sortedRuns = useMemo(() => {
    const sorted = [...filteredRuns];
    sorted.sort((a, b) => {
      let aVal: number;
      let bVal: number;

      if (state.sortKey === "run_number") {
        aVal = a.run_number;
        bVal = b.run_number;
      } else if (state.sortKey === "calc_peak_b_field") {
        aVal = a.calc_peak_b_field ?? 0;
        bVal = b.calc_peak_b_field ?? 0;
      } else if (state.sortKey === "calc_peak_e_field") {
        aVal = a.calc_peak_e_field ?? 0;
        bVal = b.calc_peak_e_field ?? 0;
      } else {
        const aRaw: FilterValue | undefined = a.params[state.sortKey];
        const bRaw: FilterValue | undefined = b.params[state.sortKey];
        aVal = numeric(aRaw);
        bVal = numeric(bRaw);
        /* `wmm_date` and friends have no numeric reading; compare as text so
         * the column still sorts instead of collapsing into NaN. */
        if (!Number.isFinite(aVal) || !Number.isFinite(bVal)) {
          const cmp = String(aRaw ?? "").localeCompare(String(bRaw ?? ""));
          return state.sortDir === "asc" ? cmp : -cmp;
        }
      }
      return state.sortDir === "asc" ? aVal - bVal : bVal - aVal;
    });
    return sorted;
  }, [filteredRuns, state.sortKey, state.sortDir]);

  // Paginate — clamp page to valid range to avoid stale closure issues
  const totalPages = Math.max(1, Math.ceil(sortedRuns.length / state.perPage));
  const clampedPage = Math.min(state.page, totalPages);
  const pageRuns = useMemo(() => {
    const start = (clampedPage - 1) * state.perPage;
    return sortedRuns.slice(start, start + state.perPage);
  }, [sortedRuns, clampedPage, state.perPage]);

  // Compute distinct remaining values for progressive narrowing
  const distinctRemaining = useMemo(() => {
    const result: Record<string, FilterValue[]> = {};
    // Only skip axes pinned to exact value, not range-filtered ones
    const exactPinnedKeys = new Set(
      state.filters.filter(isExactFilter).map((f) => f.key),
    );

    for (const axis of sweepAxes) {
      if (exactPinnedKeys.has(axis.key)) continue;
      const valueSet = new Set<FilterValue>();
      for (const run of filteredRuns) {
        const val: FilterValue | undefined = run.params[axis.key];
        if (val !== undefined && val !== null) valueSet.add(val);
      }
      result[axis.key] = Array.from(valueSet).sort((a, b) => {
        const [na, nb] = [numeric(a), numeric(b)];
        if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
        return String(a).localeCompare(String(b));
      });
    }
    return result;
  }, [filteredRuns, sweepAxes, state.filters]);

  // Actions — all immutable state updates
  const setFilter = useCallback((key: string, min?: FilterValue, max?: FilterValue) => {
    setState((prev) => {
      const others = prev.filters.filter((f) => f.key !== key);
      const hasValue = min !== undefined || max !== undefined;
      return {
        ...prev,
        filters: hasValue ? [...others, { key, min, max }] : others,
        page: 1,
      };
    });
  }, []);

  const clearFilter = useCallback((key: string) => {
    setState((prev) => ({
      ...prev,
      filters: prev.filters.filter((f) => f.key !== key),
      page: 1,
    }));
  }, []);

  const clearAllFilters = useCallback(() => {
    setState((prev) => ({ ...prev, filters: [], page: 1 }));
  }, []);

  const setSort = useCallback((key: string) => {
    setState((prev) => ({
      ...prev,
      sortKey: key,
      sortDir: prev.sortKey === key && prev.sortDir === "asc" ? "desc" : "asc",
      page: 1,
    }));
  }, []);

  const setPage = useCallback(
    (p: number) => {
      setState((prev) => ({
        ...prev,
        page: Math.max(1, Math.min(p, totalPages)),
      }));
    },
    [totalPages],
  );

  const setExactFilter = useCallback((key: string, value: FilterValue) => {
    setState((prev) => {
      const others = prev.filters.filter((f) => f.key !== key);
      return {
        ...prev,
        filters: [...others, { key, min: value, max: value }],
        page: 1,
      };
    });
  }, []);

  return {
    filteredRuns,
    totalFiltered: filteredRuns.length,
    pageRuns,
    totalPages,
    filters: state.filters,
    sortKey: state.sortKey,
    sortDir: state.sortDir,
    page: clampedPage,
    distinctRemaining,
    setFilter,
    clearFilter,
    clearAllFilters,
    setSort,
    setPage,
    setExactFilter,
  };
}
