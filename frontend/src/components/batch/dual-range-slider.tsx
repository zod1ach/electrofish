/**
 * Two-thumb range slider for filtering numeric ranges.
 * Snaps to discrete values. Thin track, signal thumbs, mono values.
 *
 * The thumbs are `role="slider"` elements driven by pointer capture on the
 * track (and the arrow keys), not two stacked native range inputs: stacked
 * inputs physically overlap, and the low thumb could end up unreachable
 * underneath the high one.
 */

import { useCallback, useRef } from "react";
import { X } from "lucide-react";
import { formatValue } from "@/lib/units";

interface DualRangeSliderProps {
  min: number;
  max: number;
  step: number;
  values: number[];
  low: number | undefined;
  high: number | undefined;
  unit: string;
  onChange: (low: number | undefined, high: number | undefined) => void;
  label: string;
}

const boxClass =
  "ui-input ui-num h-7 min-w-0 flex-1 px-2 text-label [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none";

export function DualRangeSlider({
  min,
  max,
  step,
  values,
  low,
  high,
  unit,
  onChange,
  label,
}: DualRangeSliderProps) {
  const currentLow = low ?? min;
  const currentHigh = high ?? max;

  const range = max - min || 1;
  const lowPct = ((currentLow - min) / range) * 100;
  const highPct = ((currentHigh - min) / range) * 100;

  const snapToValue = useCallback(
    (n: number): number => {
      if (values.length === 0) return n;
      let closest = values[0];
      let closestDist = Math.abs(n - closest);
      for (const v of values) {
        const dist = Math.abs(n - v);
        if (dist < closestDist) {
          closest = v;
          closestDist = dist;
        }
      }
      return closest;
    },
    [values],
  );

  /* Same rules as a pair of native range inputs: the low thumb never passes the
   * high one and vice versa, and an untouched end stays `undefined`. */
  const setLowValue = useCallback(
    (raw: number) => {
      const snapped = snapToValue(raw);
      onChange(Math.min(snapped, currentHigh), high);
    },
    [snapToValue, currentHigh, high, onChange],
  );

  const setHighValue = useCallback(
    (raw: number) => {
      const snapped = snapToValue(raw);
      onChange(low, Math.max(snapped, currentLow));
    },
    [snapToValue, currentLow, low, onChange],
  );

  /* ── Pointer: grab the nearer thumb, follow the pointer while captured ── */
  const trackRef = useRef<HTMLDivElement>(null);
  const dragging = useRef<"low" | "high" | null>(null);

  const valueAt = (clientX: number): number => {
    const el = trackRef.current;
    if (!el) return min;
    const r = el.getBoundingClientRect();
    const t = r.width > 0 ? Math.max(0, Math.min(1, (clientX - r.left) / r.width)) : 0;
    return min + t * (max - min);
  };

  const applyDrag = (which: "low" | "high", clientX: number) => {
    const v = valueAt(clientX);
    if (which === "low") setLowValue(v);
    else setHighValue(v);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const v = valueAt(e.clientX);
    const dLow = Math.abs(v - currentLow);
    const dHigh = Math.abs(v - currentHigh);
    /* Coinciding thumbs: move whichever way the pointer went. */
    const which: "low" | "high" = dLow < dHigh ? "low" : dHigh < dLow ? "high" : v < currentLow ? "low" : "high";
    dragging.current = which;
    e.currentTarget.setPointerCapture(e.pointerId);
    applyDrag(which, e.clientX);
    (e.currentTarget.querySelector(`[data-thumb="${which}"]`) as HTMLElement | null)?.focus();
    e.preventDefault();
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragging.current) applyDrag(dragging.current, e.clientX);
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    dragging.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  /* ── Keyboard: arrows step through the swept values ── */
  const sorted = values.length > 0 ? [...values].sort((a, b) => a - b) : [];
  const stepFrom = (v: number, dir: 1 | -1): number => {
    if (sorted.length === 0) return v + dir * (step || (max - min) / 100);
    if (dir > 0) return sorted.find((x) => x > v + 1e-12) ?? sorted[sorted.length - 1];
    return [...sorted].reverse().find((x) => x < v - 1e-12) ?? sorted[0];
  };

  const onThumbKey = (which: "low" | "high") => (e: React.KeyboardEvent<HTMLDivElement>) => {
    const cur = which === "low" ? currentLow : currentHigh;
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") next = stepFrom(cur, 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = stepFrom(cur, -1);
    else if (e.key === "Home") next = min;
    else if (e.key === "End") next = max;
    if (next === null) return;
    e.preventDefault();
    if (which === "low") setLowValue(next);
    else setHighValue(next);
  };

  const isExact =
    low !== undefined && high !== undefined && Math.abs(low - high) < 1e-9;
  const active = low !== undefined || high !== undefined;

  /* Through lib/units so a derived bound such as 19576.876708522846 reads as
   * 1.958e+4 rather than filling the row. */
  const readout = isExact
    ? `= ${formatValue(low)}`
    : `${formatValue(currentLow)} – ${formatValue(currentHigh)}`;

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="ui-label min-w-0" title={unit ? `${label} (${unit})` : label}>
          {label}
          {unit && <span className="ui-unit font-normal"> {unit}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-1">
          <span
            className={`ui-num whitespace-nowrap text-meta ${active ? "text-ink" : "text-ink-3"}`}
            title={`${readout}${unit ? ` ${unit}` : ""}`}
            data-tip="The range of this parameter that runs must fall in to be shown."
          >
            {readout}
          </span>
          {active && (
            <button
              type="button"
              onClick={() => onChange(undefined, undefined)}
              className="ui-icon-btn h-5 w-5"
              aria-label={`Clear the ${label} filter`}
              title={`Clear the ${label} filter`}
              data-tip="Removes this filter so runs with any value of the parameter show again."
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </span>
      </div>

      <div
        ref={trackRef}
        className="relative h-4 cursor-pointer touch-none select-none"
        data-tip="Drag either end to show only runs inside that range. With an end focused, the arrow keys step it."
        data-tip-keys="Left Right Home End"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-rule" />
        <div
          className="absolute top-1/2 h-1 -translate-y-1/2 rounded-full bg-signal/40"
          style={{ left: `${lowPct}%`, width: `${Math.max(0, highPct - lowPct)}%` }}
        />
        {(["low", "high"] as const).map((which) => {
          const v = which === "low" ? currentLow : currentHigh;
          const pct = which === "low" ? lowPct : highPct;
          return (
            <div
              key={which}
              data-thumb={which}
              role="slider"
              tabIndex={0}
              aria-label={`${label}: ${which === "low" ? "lower" : "upper"} bound`}
              aria-valuemin={min}
              aria-valuemax={max}
              aria-valuenow={v}
              aria-valuetext={`${formatValue(v)}${unit ? ` ${unit}` : ""}`}
              onKeyDown={onThumbKey(which)}
              className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 cursor-grab rounded-full border-2 border-abyss bg-signal active:cursor-grabbing"
              style={{ left: `${pct}%`, zIndex: which === "high" ? 2 : 1 }}
            />
          );
        })}
      </div>

      <div className="flex min-w-0 items-center gap-1.5">
        <input
          type="number"
          value={low ?? ""}
          placeholder={formatValue(min)}
          aria-label={`${label}: minimum`}
          data-tip="Type the lowest value to show. Leave it empty for no lower limit."
          onChange={(e) => {
            const val = e.target.value ? parseFloat(e.target.value) : undefined;
            onChange(val, high);
          }}
          className={boxClass}
        />
        <span className="shrink-0 text-meta text-ink-3">to</span>
        <input
          type="number"
          value={high ?? ""}
          placeholder={formatValue(max)}
          aria-label={`${label}: maximum`}
          data-tip="Type the highest value to show. Leave it empty for no upper limit."
          onChange={(e) => {
            const val = e.target.value ? parseFloat(e.target.value) : undefined;
            onChange(low, val);
          }}
          className={boxClass}
        />
      </div>
    </div>
  );
}
