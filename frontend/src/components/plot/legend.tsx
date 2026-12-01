/**
 * Multi-series legend as HTML chips directly above the plot, rather than text
 * drawn inside the plot area on top of the data.
 *
 * Click toggles a series, Shift+click shows only that one (again restores
 * all), double-click shows everything. The
 * chips carry `data-legend-*` attributes so the PNG export can redraw the
 * legend under its header band.
 */

import { cn } from "@/lib/utils";
import { middleEllipsis } from "./format";
import type { PlotAction } from "./types";

export interface LegendEntry {
  label: string;
  color: string;
}

export function PlotLegend({
  entries,
  hidden,
  dispatch,
}: {
  entries: LegendEntry[];
  hidden: number[];
  dispatch: (action: PlotAction) => void;
}) {
  if (entries.length <= 1) return null;
  return (
    <div
      data-plot-legend=""
      role="group"
      aria-label="Series"
      className="flex flex-wrap items-center gap-1.5 px-3 pt-2.5"
    >
      {entries.map((entry, i) => {
        const off = hidden.includes(i);
        const label = entry.label || `Series ${i + 1}`;
        return (
          <button
            key={`${label}-${i}`}
            type="button"
            data-legend-item=""
            data-label={label}
            data-color={entry.color}
            data-hidden={off ? "true" : "false"}
            aria-pressed={!off}
            title={label}
            data-tip={`Click to ${off ? "show" : "hide"} this curve. Shift-click to show only this one, double-click to show every curve.`}
            onClick={(e) =>
              dispatch(
                e.shiftKey
                  ? { type: "ISOLATE_SERIES", index: i, count: entries.length }
                  : { type: "TOGGLE_SERIES", index: i },
              )
            }
            onDoubleClick={(e) => {
              e.preventDefault();
              dispatch({ type: "SHOW_ALL_SERIES" });
            }}
            className={cn(
              "inline-flex h-6 max-w-[260px] shrink-0 items-center gap-1.5 rounded-sm border px-2 text-meta",
              "whitespace-nowrap select-none",
              off
                ? "border-rule bg-transparent text-ink-3 hover:text-ink-2"
                : "border-transparent bg-raised text-ink-2 hover:text-ink",
            )}
          >
            <span
              aria-hidden
              className="h-2 w-2 shrink-0 rounded-full border"
              style={{
                background: off ? "transparent" : entry.color,
                borderColor: entry.color,
              }}
            />
            <span className={cn("min-w-0 truncate", off && "line-through")}>
              {middleEllipsis(label, 34)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
