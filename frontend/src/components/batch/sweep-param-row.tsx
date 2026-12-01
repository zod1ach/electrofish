/**
 * Single parameter sweep configuration row.
 * Checkbox to enable + range (min/max/step) or list (comma values) input.
 *
 * A row is one line of a grid: parameter · Range|List · min · max · step ·
 * count. Below ~720 px of container width (`compact`) it deliberately becomes
 * two lines: parameter · mode · count, then the inputs underneath.
 */

import { Check } from "lucide-react";
import type { SweepRow, WizardAction } from "./batch-wizard-reducer";
import { cn } from "@/lib/utils";
import { displayLabel } from "@/components/ui/form-shell";

interface Props {
  row: SweepRow;
  baseValue: string;
  dispatch: React.Dispatch<WizardAction>;
  /** Two-line layout for narrow containers. */
  compact?: boolean;
}

/** Wide layout columns, shared with the header row in the sweeps step. */
export const SWEEP_GRID_COLS = "grid-cols-[minmax(0,1fr)_104px_84px_84px_84px_56px]";

const inputClass = "ui-input ui-num h-7 text-label";

export function SweepParamRow({ row, baseValue, dispatch, compact = false }: Props) {
  const label = displayLabel(row.label, row.key);
  const count = row.values.length;

  const toggle = (
    <button
      type="button"
      role="checkbox"
      aria-checked={row.enabled}
      onClick={() => dispatch({ type: "TOGGLE_SWEEP", key: row.key })}
      title={`${row.enabled ? "Stop sweeping" : "Sweep"} ${label}${row.unit ? ` (${row.unit})` : ""}`}
      data-tip={
        row.enabled
          ? "Untick to stop varying this parameter. Every run then keeps the parent file's value."
          : "Tick to vary this parameter across the batch. Then give it a range or a list of values."
      }
      className="flex min-w-0 items-center gap-2.5 py-1 text-left"
    >
      <span
        aria-hidden="true"
        className={cn(
          "flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border",
          row.enabled ? "border-signal bg-signal text-signal-ink" : "border-ink-3 bg-sunken",
        )}
      >
        {row.enabled && <Check className="h-3 w-3" strokeWidth={3} />}
      </span>
      <span className={cn("min-w-0 truncate text-body", row.enabled ? "text-ink" : "text-ink-2")}>{label}</span>
      {row.unit && <span className="ui-unit shrink-0">{row.unit}</span>}
    </button>
  );

  const modeToggle = !row.enabled ? null : row.choices ? (
    /* A parameter with fixed choices (frequency: 50 or 60 Hz) is list-only. */
    <span
      className="ui-chip"
      title={`${label} can only be ${row.choices.join(" or ")}${row.unit ? ` ${row.unit}` : ""}`}
      data-tip="This parameter has fixed choices, so the batch runs each of them."
    >
      {row.choices.join(" or ")} only
    </span>
  ) : (
    <div className="ui-segmented" role="group" aria-label={`${label}: sweep mode`}>
      <button
        type="button"
        className="ui-segment"
        aria-pressed={row.mode === "range"}
        onClick={() => dispatch({ type: "SET_SWEEP_MODE", key: row.key, mode: "range" })}
        data-tip="Gives evenly spaced values from a minimum to a maximum in fixed steps."
      >
        Range
      </button>
      <button
        type="button"
        className="ui-segment"
        aria-pressed={row.mode === "list"}
        onClick={() => dispatch({ type: "SET_SWEEP_MODE", key: row.key, mode: "list" })}
        data-tip="Lets you type the exact values to run, separated by commas."
      >
        List
      </button>
    </div>
  );

  const countCell = (
    <span
      className={cn("ui-num text-right text-label", row.enabled && count > 0 ? "text-ink" : "text-ink-3")}
      title={row.enabled ? `${count} value${count === 1 ? "" : "s"}` : undefined}
      data-tip={
        row.enabled
          ? "How many values this parameter takes. The batch size is these counts multiplied together."
          : undefined
      }
    >
      {row.enabled ? (count > 0 ? `×${count}` : "—") : ""}
    </span>
  );

  const fixedNote = baseValue ? (
    <span
      className="min-w-0 truncate text-label text-ink-3"
      title={`Fixed at ${baseValue} ${row.unit}`.trim()}
      data-tip="Every run keeps the parent file's value. Tick the parameter to vary it."
    >
      Fixed at <span className="ui-num text-ink-2">{baseValue}</span>
      {row.unit && <span className="ui-num"> {row.unit}</span>}
    </span>
  ) : (
    <span className="min-w-0 truncate text-label text-ink-3" title="Not set in the parent file">
      Not set
    </span>
  );

  const rangeInputs = (
    <>
      <input
        type="text"
        inputMode="decimal"
        value={row.min}
        onChange={(e) => dispatch({ type: "SET_SWEEP_MIN", key: row.key, value: e.target.value })}
        placeholder="Min"
        aria-label={`${label} minimum`}
        data-tip="The first value of the range."
        className={inputClass}
      />
      <input
        type="text"
        inputMode="decimal"
        value={row.max}
        onChange={(e) => dispatch({ type: "SET_SWEEP_MAX", key: row.key, value: e.target.value })}
        placeholder="Max"
        aria-label={`${label} maximum`}
        data-tip="The last value of the range. It is included when the steps land on it."
        className={inputClass}
      />
      <input
        type="text"
        inputMode="decimal"
        value={row.step}
        onChange={(e) => dispatch({ type: "SET_SWEEP_STEP", key: row.key, value: e.target.value })}
        placeholder="Step"
        aria-label={`${label} step`}
        data-tip="The gap between values. A smaller step gives more runs."
        className={inputClass}
      />
    </>
  );

  const listInput = (
    <input
      type="text"
      value={row.listValues}
      onChange={(e) => dispatch({ type: "SET_SWEEP_LIST", key: row.key, values: e.target.value })}
      placeholder="For example: 500, 750, 1000, 1250"
      aria-label={`${label} values, separated by commas`}
      data-tip="Type each value to run, separated by commas. Each one becomes part of a run."
      title={row.listValues.length > 24 ? row.listValues : undefined}
      className={cn(inputClass, "col-span-3")}
    />
  );

  if (compact) {
    if (!row.enabled) {
      return (
        <div className="grid min-h-10 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-x-3 border-b border-rule px-2 py-1.5 last:border-b-0">
          {toggle}
          <span className="flex min-w-0 justify-end">{fixedNote}</span>
        </div>
      );
    }
    return (
      <div className="border-b border-rule bg-raised/40 py-2 last:border-b-0">
        <div className="grid grid-cols-[minmax(0,1fr)_auto_44px] items-center gap-x-3 px-2">
          {toggle}
          {modeToggle}
          {countCell}
        </div>
        <div className="mt-1.5 grid grid-cols-3 items-center gap-2 pl-[34px] pr-2">
          {row.mode === "range" ? rangeInputs : listInput}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "grid min-h-10 items-center gap-x-3 border-b border-rule px-2 py-1.5 last:border-b-0",
        SWEEP_GRID_COLS,
        row.enabled && "bg-raised/40",
      )}
    >
      {toggle}
      {row.enabled ? (
        <>
          {modeToggle}
          {row.mode === "range" ? rangeInputs : listInput}
        </>
      ) : (
        <span className="col-span-4 flex min-w-0">{fixedNote}</span>
      )}
      {countCell}
    </div>
  );
}
