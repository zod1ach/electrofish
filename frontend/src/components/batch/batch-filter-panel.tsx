/**
 * Batch Explorer filter panel.
 * One dual-range slider per swept param, live count, progressive narrowing pills.
 *
 * The pills are the whole point of "progressive narrowing": every time a
 * filter moves, each remaining axis reports the values that still have runs
 * behind them, and clicking one pins that axis to a single value. They are
 * shown whenever an axis has a handful of distinct values left — waiting for
 * a filter to exist first would make them unreachable on the batches that need them
 * most (location batches, whose axes have no usable slider bounds).
 */

import { X } from "lucide-react";
import { DualRangeSlider } from "./dual-range-slider";
import type { SweepParameter } from "@/types/project-files";
import type { FilterValue, RangeFilter } from "@/hooks/use-batch-filter";
import { isExactFilter } from "@/hooks/use-batch-filter";
import { formatValue } from "@/lib/units";
import { displayLabel } from "@/components/ui/form-shell";

/** Most pills to render before falling back to a "+N more" count. */
const MAX_PILLS = 12;

interface BatchFilterPanelProps {
  sweepAxes: SweepParameter[];
  filters: RangeFilter[];
  distinctRemaining: Record<string, FilterValue[]>;
  totalRuns: number;
  filteredCount: number;
  onSetFilter: (key: string, min?: FilterValue, max?: FilterValue) => void;
  onClearFilter: (key: string) => void;
  onClearAll: () => void;
  onExactFilter: (key: string, value: FilterValue) => void;
  /** Collapses the filter column. */
  onHide?: () => void;
}

/** A pill's label: numbers get the shared formatter, text is shown as typed. */
function pillLabel(value: FilterValue, precision?: number): string {
  return typeof value === "number" ? formatValue(value, "", precision) : String(value);
}

/**
 * Labels for a whole pill row, at the lowest precision that keeps them apart.
 *
 * A location batch's `B_EARTH_*` values differ in the fourth decimal, so at
 * the default four significant figures nine distinct values render as three
 * repeated labels and clicking a pill looks broken. Raise the precision until
 * the labels are distinct, or give up at the point where they never will be.
 */
function pillLabels(values: FilterValue[]): string[] {
  for (const precision of [undefined, 6, 8, 10]) {
    const labels = values.map((v) => pillLabel(v, precision));
    if (new Set(labels).size === labels.length) return labels;
  }
  return values.map((v) => pillLabel(v, 12));
}

export function BatchFilterPanel({
  sweepAxes,
  filters,
  distinctRemaining,
  totalRuns,
  filteredCount,
  onSetFilter,
  onClearFilter,
  onClearAll,
  onExactFilter,
  onHide,
}: BatchFilterPanelProps) {
  const hasActiveFilters = filters.length > 0;

  const getFilter = (key: string): RangeFilter | undefined =>
    filters.find((f) => f.key === key);

  return (
    <div className="ui-card min-w-0">
      {/* Header */}
      <div className="flex h-10 min-w-0 items-center justify-between gap-2 border-b border-rule pl-3 pr-1.5">
        <div className="flex min-w-0 items-baseline gap-2">
          <h3 className="ui-heading">Filters</h3>
          <span
            className="ui-num truncate text-meta text-ink-3"
            title={`Runs matching the filters: ${filteredCount} of ${totalRuns}`}
            data-tip="Runs that pass every filter, out of all runs in the batch."
          >
            {filteredCount}/{totalRuns}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {hasActiveFilters && (
            <button
              type="button"
              onClick={onClearAll}
              className="ui-btn ui-btn-sm ui-btn-ghost px-2"
              data-tip="Removes every filter and pin so all runs show again."
            >
              Clear all
            </button>
          )}
          {onHide && (
            <button
              type="button"
              onClick={onHide}
              className="ui-icon-btn"
              aria-label="Hide filters"
              title="Hide filters"
              data-tip="Folds the filter column away to give the results more room. The filters keep working."
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* One control per swept param */}
      <div className="flex flex-col divide-y divide-rule">
        {sweepAxes.map((axis) => {
          const filter = getFilter(axis.key);
          const remaining = distinctRemaining[axis.key] ?? [];
          const pinned = filter ? isExactFilter(filter) : false;
          const label = displayLabel(axis.label, axis.key);

          /* An axis with no spread has nothing to drag: location batches
           * store 0..0 for their synthetic axes, and a single-valued axis is
           * already fully determined. Those get pills (or a pinned readout). */
          const hasRange = Number.isFinite(axis.min) && Number.isFinite(axis.max) && axis.max > axis.min;

          const shown = remaining.slice(0, MAX_PILLS);
          const labels = pillLabels(shown);
          const low = typeof filter?.min === "number" ? filter.min : undefined;
          const high = typeof filter?.max === "number" ? filter.max : undefined;

          return (
            <div key={axis.key} className="flex min-w-0 flex-col gap-2 px-3 py-3">
              {hasRange ? (
                <DualRangeSlider
                  min={axis.min}
                  max={axis.max}
                  step={axis.step ?? 0.001}
                  values={axis.values ?? []}
                  low={low}
                  high={high}
                  unit={axis.unit}
                  label={label}
                  onChange={(nextLow, nextHigh) => {
                    if (nextLow === undefined && nextHigh === undefined) {
                      onClearFilter(axis.key);
                    } else {
                      onSetFilter(axis.key, nextLow, nextHigh);
                    }
                  }}
                />
              ) : (
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <span className="ui-label min-w-0" title={axis.unit ? `${label} (${axis.unit})` : label}>
                    {label}
                    {axis.unit && <span className="ui-unit font-normal"> {axis.unit}</span>}
                  </span>
                  <span
                    className="ui-num shrink-0 text-meta text-ink-3"
                    data-tip={
                      pinned
                        ? "This parameter is pinned to one value."
                        : "Different values of this parameter among the runs that pass the other filters."
                    }
                  >
                    {pinned
                      ? `= ${pillLabel(filter!.min as FilterValue)}`
                      : `${remaining.length} value${remaining.length === 1 ? "" : "s"}`}
                  </span>
                </div>
              )}

              {/* Progressive narrowing: the values that still have runs. */}
              {pinned ? (
                <div>
                  <button
                    type="button"
                    onClick={() => onClearFilter(axis.key)}
                    className="ui-chip ui-chip-signal max-w-full hover:bg-signal/20"
                    title={`Pinned to ${pillLabel(filter!.min as FilterValue)}`}
                    data-tip="Removes this pin so every value of the parameter shows again."
                  >
                    <X className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="ui-num truncate">Pinned to {pillLabel(filter!.min as FilterValue)}</span>
                  </button>
                </div>
              ) : (
                /* A lone remaining value still gets a pill: it is the one
                 * click that pins the axis, which is how the grid view's
                 * "exactly two free axes" state is reached. */
                remaining.length > 0 && (
                  <div className="flex min-w-0 flex-wrap items-center gap-1">
                    {shown.map((val, i) => (
                      <button
                        key={String(val)}
                        type="button"
                        onClick={() => onExactFilter(axis.key, val)}
                        title={`Show only ${label} = ${labels[i]}`}
                        data-tip="Pins this parameter to this value so only matching runs show. Pin all but two parameters to use the grid view."
                        className="ui-chip ui-num max-w-full hover:bg-rule-strong hover:text-ink"
                      >
                        <span className="truncate">{labels[i]}</span>
                      </button>
                    ))}
                    {remaining.length > MAX_PILLS && (
                      <span
                        className="ui-num text-meta text-ink-3"
                        data-tip="More values exist than fit here. Narrow the other filters to see them."
                      >
                        +{remaining.length - MAX_PILLS} more
                      </span>
                    )}
                  </div>
                )
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
