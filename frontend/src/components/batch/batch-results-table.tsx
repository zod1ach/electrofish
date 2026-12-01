/**
 * Sortable, paginated results table for batch runs.
 * Click to select, Shift+Click for range select, Ctrl+Click to toggle.
 * Drag to select multiple rows.
 *
 * The table scrolls sideways inside its own container (`data-allow-hscroll`)
 * so a batch with many swept axes never widens the page.
 */

import { useState, useCallback, useRef } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Check, ChevronLeft, ChevronRight, SquareArrowOutUpRight } from "lucide-react";
import type { BatchRun, SweepParameter } from "@/types/project-files";
import { displayUnit, formatNumberIn, formatValue, resultField } from "@/lib/units";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";
import { cn } from "@/lib/utils";
import { displayLabel } from "@/components/ui/form-shell";

interface BatchResultsTableProps {
  runs: BatchRun[];
  sweepAxes: SweepParameter[];
  selectedIds: Set<string>;
  onToggleSelect: (fileId: string) => void;
  onSelectRange: (fileIds: string[]) => void;
  /** Open one run's file, the same action a grid cell performs. */
  onOpenRun: (run: BatchRun) => void;
  sortKey: string;
  sortDir: "asc" | "desc";
  onSort: (key: string) => void;
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
  totalFiltered: number;
  /**
   * One-at-a-time batches: which parameter a run moved ("Current: low"), or
   * "Base values". Adds a Varied column after Run.
   */
  variedOf?: (run: BatchRun) => string;
}

interface Column {
  key: string;
  label: string;
  /** As shown, in the viewer's units. */
  unit: string;
  /** Numbers are right-aligned; text (dates) is left-aligned. */
  numeric: boolean;
}

function SortHeader({
  col,
  sortKey,
  sortDir,
  onSort,
}: {
  col: Column;
  sortKey: string;
  sortDir: "asc" | "desc";
  onSort: (key: string) => void;
}) {
  const active = sortKey === col.key;
  const full = col.unit ? `${col.label} (${col.unit})` : col.label;
  const Icon = !active ? ArrowUpDown : sortDir === "asc" ? ArrowUp : ArrowDown;
  return (
    <th
      scope="col"
      aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
      className="h-9 px-3 align-middle font-normal"
    >
      <button
        type="button"
        onClick={() => onSort(col.key)}
        title={`Sort by ${full}`}
        data-tip="Sorts the runs by this column. Click again to reverse the order."
        className={cn(
          "group flex w-full min-w-0 items-center gap-1 whitespace-nowrap text-label",
          col.numeric && "justify-end",
          active ? "text-ink" : "text-ink-2 hover:text-ink",
        )}
      >
        <span className="min-w-0 max-w-[180px] truncate">
          {col.label}
          {col.unit && <span className="ui-num text-ink-3"> {col.unit}</span>}
        </span>
        <Icon
          aria-hidden="true"
          className={cn("h-3.5 w-3.5 shrink-0", active ? "text-ink" : "text-ink-3 opacity-60 group-hover:opacity-100")}
        />
      </button>
    </th>
  );
}

/** Page numbers around the current page, at most seven. */
function pageWindow(page: number, totalPages: number): number[] {
  return Array.from({ length: Math.min(totalPages, 7) }, (_, i) => {
    if (totalPages <= 7) return i + 1;
    if (page <= 4) return i + 1;
    if (page >= totalPages - 3) return totalPages - 6 + i;
    return page - 3 + i;
  });
}

export function BatchResultsTable({
  runs,
  sweepAxes,
  selectedIds,
  onToggleSelect,
  onSelectRange,
  onOpenRun,
  sortKey,
  sortDir,
  onSort,
  page,
  totalPages,
  onPageChange,
  totalFiltered,
  variedOf,
}: BatchResultsTableProps) {
  const prefs = useUnitPrefs();
  /* A column is numeric unless its values are not (a location batch's
   * `wmm_date` is a DD/MM/YYYY string). */
  const paramCols: Column[] = sweepAxes.map((a) => ({
    key: a.key,
    label: displayLabel(a.label, a.key),
    unit: a.unit,
    numeric: !runs.some((r) => typeof r.params[a.key] === "string" && isNaN(Number(r.params[a.key]))),
  }));

  /* Labels, units and precision come from `lib/units.ts`. `calc_peak_b_field`
   * is stored in MICROTESLA, not tesla; reading the unit from the single
   * source of truth keeps the header from drifting out of step with the data. */
  const calcCols = (["calc_peak_b_field", "calc_peak_e_field"] as const).map((key) => {
    const field = resultField(key);
    return { key, label: field.label, unit: displayUnit(field.unit, prefs), stored: field.unit, precision: field.precision, numeric: true };
  });

  const runCol: Column = { key: "run_number", label: "Run", unit: "", numeric: true };

  // Drag selection state
  const [isDragging, setIsDragging] = useState(false);
  const dragStartIdx = useRef<number | null>(null);
  const lastClickIdx = useRef<number | null>(null);

  const handleRowMouseDown = useCallback((e: React.MouseEvent, idx: number, fileId: string) => {
    // Shift+click: range select from last click
    if (e.shiftKey && lastClickIdx.current !== null) {
      const start = Math.min(lastClickIdx.current, idx);
      const end = Math.max(lastClickIdx.current, idx);
      const rangeIds = runs.slice(start, end + 1).map((r) => r.file_id);
      onSelectRange(rangeIds);
      return;
    }

    // Ctrl/Cmd+click: toggle single
    if (e.ctrlKey || e.metaKey) {
      onToggleSelect(fileId);
      lastClickIdx.current = idx;
      return;
    }

    // Plain click: start drag selection
    setIsDragging(true);
    dragStartIdx.current = idx;
    lastClickIdx.current = idx;
    onSelectRange([fileId]);
  }, [runs, onToggleSelect, onSelectRange]);

  const handleRowMouseEnter = useCallback((idx: number) => {
    if (!isDragging || dragStartIdx.current === null) return;
    const start = Math.min(dragStartIdx.current, idx);
    const end = Math.max(dragStartIdx.current, idx);
    const rangeIds = runs.slice(start, end + 1).map((r) => r.file_id);
    onSelectRange(rangeIds);
  }, [isDragging, runs, onSelectRange]);

  const handleMouseUp = useCallback(() => {
    setIsDragging(false);
    dragStartIdx.current = null;
  }, []);

  const colCount = 4 + paramCols.length + calcCols.length + (variedOf ? 1 : 0);

  return (
    <div className="flex min-w-0 flex-col gap-3" onMouseUp={handleMouseUp} onMouseLeave={handleMouseUp}>
      <div className="min-w-0 overflow-hidden rounded-lg border border-rule bg-panel">
        <div data-allow-hscroll className="min-w-0 overflow-x-auto select-none">
          <table className="w-full border-collapse text-left">
            <thead className="border-b border-rule bg-sunken">
              <tr>
                {/* Selection */}
                <th className="h-9 w-10 pl-3" scope="col" aria-label="Selected" />
                <SortHeader col={runCol} sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
                {variedOf && (
                  <th
                    scope="col"
                    className="h-9 whitespace-nowrap px-3 text-left align-middle text-label font-normal text-ink-2"
                    data-tip="Which parameter each run moved to its low or high value. The base run moves none."
                  >
                    Varied
                  </th>
                )}
                {/* Swept param columns */}
                {paramCols.map((col) => (
                  <SortHeader key={col.key} col={col} sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
                ))}
                {/* Calc columns */}
                {calcCols.map((col) => (
                  <SortHeader key={col.key} col={col} sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
                ))}
                {/* Spacer: soaks up spare width so the data columns stay
                  * compact and the open button sits at the far right. */}
                <th className="w-full p-0" aria-hidden="true" />
                {/* Open — no sort, just the per-row action. */}
                <th className="h-9 w-10 pr-2" scope="col" aria-label="Open run" />
              </tr>
            </thead>
            <tbody>
              {runs.length === 0 && (
                <tr>
                  <td colSpan={colCount} className="py-10 text-center text-body text-ink-3">
                    No runs match the current filters
                  </td>
                </tr>
              )}
              {/* A plain click is already spoken for by drag-selection, so a row
                * opens on double-click and on the trailing button. The grid
                * view's cells have no drag gesture, so they open on a single
                * click; both views reach the same `onOpenRun`. */}
              {runs.map((run, idx) => {
                const isSelected = selectedIds.has(run.file_id);
                return (
                  <tr
                    key={run.file_id}
                    aria-selected={isSelected}
                    className={cn(
                      "h-9 cursor-pointer border-b border-rule last:border-b-0",
                      isSelected
                        ? "bg-signal/[0.06] shadow-[inset_2px_0_0_theme(colors.signal)] hover:bg-signal/[0.09]"
                        : "hover:bg-raised",
                    )}
                    onMouseDown={(e) => handleRowMouseDown(e, idx, run.file_id)}
                    onMouseEnter={() => handleRowMouseEnter(idx)}
                    onDoubleClick={() => onOpenRun(run)}
                    title={`Run ${run.run_number}`}
                    data-tip="Click or drag to select runs, and double-click to open the run's file. Hold Shift to select a range or Ctrl to add or remove one."
                    data-tip-keys="Shift Ctrl"
                  >
                    {/* Selection checkbox — toggles one row without disturbing
                      * the rest of the selection, unlike a plain row click. */}
                    <td className="pl-3">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={isSelected}
                        aria-label={`Select run ${run.run_number}`}
                        data-tip="Adds this run to the selection or removes it, leaving the other selected runs as they are."
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleSelect(run.file_id);
                        }}
                        className={cn(
                          "flex h-4 w-4 items-center justify-center rounded-[4px] border",
                          isSelected
                            ? "border-signal bg-signal text-signal-ink"
                            : "border-ink-3 bg-sunken text-transparent hover:border-ink-2",
                        )}
                      >
                        <Check className="h-3 w-3" strokeWidth={3} aria-hidden="true" />
                      </button>
                    </td>
                    <td className="ui-num whitespace-nowrap px-3 text-right text-label text-ink-3">
                      {run.run_number}
                    </td>
                    {variedOf && (
                      <td className="px-3 text-body text-ink-2">
                        <span className="block max-w-[16rem] truncate whitespace-nowrap" title={variedOf(run)}>
                          {variedOf(run)}
                        </span>
                      </td>
                    )}
                    {/* Param values */}
                    {paramCols.map((col) => (
                      <td
                        key={col.key}
                        className={cn("ui-num whitespace-nowrap px-3 text-body text-ink", col.numeric ? "text-right" : "text-left")}
                      >
                        {typeof run.params[col.key] === "number"
                          ? formatValue(run.params[col.key])
                          : (run.params[col.key] ?? "—")}
                      </td>
                    ))}
                    {/* Calc values — formatted with each field's own precision */}
                    {calcCols.map((col) => (
                      <td key={col.key} className="ui-num whitespace-nowrap px-3 text-right text-body text-ink">
                        {run[col.key] == null ? <span className="text-ink-3">—</span> : formatNumberIn(run[col.key], col.stored, col.precision, prefs)}
                      </td>
                    ))}
                    <td aria-hidden="true" />
                    {/* Open — an explicit, keyboard-reachable affordance. */}
                    <td className="pr-2 text-right">
                      <button
                        type="button"
                        aria-label={`Open run ${run.run_number}`}
                        title="Open this run's file"
                        data-tip="Opens the file holding this run's parameters, the same as double-clicking the row."
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenRun(run);
                        }}
                        className="ui-icon-btn"
                      >
                        <SquareArrowOutUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex min-w-0 items-center justify-between gap-3">
          <span
            className="ui-num truncate text-meta text-ink-3"
            data-tip="Runs that pass the filters are listed a page at a time."
          >
            Page {page} of {totalPages}, {totalFiltered} runs
          </span>
          <nav className="flex shrink-0 items-center gap-0.5" aria-label="Pages">
            <button
              type="button"
              onClick={() => onPageChange(page - 1)}
              disabled={page <= 1}
              className="ui-icon-btn"
              aria-label="Previous page"
              title="Previous page"
              data-tip="Shows the page of runs before this one."
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            {pageWindow(page, totalPages).map((pageNum) => (
              <button
                key={pageNum}
                type="button"
                onClick={() => onPageChange(pageNum)}
                aria-current={pageNum === page ? "page" : undefined}
                data-tip={pageNum === page ? "The page of runs shown now." : "Shows this page of runs."}
                className={cn(
                  "ui-num h-7 min-w-7 rounded-md px-1.5 text-label",
                  pageNum === page ? "bg-raised text-ink" : "text-ink-2 hover:bg-raised hover:text-ink",
                )}
              >
                {pageNum}
              </button>
            ))}
            <button
              type="button"
              onClick={() => onPageChange(page + 1)}
              disabled={page >= totalPages}
              className="ui-icon-btn"
              aria-label="Next page"
              title="Next page"
              data-tip="Shows the page of runs after this one."
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </nav>
        </div>
      )}
    </div>
  );
}
