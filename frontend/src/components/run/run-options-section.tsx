/**
 * Setup column 3 · Options — the analysis-specific knobs.
 *
 * Fields come from the analysis catalogue (`AnalysisDef.options`): a `select`
 * renders as the shared `Select` (or, for two short choices, a segmented
 * control); `number` / `text` / `date` fields as a `ui-input` with the unit
 * inside the box. Labels sit above their control, one line each, with the full
 * label and its help in the tooltip.
 *
 * WMM date window: pygeomag 1.1.0 ships the WMM2025 coefficients, which are only
 * valid for 01/01/2025 – 31/12/2029. Files created before that (the dev data
 * stores 13/01/2024) would make every WMM run fail with "Time extends beyond
 * model 5-year life span", so a date default that falls outside the window is
 * replaced once, when the analysis is chosen, by today's date. Anything the user
 * types afterwards is left alone — including an out-of-window date, so the
 * backend error can still be seen.
 */

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import * as d3 from "d3";
import { cn } from "@/lib/utils";
import { Select, toGroup } from "@/components/ui/select";
import { RunSection, useNodeWidth } from "@/components/run/run-section";
import { CoverSegmentsEditor } from "@/components/run/cover-segments-editor";
import { UnitPicker, useUnitText } from "@/components/ui/unit-picker";
import { resolveUnit, toDisplay, unitChoices } from "@/lib/input-units";
import { getOptionUnits, optionUnitKey, setOptionUnit, subscribeOptionUnits } from "@/lib/option-units";
import {
  applicableOptionFields,
  estimateWmmLookups,
  visibleOptionFields,
  WMM_LOOKUP_LIMIT,
  type AnalysisDef,
  type OptionField,
} from "@/lib/analyses";
import { useAdvanced } from "@/lib/project-mode";
import { isValidDDMMYYYY } from "@/hooks/use-run-builder";
import type { RunOptions, RunOptionValue, RunSnapshot } from "@/types/runs";

/* ── WMM model validity window ── */

export const WMM_WINDOW_HELP = "WMM2025 is valid 01/01/2025 – 31/12/2029.";
const WMM_MIN_YEAR = 2025;
const WMM_MAX_YEAR = 2029;

/** Today as DD/MM/YYYY. */
export function todayDDMMYYYY(now: Date = new Date()): string {
  const dd = String(now.getDate()).padStart(2, "0");
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${now.getFullYear()}`;
}

/** Is a DD/MM/YYYY date inside the WMM2025 five-year window? */
export function isInWmmWindow(value: string): boolean {
  if (!isValidDDMMYYYY(value)) return false;
  const year = Number(value.slice(6, 10));
  return year >= WMM_MIN_YEAR && year <= WMM_MAX_YEAR;
}

/** A usable default date: keep the file's date when it is in window, else today. */
export function usableDefaultDate(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  return isInWmmWindow(text) ? text : todayDDMMYYYY();
}

/* ── Colour scale swatch ── */

const INTERPOLATORS: Record<string, (t: number) => string> = {
  viridis: d3.interpolateViridis,
  inferno: d3.interpolateInferno,
  magma: d3.interpolateMagma,
  plasma: d3.interpolatePlasma,
  cividis: d3.interpolateCividis,
};

export function ColorScaleSwatch({ scale, className }: { scale: string; className?: string }) {
  const interp = INTERPOLATORS[scale] ?? d3.interpolateViridis;
  const stops = Array.from({ length: 12 }, (_, i) => interp(i / 11)).join(", ");
  return (
    <div
      className={cn("h-1.5 w-full rounded-sm", className)}
      style={{ background: `linear-gradient(to right, ${stops})` }}
      aria-hidden
    />
  );
}

/* ── Field pieces ── */

/** Field label: one line, truncates, full label + help in the tooltip. */
function FieldLabel({
  htmlFor,
  id,
  label,
  help,
}: {
  htmlFor?: string;
  id?: string;
  label: string;
  help?: string;
}) {
  return htmlFor ? (
    <label htmlFor={htmlFor} className="ui-label" title={label} data-tip={help}>
      {label}
    </label>
  ) : (
    <span id={id} className="ui-label" title={label} data-tip={help}>
      {label}
    </span>
  );
}

/**
 * Text input with the unit drawn inside the box, on the right. When the value
 * may be typed in more than one unit the unit is a picker; the choice is
 * remembered per analysis and option, and `onChange` always receives the value
 * in the unit the analysis declares.
 */
function OptionInput({
  analysisId,
  field,
  value,
  onChange,
  error,
  disabled,
}: {
  analysisId: string;
  field: OptionField;
  value: string;
  onChange: (next: string) => void;
  error: string | null;
  disabled?: boolean;
}) {
  const inputId = `run-option-${field.key}`;
  const noteId = `${inputId}-note`;
  const storedUnit = field.unit && field.type !== "date" ? field.unit : "";
  const choices = storedUnit ? unitChoices(storedUnit, field.key) : [];
  const remembered = useSyncExternalStore(subscribeOptionUnits, getOptionUnits, getOptionUnits);
  const unit = storedUnit ? resolveUnit(remembered[optionUnitKey(analysisId, field.key)], storedUnit, choices) : null;
  const [shown, setShown] = useUnitText(value, storedUnit, unit ?? storedUnit, onChange);
  const canPick = !!unit && !disabled && choices.length > 1;
  const note = error ?? field.help ?? null;
  const fallback = String(field.default) === "" ? "Auto" : toDisplay(String(field.default), storedUnit, unit ?? storedUnit);
  return (
    <div className="ui-field">
      <FieldLabel htmlFor={inputId} label={field.label} help={field.help} />
      <div className="relative min-w-0">
        <input
          id={inputId}
          type="text"
          inputMode={field.type === "number" ? "decimal" : "text"}
          value={shown}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={note ? noteId : undefined}
          onChange={(e) => setShown(e.target.value)}
          placeholder={field.type === "date" ? "DD/MM/YYYY" : (field.placeholder ?? fallback)}
          className="ui-input ui-num"
          // Room for the unit: ~7.2 px per mono glyph at 12 px, plus the gaps
          // (and the chevron when the unit is a picker).
          style={unit ? { paddingRight: `${Math.round(unit.length * 7.2) + (canPick ? 34 : 18)}px` } : undefined}
        />
        {unit && canPick ? (
          <UnitPicker
            unit={unit}
            choices={choices}
            onChange={(next) => setOptionUnit(analysisId, field.key, next)}
            className="absolute right-1 top-1/2 -translate-y-1/2"
          />
        ) : unit ? (
          <span
            aria-hidden
            className="ui-unit pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2"
          >
            {unit}
          </span>
        ) : null}
      </div>
      {note && (
        <span id={noteId} className={cn("ui-help", error && "text-alert")}>
          {note}
        </span>
      )}
    </div>
  );
}

/** Narrowest an option column may get (matches the grid's `minmax`). */
const FIELD_MIN_PX = 152;
const FIELD_GAP_PX = 16;

/** Width of a segment label in the segment's own font (12 px Plex Sans, medium). */
let measureCtx: CanvasRenderingContext2D | null | undefined;
function labelWidth(text: string): number {
  if (measureCtx === undefined) {
    measureCtx = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    if (measureCtx) measureCtx.font = '500 12px "IBM Plex Sans", system-ui, sans-serif';
  }
  // Without a canvas, a deliberately generous 7.5 px per glyph.
  return measureCtx ? measureCtx.measureText(text).width : text.length * 7.5;
}

/**
 * Two short choices read better as a segmented control than as a dropdown:
 * both are visible and one click switches. Only when both labels fit in the
 * column at full length, though — segments share the width equally and never
 * truncate, so a column too narrow for "Resultant | Components" gets the
 * dropdown instead.
 */
function isSegmentable(field: OptionField, columnPx: number): boolean {
  const choices = field.options ?? [];
  if (choices.length !== 2 || columnPx <= 0) return false;
  const widest = Math.max(...choices.map((c) => labelWidth(c.label)));
  // 20 px of segment padding + 4 px of slack each, 6 px of frame.
  return choices.length * (widest + 24) + 6 <= columnPx;
}

function OptionSegmented({
  field,
  value,
  onChange,
  disabled,
}: {
  field: OptionField;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
}) {
  const labelId = `run-option-${field.key}-label`;
  return (
    <div className="ui-field">
      <FieldLabel id={labelId} label={field.label} help={field.help} />
      <div role="group" aria-labelledby={labelId} className="ui-segmented h-8 w-full">
        {(field.options ?? []).map((choice) => (
          <button
            key={choice.value}
            type="button"
            aria-pressed={value === choice.value}
            disabled={disabled}
            onClick={() => onChange(choice.value)}
            title={choice.label}
            data-tip={field.help ?? `Use this choice for ${field.label}.`}
            className="ui-segment h-full min-w-0 flex-1 truncate"
          >
            {choice.label}
          </button>
        ))}
      </div>
      {field.help && <span className="ui-help">{field.help}</span>}
    </div>
  );
}

/* ── Section ── */

export interface RunOptionsSectionProps {
  analysis: AnalysisDef | null;
  options: RunOptions;
  onChange: (key: string, value: RunOptionValue) => void;
  inputSnapshot: RunSnapshot | null;
  /** Batch subset picked in the Batch Explorer, if any. */
  subsetFileIds: string[] | null;
  onSubsetChange: (fileIds: string[] | null) => void;
  /** Subset the builder was opened with, kept so "All runs" can be undone. */
  presetSubsetFileIds?: string[] | null;
  locked?: boolean;
}

export function RunOptionsSection({
  analysis,
  options,
  onChange,
  inputSnapshot,
  subsetFileIds,
  onSubsetChange,
  presetSubsetFileIds,
  locked = false,
}: RunOptionsSectionProps) {
  /* Fix up out-of-window date defaults, once per analysis selection. */
  const patchedFor = useRef<string | null>(null);
  const snapshotKey = inputSnapshot ? `${inputSnapshot.name}|${inputSnapshot.tag}` : "";
  useEffect(() => {
    if (!analysis || locked) return;
    const key = `${analysis.id}|${snapshotKey}`;
    if (patchedFor.current === key) return;
    patchedFor.current = key;
    for (const field of analysis.options) {
      if (field.type !== "date") continue;
      const current = options[field.key];
      const next = usableDefaultDate(current);
      if (next !== current) onChange(field.key, next);
    }
    // `options` is intentionally read but not tracked: this runs once per
    // analysis + input pair, so later user edits are never overwritten.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis, locked, snapshotKey]);

  /* Column width of the options grid, for the segmented-control decision. */
  const [gridNode, setGridNode] = useState<HTMLDivElement | null>(null);
  const gridWidth = useNodeWidth(gridNode);
  const columns = Math.max(1, Math.floor((gridWidth + FIELD_GAP_PX) / (FIELD_MIN_PX + FIELD_GAP_PX)));
  const columnPx = gridWidth > 0 ? (gridWidth - FIELD_GAP_PX * (columns - 1)) / columns : 0;

  /* Basic mode shows the fields marked `basic`; the rest keep their values and are still sent.
     An advanced-only analysis (a stored run opened in basic mode) shows every field. */
  const advanced = useAdvanced();
  const showAll = advanced || !analysis?.basic;
  const modeFields = showAll ? (analysis?.options ?? []) : visibleOptionFields(analysis, { advanced: false });
  const hiddenCount = (analysis?.options.length ?? 0) - modeFields.length;
  /* Options about the Earth's field are left out for a DC cable without it. */
  const fields = applicableOptionFields(modeFields, inputSnapshot);

  const lookups = useMemo(() => {
    if (analysis?.id !== "wmm-grid-map") return null;
    return estimateWmmLookups(inputSnapshot, (options.resolution as string) ?? "0.5");
  }, [analysis, inputSnapshot, options.resolution]);

  if (!analysis) {
    return (
      <RunSection index={3} title="Options" dataTour="run-options">
        <p className="ui-help">Choose an analysis to see its options.</p>
      </RunSection>
    );
  }

  const subsetCount = presetSubsetFileIds?.length ?? 0;

  return (
    <RunSection index={3} title="Options" dataTour="run-options">
      <div
        ref={setGridNode}
        className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] items-start gap-4"
      >
        {fields.map((field) => {
          /* The batch subset picker is driven by the builder, not by `options`. */
          if (field.key === "subset") {
            const subsetItems = [
              { value: "all", label: "All runs" },
              ...(subsetCount > 0
                ? [{ value: "selected", label: `Selected ${subsetCount} runs` }]
                : []),
            ];
            return (
              <Select
                key={field.key}
                id="run-option-subset"
                label={field.label}
                tip="Run the analysis on every run in the batch, or only on the runs selected in the Batch Explorer."
                value={subsetFileIds && subsetFileIds.length > 0 ? "selected" : "all"}
                onValueChange={(v) =>
                  onSubsetChange(v === "selected" ? (presetSubsetFileIds ?? null) : null)
                }
                groups={toGroup(subsetItems)}
                disabled={locked}
                hint={subsetCount > 0 ? undefined : field.help}
              />
            );
          }

          const raw = options[field.key];
          const value = raw === undefined || raw === null ? "" : String(raw);

          if (field.type === "segments") {
            return (
              <CoverSegmentsEditor
                key={field.key}
                label={field.label}
                help={field.help}
                value={value}
                onChange={(next) => onChange(field.key, next)}
                disabled={locked}
              />
            );
          }

          if (field.type === "select" && isSegmentable(field, columnPx)) {
            return (
              <OptionSegmented
                key={field.key}
                field={field}
                value={value}
                onChange={(next) => onChange(field.key, next)}
                disabled={locked}
              />
            );
          }

          if (field.type === "select") {
            return (
              <div key={field.key} className="min-w-0 space-y-1.5">
                <Select
                  id={`run-option-${field.key}`}
                  label={field.label}
                  tip={field.help}
                  value={value}
                  onValueChange={(v) => onChange(field.key, v)}
                  groups={toGroup(field.options ?? [])}
                  disabled={locked}
                  hint={field.help}
                />
                {field.key === "colorscale" && <ColorScaleSwatch scale={value} />}
              </div>
            );
          }

          /* `text` fields are deliberately unvalidated here: `levels_uT` is a
             list ("1, 10, 100") and `z_pos` / `pole_spacing` are blank-means-
             "let the backend choose". Running them through the numeric test
             would paint a perfectly good value red. The backend's pydantic models
             and `param_defs` do validate them, and `lib/http.ts` turns a
             rejection into a readable message. */
          const error =
            field.type === "text"
              ? null
              : field.type === "date"
                ? value.trim() !== "" && !isValidDDMMYYYY(value.trim())
                  ? "Use DD/MM/YYYY."
                  : null
                : value.trim() !== "" && !Number.isFinite(Number(value))
                  ? "Must be a number."
                  : null;

          const withHelp: OptionField =
            field.type === "date" ? { ...field, help: WMM_WINDOW_HELP } : field;

          return (
            <OptionInput
              key={field.key}
              analysisId={analysis.id}
              field={withHelp}
              value={value}
              onChange={(next) => onChange(field.key, next)}
              error={error}
              disabled={locked}
            />
          );
        })}
      </div>

      {lookups !== null && (
        <p className={cn("ui-help", lookups > WMM_LOOKUP_LIMIT && "text-alert")}>
          <span className="ui-num">{lookups.toLocaleString()}</span> WMM lookups
          {lookups > WMM_LOOKUP_LIMIT
            ? `, above the ${WMM_LOOKUP_LIMIT.toLocaleString()} limit: use a coarser resolution.`
            : ` (limit ${WMM_LOOKUP_LIMIT.toLocaleString()}).`}
        </p>
      )}

      {fields.length === 0 && <p className="ui-help">This analysis has no options in Basic.</p>}
      {hiddenCount > 0 && <p className="ui-help">More options are in Advanced.</p>}
    </RunSection>
  );
}
