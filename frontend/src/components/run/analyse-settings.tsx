/**
 * The settings column of the Analyse dialog: one panel per tool.
 *
 * Each panel edits a draft the dialog owns, so the source plot (with the
 * slice drawn on it, or the threshold's edge) and the result beside it follow
 * every change as it is made.
 */

import { Circle, MoveHorizontal, MoveUpRight, MoveVertical, Spline, X } from "lucide-react";
import type { ComponentType } from "react";
import { cn } from "@/lib/utils";
import { NumberBox } from "@/components/ui/number-box";
import { Select, toGroup, type SelectGroupDef, type SelectItemDef } from "@/components/ui/select";
import { fmtNum, SAMPLES_MAX, SAMPLES_MIN, SERIES_COLORS } from "@/lib/plot-ops";
import { thresholdFacts } from "@/lib/derived-views";
import { unitConversion } from "@/lib/unit-prefs";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";
import type { SliceMode, ThresholdOp, ThresholdStats } from "@/types/views";

/* ── Shared ── */

export function SettingsGroup({ title, children, help }: { title: string; children: React.ReactNode; help?: string }) {
  return (
    <section className="space-y-3 border-b border-rule py-4 first:pt-1 last:border-0">
      <h3 className="ui-heading" title={title}>
        {title}
      </h3>
      {children}
      {help && <p className="ui-help">{help}</p>}
    </section>
  );
}

/** Choices as large buttons with an icon, one per row: the first decision of a tool. */
function ChoiceList<T extends string>({
  label,
  value,
  choices,
  onChange,
}: {
  label: string;
  value: T;
  choices: { value: T; label: string; detail: string; icon: ComponentType<{ className?: string }>; disabled?: boolean }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid gap-1.5">
      {choices.map((c) => {
        const on = c.value === value;
        const Icon = c.icon;
        return (
          <button
            key={c.value}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={c.disabled}
            onClick={() => onChange(c.value)}
            data-tip={c.detail}
            className={cn(
              "flex min-w-0 items-center gap-3 rounded-md border px-3 py-2 text-left transition-colors duration-[120ms]",
              on ? "border-signal/60 bg-signal/10" : "border-rule hover:bg-raised",
              c.disabled && "cursor-default opacity-50 hover:bg-transparent",
            )}
          >
            <Icon className={cn("h-4 w-4 shrink-0", on ? "text-signal" : "text-ink-3")} aria-hidden />
            <span className="min-w-0">
              <span className="block truncate text-body text-ink">{c.label}</span>
              <span className="block truncate text-meta text-ink-3">{c.detail}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** A range slider with its value field, for a position on the plot. */
function RangeField({
  id,
  label,
  unit,
  value,
  min,
  max,
  step,
  onChange,
}: {
  id: string;
  label: string;
  unit?: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
}) {
  const s = step ?? (max - min) / 400;
  return (
    <div className="space-y-2">
      <NumberBox
        id={id}
        label={label}
        unit={unit}
        value={value}
        min={min}
        max={max}
        hint={`From ${fmtNum(min)} to ${fmtNum(max)}${unit ? ` ${unit}` : ""}`}
        onChange={(v) => v !== null && onChange(v)}
      />
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={s > 0 ? s : "any"}
        value={Math.min(max, Math.max(min, value))}
        onChange={(e) => onChange(Number(e.target.value))}
        data-tip="Drag to move the slice. The source plot shows where it lies and the result updates as you drag."
        className="w-full cursor-pointer accent-signal"
      />
    </div>
  );
}

/* ── Slice ── */

export interface SliceDraft {
  mode: SliceMode;
  /** Position of a horizontal line (y) and of a vertical one (x). */
  y: number;
  x: number;
  theta: number;
  r: number;
  samples: number;
  /** A drawn line's ends. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function SliceSettings({
  draft,
  onChange,
  bounds,
  radiusMax,
  xUnit,
  yUnit,
}: {
  draft: SliceDraft;
  onChange: (patch: Partial<SliceDraft>) => void;
  bounds: { x: [number, number]; y: [number, number] };
  radiusMax: number | null;
  xUnit: string;
  yUnit: string;
}) {
  const modes: { value: SliceMode; label: string; detail: string; icon: ComponentType<{ className?: string }> }[] = [
    { value: "h", label: "Horizontal line", detail: "Values along x at one height", icon: MoveHorizontal },
    { value: "v", label: "Vertical line", detail: "Values along y at one x position", icon: MoveVertical },
    { value: "ray", label: "Ray from the centre", detail: "Values outwards from the cable, at one angle", icon: MoveUpRight },
    { value: "circle", label: "Circle around the centre", detail: "Values all the way round, at one radius", icon: Circle },
  ];
  if (draft.mode === "segment") modes.push({ value: "segment", label: "Drawn line", detail: "Values along a line between two points", icon: Spline });
  return (
    <>
      <SettingsGroup title="Slice along">
        <ChoiceList label="Slice along" value={draft.mode} choices={modes} onChange={(mode) => onChange({ mode })} />
      </SettingsGroup>
      <SettingsGroup
        title="Position"
        help={
          draft.mode === "segment"
            ? undefined
            : draft.mode === "circle"
              ? "Click the source plot to set the radius. Values on a circle are read off the map. The run's own around-the-cable plot is exact."
              : draft.mode === "ray"
                ? "Click the source plot to set the angle. 0° points east (right), counter-clockwise."
                : "Click the source plot to move the line."
        }
      >
        {draft.mode === "h" && (
          <RangeField id="slice-y" label="Height y" unit={yUnit} value={draft.y} min={bounds.y[0]} max={bounds.y[1]} onChange={(y) => onChange({ y })} />
        )}
        {draft.mode === "v" && (
          <RangeField id="slice-x" label="Position x" unit={xUnit} value={draft.x} min={bounds.x[0]} max={bounds.x[1]} onChange={(x) => onChange({ x })} />
        )}
        {draft.mode === "ray" && (
          <RangeField id="slice-theta" label="Angle" unit="°" value={draft.theta} min={0} max={360} step={0.5} onChange={(theta) => onChange({ theta })} />
        )}
        {draft.mode === "circle" && radiusMax !== null && (
          <RangeField
            id="slice-r"
            label="Radius"
            unit={xUnit || "m"}
            value={draft.r}
            min={radiusMax / 1000}
            max={radiusMax}
            onChange={(r) => onChange({ r })}
          />
        )}
        {draft.mode === "segment" && (
          <div className="grid grid-cols-2 gap-3">
            <NumberBox id="slice-x0" label="Start x" unit={xUnit} value={draft.x0} onChange={(v) => v !== null && onChange({ x0: v })} />
            <NumberBox id="slice-y0" label="Start y" unit={yUnit} value={draft.y0} onChange={(v) => v !== null && onChange({ y0: v })} />
            <NumberBox id="slice-x1" label="End x" unit={xUnit} value={draft.x1} onChange={(v) => v !== null && onChange({ x1: v })} />
            <NumberBox id="slice-y1" label="End y" unit={yUnit} value={draft.y1} onChange={(v) => v !== null && onChange({ y1: v })} />
          </div>
        )}
      </SettingsGroup>
      <SettingsGroup title="Resolution" help="Points read along the slice. More points show sharper detail near the cable.">
        <NumberBox
          id="slice-samples"
          label="Samples"
          value={draft.samples}
          min={SAMPLES_MIN}
          max={SAMPLES_MAX}
          onChange={(v) => v !== null && onChange({ samples: Math.round(v) })}
        />
      </SettingsGroup>
    </>
  );
}

/* ── Threshold ── */

export interface ThresholdDraft {
  op: ThresholdOp;
  value: number;
  upper: number;
  preset: string;
}

export interface ThresholdPreset {
  value: string;
  label: string;
  /** The level in µT; converted to the plot's own unit when it differs. */
  uT: number;
  citation: string;
}

export const CUSTOM_PRESET = "custom";

/*
 * Published reference levels for magnetic flux density, each with its
 * citation (shown under the field and never abbreviated). These are limits
 * for people, not species-sensitivity thresholds, which is why a custom value
 * stays first-class.
 */
export const ICNIRP_PRESETS: ThresholdPreset[] = [
  {
    value: "icnirp-2010-occ",
    label: "ICNIRP 2010, occupational, 1000 µT",
    uT: 1000,
    citation:
      "ICNIRP (2010) Guidelines for limiting exposure to time-varying electric and magnetic fields (1 Hz – 100 kHz), Health Physics 99(6):818–836. Occupational reference level for magnetic flux density at 50 Hz.",
  },
  {
    value: "icnirp-2010-pub",
    label: "ICNIRP 2010, general public, 200 µT",
    uT: 200,
    citation:
      "ICNIRP (2010) Guidelines for limiting exposure to time-varying electric and magnetic fields (1 Hz – 100 kHz), Health Physics 99(6):818–836. General-public reference level for magnetic flux density at 50 Hz.",
  },
  {
    value: "icnirp-1998-pub",
    label: "ICNIRP 1998, general public, 100 µT",
    uT: 100,
    citation:
      "ICNIRP (1998) Guidelines for limiting exposure to time-varying electric, magnetic and electromagnetic fields (up to 300 GHz), Health Physics 74(4):494–522. General-public reference level at 50 Hz. Superseded by the 2010 guidelines but still cited in older consent conditions.",
  },
  {
    value: "icnirp-2009-static",
    label: "ICNIRP 2009, static field, 400 mT",
    uT: 400_000,
    citation:
      "ICNIRP (2009) Guidelines on limits of exposure to static magnetic fields, Health Physics 96(4):504–514. General-public limit for continuous exposure, the one to use for a DC cable.",
  },
];

/** Multiplier from µT to `unit`, or null when `unit` is not a flux density. */
export function fromMicrotesla(unit: string): number | null {
  switch (unit.trim().replace("μ", "µ")) {
    case "µT":
    case "uT":
      return 1;
    case "mT":
      return 1e-3;
    case "T":
      return 1e-6;
    case "nT":
      return 1e3;
    default:
      return null;
  }
}

const OPS: { value: ThresholdOp; label: string; detail: string }[] = [
  { value: ">", label: "Above", detail: "Keep the area above the level" },
  { value: ">=", label: "At or above", detail: "Keep the area at or above the level" },
  { value: "<", label: "Below", detail: "Keep the area below the level" },
  { value: "<=", label: "At or below", detail: "Keep the area at or below the level" },
  { value: "between", label: "Between", detail: "Keep the area between two levels" },
];

export function ThresholdSettings({
  draft,
  onChange,
  unit,
  stats,
}: {
  draft: ThresholdDraft;
  onChange: (patch: Partial<ThresholdDraft>) => void;
  unit: string;
  stats: ThresholdStats | null;
}) {
  const scale = fromMicrotesla(unit);
  /* The draft keeps the plot's stored unit (what a recipe saves); the boxes
   * and labels use the viewer's. */
  const units = useUnitPrefs();
  const shown = unitConversion(unit, units);
  const k = shown?.factor ?? 1;
  const shownUnit = shown?.unit ?? unit;
  const presetItems: SelectItemDef[] = [
    { value: CUSTOM_PRESET, label: "My own level" },
    ...(scale === null
      ? []
      : ICNIRP_PRESETS.map((p) => ({
          value: p.value,
          label: scale * k === 1 && shownUnit === "µT" ? p.label : `${p.label} (${fmtNum(p.uT * scale * k)} ${shownUnit})`,
          description: "ICNIRP reference level",
        }))),
  ];
  const citation = ICNIRP_PRESETS.find((p) => p.value === draft.preset)?.citation ?? null;
  return (
    <>
      <SettingsGroup title="Keep the area where the value is">
        <div role="radiogroup" aria-label="Test" className="flex flex-wrap gap-1.5">
          {OPS.map((o) => (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={draft.op === o.value}
              data-tip={o.detail}
              onClick={() => onChange({ op: o.value })}
              className={cn(
                "h-8 rounded-md border px-3 text-body transition-colors duration-[120ms]",
                draft.op === o.value ? "border-signal/60 bg-signal/10 text-ink" : "border-rule text-ink-2 hover:bg-raised",
              )}
            >
              {o.label}
            </button>
          ))}
        </div>
      </SettingsGroup>
      <SettingsGroup title="Level" help={citation ?? "The edge of the area is drawn on the source plot."}>
        {scale !== null && (
          <Select
            label="Reference level"
            tip="Start from an ICNIRP public exposure reference level, or choose My own level and type one."
            value={draft.preset}
            onValueChange={(preset) => {
              const found = ICNIRP_PRESETS.find((p) => p.value === preset);
              onChange(found && scale !== null ? { preset, value: Number((found.uT * scale).toPrecision(12)) } : { preset });
            }}
            groups={toGroup(presetItems)}
          />
        )}
        <div className={cn("grid gap-3", draft.op === "between" && "grid-cols-2")}>
          <NumberBox
            id="threshold-value"
            label={draft.op === "between" ? "From" : "Level"}
            unit={shownUnit}
            value={draft.value * k}
            onChange={(v) => v !== null && onChange({ value: v / k, preset: CUSTOM_PRESET })}
          />
          {draft.op === "between" && (
            <NumberBox
              id="threshold-upper"
              label="To"
              unit={shownUnit}
              value={draft.upper * k}
              onChange={(v) => v !== null && onChange({ upper: v / k })}
            />
          )}
        </div>
      </SettingsGroup>
      {stats && (
        <SettingsGroup title="What passes">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
            {thresholdFacts(stats, unit).map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-meta text-ink-3" data-tip={FACT_TIPS[label]}>
                  {label}
                </dt>
                <dd className="ui-num truncate text-body text-ink" title={value}>
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        </SettingsGroup>
      )}
    </>
  );
}

/** What each "What passes" figure means. */
export const FACT_TIPS: Record<string, string> = {
  "Share of the map": "The fraction of the map's area that passes the test, with each point weighted by the area it covers.",
  Area: "The area that passes the test, or the number of grid points when the map has no lengths in metres.",
  Highest: "The highest value inside the area that passes.",
  Lowest: "The lowest value inside the area that passes.",
};

/* ── Compare ── */

export type CompareMode = "overlay" | "diff" | "side";

export interface CompareDraft {
  otherId: string;
  /** More runs on an overlay. */
  extra: string[];
  plotKey: string;
  mode: CompareMode;
}

export function CompareSettings({
  draft,
  onChange,
  runGroups,
  keyItems,
  isHeatmap,
  gridsMatch,
  runName,
  nameOf,
  loadingRuns,
  maxOthers,
}: {
  draft: CompareDraft;
  onChange: (patch: Partial<CompareDraft>) => void;
  /** The other runs, grouped; null while they load. */
  runGroups: SelectGroupDef[] | null;
  keyItems: SelectItemDef[];
  isHeatmap: boolean;
  gridsMatch: boolean;
  runName: string;
  nameOf: (id: string) => string;
  loadingRuns: boolean;
  maxOthers: number;
}) {
  const picked = draft.otherId ? [draft.otherId, ...draft.extra] : [];
  const runCount = runGroups?.reduce((n, g) => n + g.items.length, 0) ?? null;
  const modes = isHeatmap
    ? [
        {
          value: "diff" as const,
          label: "Difference",
          detail: gridsMatch ? "This run minus the other, point by point" : "Needs the same map window and mesh in both runs",
          icon: Spline,
          disabled: !gridsMatch,
        },
        { value: "side" as const, label: "Side by side", detail: "Both maps on one colour range", icon: MoveHorizontal },
      ]
    : [{ value: "overlay" as const, label: "Overlay", detail: "The curves of several runs on one plot", icon: Spline }];
  return (
    <>
      <SettingsGroup title="Compare with">
        <Select
          label="Run"
          tip="Choose the finished run to compare with. Runs of the same analysis are listed first."
          placeholder={runCount === null ? "Loading the runs…" : "Choose a run"}
          value={draft.otherId}
          onValueChange={(otherId) => onChange({ otherId, extra: [] })}
          groups={runGroups ?? []}
          disabled={!runCount}
          hint={runCount === 0 ? "There is no other finished run in this project" : undefined}
        />
        <Select
          label="Plot"
          tip="Choose which of the other run's plots to compare with this one."
          value={draft.plotKey}
          onValueChange={(plotKey) => onChange({ plotKey })}
          groups={toGroup(keyItems)}
          disabled={keyItems.length === 0}
        />
        {loadingRuns && <p className="ui-help">Loading the other run's plots…</p>}
      </SettingsGroup>
      <SettingsGroup title="Show">
        <ChoiceList label="Show" value={draft.mode} choices={modes} onChange={(mode) => onChange({ mode })} />
      </SettingsGroup>
      {draft.mode === "overlay" && draft.otherId && (
        <SettingsGroup title="Runs on the plot">
          <ul className="space-y-1.5">
            {[runName, ...picked.map(nameOf)].map((name, i) => (
              <li key={`${name}-${i}`} className="flex min-w-0 items-center gap-2">
                <span aria-hidden className="ui-dot" style={{ background: SERIES_COLORS[i % SERIES_COLORS.length] }} />
                <span className="min-w-0 flex-1 truncate text-body text-ink-2" title={name}>
                  {name}
                  {i === 0 ? " (this run)" : ""}
                </span>
                {i > 0 && (
                  <button
                    type="button"
                    className="ui-icon-btn h-6 w-6"
                    aria-label={`Take ${name} off the plot`}
                    title="Remove"
                    data-tip="Take this run off the overlay plot."
                    onClick={() =>
                      i === 1
                        ? onChange({ otherId: draft.extra[0] ?? "", extra: draft.extra.slice(1) })
                        : onChange({ extra: draft.extra.filter((_, j) => j !== i - 2) })
                    }
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {picked.length < maxOthers && (
            <Select
              label="Add another run"
              tip="Add one more run's curve to the overlay, to compare several runs at once."
              placeholder="Choose a run"
              value=""
              onValueChange={(v) => onChange({ extra: draft.extra.includes(v) ? draft.extra : [...draft.extra, v] })}
              groups={(runGroups ?? []).map((g) => ({
                ...g,
                items: g.items.map((item) => ({ ...item, disabled: item.disabled || picked.includes(item.value) })),
              }))}
            />
          )}
        </SettingsGroup>
      )}
    </>
  );
}
