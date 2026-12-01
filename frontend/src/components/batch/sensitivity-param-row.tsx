/**
 * One parameter of a one-at-a-time (sensitivity) batch.
 *
 * A row is one line of a grid: parameter · base · ± % | Values · amount · low
 * · high. With "± %" the low and high are worked out from the base and shown
 * read-only; with "Values" they are typed. A problem (no base value, a base of
 * 0 with a percentage, low not below high) shows on its own line under the row.
 * Below ~720 px of container width (`compact`) the row becomes two lines.
 */

import { Check } from "lucide-react";
import type { SensitivityRow, WizardAction } from "./batch-wizard-reducer";
import { cn } from "@/lib/utils";
import { displayLabel } from "@/components/ui/form-shell";
import { formatValue } from "@/lib/units";

interface Props {
  row: SensitivityRow;
  dispatch: React.Dispatch<WizardAction>;
  /** Two-line layout for narrow containers. */
  compact?: boolean;
}

/** Wide layout columns, shared with the header row in the sweeps step. */
export const SENSITIVITY_GRID_COLS = "grid-cols-[minmax(0,1fr)_84px_118px_76px_84px_84px]";

const inputClass = "ui-input ui-num h-7 text-label";

function fmt(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : formatValue(value, "", 6);
}

export function SensitivityParamRow({ row, dispatch, compact = false }: Props) {
  const label = displayLabel(row.label, row.key);
  const unit = row.unit ? ` ${row.unit}` : "";
  const baseText = fmt(row.base);

  const toggle = (
    <button
      type="button"
      role="checkbox"
      aria-checked={row.enabled}
      onClick={() => dispatch({ type: "TOGGLE_SENSITIVITY", key: row.key })}
      title={`${row.enabled ? "Keep" : "Vary"} ${label}${row.enabled ? " at its base value" : " one at a time"}`}
      data-tip={
        row.enabled
          ? "Untick to keep this parameter at its base value in every run."
          : "Tick to add two runs for this parameter, one at its low and one at its high value."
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

  const base = (
    <span
      className="ui-num min-w-0 truncate text-right text-label text-ink-2"
      title={`Base value ${baseText}${unit}`}
      data-tip="The parent file's value. Every other run holds this parameter here."
    >
      {baseText}
    </span>
  );

  const modeToggle = (
    <div className="ui-segmented" role="group" aria-label={`${label}: how to vary it`}>
      <button
        type="button"
        className="ui-segment"
        aria-pressed={row.mode === "percent"}
        data-tip="Sets the low and high values as a percentage below and above the base value."
        onClick={() => dispatch({ type: "SET_SENSITIVITY_MODE", key: row.key, mode: "percent" })}
      >
        ± %
      </button>
      <button
        type="button"
        className="ui-segment"
        aria-pressed={row.mode === "absolute"}
        data-tip="Lets you type the low and high values yourself."
        onClick={() => dispatch({ type: "SET_SENSITIVITY_MODE", key: row.key, mode: "absolute" })}
      >
        Values
      </button>
    </div>
  );

  const amount =
    row.mode === "percent" ? (
      <span className="flex min-w-0 items-center gap-1">
        <input
          type="text"
          inputMode="decimal"
          value={row.percent}
          onChange={(e) => dispatch({ type: "SET_SENSITIVITY_PERCENT", key: row.key, value: e.target.value })}
          placeholder="10"
          aria-label={`${label}: percentage either side of the base value`}
          data-tip="How far either side of the base value to go, in per cent. With 10, the low run is 10 % below base and the high run 10 % above."
          aria-invalid={row.error !== null || undefined}
          className={cn(inputClass, "min-w-0 flex-1")}
        />
        <span className="ui-unit shrink-0">%</span>
      </span>
    ) : (
      <span className="text-right text-label text-ink-3" aria-hidden="true">
        —
      </span>
    );

  const bound = (which: "low" | "high") => {
    const name = which === "low" ? "Low" : "High";
    if (row.mode === "absolute") {
      return (
        <input
          type="text"
          inputMode="decimal"
          value={which === "low" ? row.low : row.high}
          onChange={(e) =>
            dispatch({
              type: which === "low" ? "SET_SENSITIVITY_LOW" : "SET_SENSITIVITY_HIGH",
              key: row.key,
              value: e.target.value,
            })
          }
          placeholder={name}
          aria-label={`${label}: ${which} value`}
          data-tip={
            which === "low"
              ? "The value for this parameter's low run. It must be below the high value."
              : "The value for this parameter's high run. It must be above the low value."
          }
          aria-invalid={row.error !== null || undefined}
          className={inputClass}
        />
      );
    }
    const text = fmt(row.bounds?.[which]);
    return (
      <span
        className="ui-num min-w-0 truncate text-right text-label text-ink"
        title={`${name} value ${text}${unit}`}
        data-tip={`The value this parameter's ${which} run uses, worked out from the base value and the percentage.`}
      >
        {text}
      </span>
    );
  };

  const fixedNote = (
    row.base === null || row.base === undefined ? (
      <span className="min-w-0 truncate text-label text-ink-3" title="Not set in the parent file">
        Not set
      </span>
    ) : (
      <span
        className="min-w-0 truncate text-label text-ink-3"
        title={`Fixed at ${baseText}${unit}`}
        data-tip="Every run keeps the parent file's value. Tick the parameter to vary it."
      >
        Fixed at <span className="ui-num text-ink-2">{baseText}</span>
        {row.unit && <span className="ui-num"> {row.unit}</span>}
      </span>
    )
  );

  const problem = row.enabled && row.error && (
    <p className={cn("min-w-0 truncate text-meta text-alert", compact ? "mt-1 pl-[34px] pr-2" : "mt-0.5 pl-[26px]")} title={row.error}>
      {row.error}
    </p>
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
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 px-2">
          {toggle}
          {modeToggle}
        </div>
        <div className="mt-1.5 grid grid-cols-4 items-center gap-2 pl-[34px] pr-2">
          {base}
          {amount}
          {bound("low")}
          {bound("high")}
        </div>
        {problem}
      </div>
    );
  }

  return (
    <div className={cn("border-b border-rule px-2 py-1.5 last:border-b-0", row.enabled && "bg-raised/40")}>
      <div className={cn("grid min-h-7 items-center gap-x-3", SENSITIVITY_GRID_COLS)}>
        {toggle}
        {row.enabled ? (
          <>
            {base}
            {modeToggle}
            {amount}
            {bound("low")}
            {bound("high")}
          </>
        ) : (
          <span className="col-span-5 flex min-w-0">{fixedNote}</span>
        )}
      </div>
      {problem}
    </div>
  );
}
