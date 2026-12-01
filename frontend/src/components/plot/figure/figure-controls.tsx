/**
 * The figure editor's controls, one section per concern: size, look, text,
 * axes, colour (maps), lines (line and polar plots) and the model the plot
 * was computed from.
 *
 * Every control edits the `FigureSpec` (or, in Model, the changes sent with
 * a recompute) — nothing here reaches the file or the run.
 */

import { useState, type ReactNode } from "react";
import { Loader2, RefreshCw, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import { Select, toGroup } from "@/components/ui/select";
import { FormField, ParamField, Switch, displayLabel } from "@/components/ui/form-shell";
import { NumberBox } from "@/components/ui/number-box";
import { formatContourLevels, parseContourLevels } from "@/components/plot/contour-levels";
import { COLORSCALES, getAnalysis, type OptionField } from "@/lib/analyses";
import { DC_CONFIG_ONLY } from "@/lib/shared-param-defs";
import { HIDDEN_PARAM_KEYS, isFileSnapshot, paramDefsFor } from "@/lib/run-snapshot";
import {
  ASPECT_RATIOS,
  DPI_CHOICES,
  SIZE_PRESETS,
  convertLength,
  presetFor,
  seriesFor,
  type AspectChoice,
  type FigureFont,
  type FigureSpec,
  type FigureTheme,
  type LegendPlace,
  type LineDash,
} from "@/lib/figure/spec";
import { printNumber } from "@/lib/figure/ticks";
import { figureView } from "@/lib/figure/layout";
import { autoRangeData, colorSettings } from "@/components/plot/color";
import { ContourLevelsField } from "@/components/plot/contour-levels-field";
import { contourLevelsFor } from "@/components/plot/render-heatmap";
import { isMapShape, type PlotData } from "@/components/plot/types";
import { isGeographicHeatmap } from "@/components/plot/layout";
import { PLAIN_PALETTE } from "@/components/plot/theme";
import type { Run, RunOptions } from "@/types/runs";

/* ── Small controls ── */

function Section({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="space-y-3 border-b border-rule py-4 first:pt-0 last:border-0">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h3 className="ui-heading" title={title}>
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Segmented<T extends string | number>({
  label,
  value,
  choices,
  onChange,
}: {
  label: string;
  value: T;
  choices: { value: T; label: string; title?: string; tip?: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="ui-field">
      <span className="ui-label" title={label}>
        {label}
      </span>
      <div role="group" aria-label={label} className="ui-segmented h-8 self-start">
        {choices.map((c) => (
          <button
            key={String(c.value)}
            type="button"
            aria-pressed={value === c.value}
            title={c.title ?? c.label}
            data-tip={c.tip}
            className="ui-segment h-7"
            onClick={() => onChange(c.value)}
          >
            {c.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function TextBox({ id, label, value, onChange }: { id: string; label: string; value: string; onChange: (v: string) => void }) {
  return <FormField id={id} label={label} value={value} onChange={onChange} mono={false} inputMode="text" />;
}

/* ── Size ── */

const ASPECTS: { value: AspectChoice; label: string }[] = [
  { value: "auto", label: "Automatic" },
  { value: "4:3", label: "4:3" },
  { value: "3:2", label: "3:2" },
  { value: "16:9", label: "16:9" },
  { value: "1:1", label: "Square" },
  { value: "golden", label: "Golden ratio" },
  { value: "custom", label: "Set the height" },
];

export function SizeControls({ spec, set, drawnToScale }: { spec: FigureSpec; set: (p: Partial<FigureSpec>) => void; drawnToScale: boolean }) {
  const preset = presetFor(spec);
  return (
    <Section title="Size">
      <Select
        label="Width"
        tip="Pick a standard width: a single or double journal column, or a slide. Choose Custom to type your own below."
        value={preset?.id ?? "custom"}
        onValueChange={(id) => {
          const p = SIZE_PRESETS.find((s) => s.id === id);
          if (!p) return;
          set({ width: convertLength(p.widthMm, "mm", spec.unit), ...(p.aspect ? { aspect: p.aspect } : {}) });
        }}
        groups={toGroup([...SIZE_PRESETS.map((p) => ({ value: p.id, label: p.label })), { value: "custom", label: "Custom" }])}
      />
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
        <NumberBox id="fig-width" label="Width" unit={spec.unit} value={spec.width} min={1} onChange={(v) => v !== null && set({ width: v })} />
        <Segmented
          label="Units"
          value={spec.unit}
          choices={[
            { value: "mm", label: "mm", tip: "Give the figure's size in millimetres." },
            { value: "in", label: "in", tip: "Give the figure's size in inches." },
          ]}
          onChange={(unit) =>
            set({ unit, width: convertLength(spec.width, spec.unit, unit), height: convertLength(spec.height, spec.unit, unit) })
          }
        />
      </div>
      <Select
        label="Height"
        tip="Set the height as a shape relative to the width, or choose Set the height to type it."
        value={spec.aspect}
        onValueChange={(v) => set({ aspect: v as AspectChoice })}
        hint={spec.aspect === "auto" ? (drawnToScale ? "As tall as the map needs, drawn to scale" : "4:3") : undefined}
        groups={toGroup(ASPECTS.map((a) => ({ value: a.value, label: a.value in ASPECT_RATIOS ? `${a.label} (width:height)` : a.label })))}
      />
      {spec.aspect === "custom" && (
        <NumberBox id="fig-height" label="Height" unit={spec.unit} value={spec.height} min={1} onChange={(v) => v !== null && set({ height: v })} />
      )}
      <Segmented
        label="Resolution"
        value={spec.dpi}
        choices={DPI_CHOICES.map((d) => ({
          value: d,
          label: `${d} dpi`,
          tip:
            d === 150
              ? "Pixels per inch for drafts and screens. Smallest file."
              : d === 300
                ? "Pixels per inch for print. Most journals ask for at least this."
                : "Pixels per inch for line art, the most journals accept. Largest file.",
        }))}
        onChange={(dpi) => set({ dpi })}
      />
    </Section>
  );
}

/* ── Look ── */

const FONTS: { value: FigureFont; label: string }[] = [
  { value: "arial", label: "Arial / Helvetica" },
  { value: "times", label: "Times New Roman" },
  { value: "plex", label: "IBM Plex Sans (the app's)" },
];

export function LookControls({ spec, set, plot }: { spec: FigureSpec; set: (p: Partial<FigureSpec>) => void; plot: PlotData }) {
  return (
    <Section title="Look">
      <Segmented
        label="Page"
        value={spec.theme}
        choices={[
          { value: "paper" as FigureTheme, label: "White", tip: "A white page with black text, for print and papers." },
          { value: "dark" as FigureTheme, label: "Dark", tip: "The app's own dark colours, for slides and screens." },
        ]}
        onChange={(theme) => set({ theme, series: seriesFor(plot, theme, spec.series) })}
      />
      <Select
        label="Font"
        tip="The typeface for every label. Match the one your report or journal uses."
        value={spec.font}
        onValueChange={(v) => set({ font: v as FigureFont })}
        groups={toGroup(FONTS)}
      />
      <div className="grid grid-cols-2 gap-3">
        <div data-tip="The size of the figure's text, in points at the printed size.">
          <NumberBox id="fig-font" label="Text size" unit="pt" value={spec.fontSize} min={4} onChange={(v) => v !== null && set({ fontSize: v })} />
        </div>
        <div data-tip="The thickness of the curves and axes, in points at the printed size.">
          <NumberBox id="fig-line" label="Line width" unit="pt" value={spec.lineWidth} min={0.1} onChange={(v) => v !== null && set({ lineWidth: v })} />
        </div>
      </div>
    </Section>
  );
}

/* ── Text ── */

export function TextControls({ spec, set, plot }: { spec: FigureSpec; set: (p: Partial<FigureSpec>) => void; plot: PlotData }) {
  const heat = plot.type === "heatmap";
  const polar = plot.type === "polar";
  return (
    <Section title="Text">
      <div className="flex items-center justify-between gap-3">
        <span className="ui-label">Title</span>
        <Switch
          label="Show"
          tip="Draw a title above the plot. Journals usually want it off, with the caption in the text instead."
          checked={spec.showTitle}
          onChange={(showTitle) => set({ showTitle })}
        />
      </div>
      {spec.showTitle && <TextBox id="fig-title" label="Title text" value={spec.title} onChange={(title) => set({ title })} />}
      <div className="flex items-center justify-between gap-3">
        <span className="ui-label">Subtitle</span>
        <Switch
          label="Show"
          tip="Draw the line of context under the title, such as the plane the map was computed at."
          checked={spec.showSubtitle}
          onChange={(showSubtitle) => set({ showSubtitle })}
        />
      </div>
      {spec.showSubtitle && <TextBox id="fig-subtitle" label="Subtitle text" value={spec.subtitle} onChange={(subtitle) => set({ subtitle })} />}
      {!polar && <TextBox id="fig-xlabel" label="x axis" value={spec.xLabel} onChange={(xLabel) => set({ xLabel })} />}
      <TextBox id="fig-ylabel" label={polar ? "Value axis" : "y axis"} value={spec.yLabel} onChange={(yLabel) => set({ yLabel })} />
      {heat && <TextBox id="fig-zlabel" label="Colour bar" value={spec.zLabel} onChange={(zLabel) => set({ zLabel })} />}
    </Section>
  );
}

/* ── Axes ── */

export function AxesControls({
  spec,
  set,
  plot,
  drawnToScale,
  windowNote,
}: {
  spec: FigureSpec;
  set: (p: Partial<FigureSpec>) => void;
  plot: PlotData;
  drawnToScale: boolean;
  /** Shown when the limits reach past what was computed. */
  windowNote?: ReactNode;
}) {
  const polar = plot.type === "polar";
  const line = plot.type === "line" || plot.type === "multi_line";
  const xUnit = unitOf(plot.xlabel);
  const yUnit = unitOf(polar ? (plot.rlabel ?? plot.ylabel) : plot.ylabel);
  const anyLimit = [spec.xMin, spec.xMax, spec.yMin, spec.yMax].some((v) => v !== null);
  return (
    <Section
      title="Axes"
      aside={
        anyLimit ? (
          <button
            type="button"
            className="ui-btn ui-btn-ghost ui-btn-sm"
            data-tip="Clear every axis limit so the axes span the data again."
            onClick={() => set({ xMin: null, xMax: null, yMin: null, yMax: null })}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden />
            Fit to the data
          </button>
        ) : undefined
      }
    >
      {!polar && (
        <div className="grid grid-cols-2 gap-3" data-tip="The range the x axis shows. Leave blank to fit the data.">
          <NumberBox id="fig-xmin" label="x min" unit={xUnit} value={spec.xMin} nullable onChange={(xMin) => set({ xMin })} />
          <NumberBox id="fig-xmax" label="x max" unit={xUnit} value={spec.xMax} nullable onChange={(xMax) => set({ xMax })} />
        </div>
      )}
      <div
        className="grid grid-cols-2 gap-3"
        data-tip={
          polar
            ? "The values at the centre and at the outer ring of the polar plot. Leave blank to fit the data."
            : "The range the y axis shows. Leave blank to fit the data."
        }
      >
        <NumberBox id="fig-ymin" label={polar ? "Centre value" : "y min"} unit={yUnit} value={spec.yMin} nullable onChange={(yMin) => set({ yMin })} />
        <NumberBox id="fig-ymax" label={polar ? "Outer ring" : "y max"} unit={yUnit} value={spec.yMax} nullable onChange={(yMax) => set({ yMax })} />
      </div>
      {windowNote}
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {line && (
          <Switch
            label="Log x"
            tip="Draw the x axis on a log scale, for distances spanning several orders of magnitude."
            checked={spec.logX}
            onChange={(logX) => set({ logX })}
          />
        )}
        {line && (
          <Switch
            label="Log y"
            tip="Draw the y axis on a log scale, for values spanning several orders of magnitude."
            checked={spec.logY}
            onChange={(logY) => set({ logY })}
          />
        )}
        {drawnToScale && (
          <Switch
            label="Drawn to scale"
            tip="Make one metre (or the ground's own distance) the same length on both axes, so a circle stays a circle."
            checked={spec.equalAxes}
            onChange={(equalAxes) => set({ equalAxes })}
          />
        )}
        {!isGeographicHeatmap(plot) && (
          <Switch label="Grid" tip="Draw faint lines across the plot at each tick." checked={spec.grid} onChange={(grid) => set({ grid })} />
        )}
        {!polar && (
          <Switch
            label="Frame all round"
            tip="Close the plot with a line on all four sides, not just the two axes."
            checked={spec.box}
            onChange={(box) => set({ box })}
          />
        )}
        {!polar && (
          <Switch
            label="Ticks inside"
            tip="Point the tick marks into the plot instead of out from the axes, as some journals prefer."
            checked={spec.ticksInside}
            onChange={(ticksInside) => set({ ticksInside })}
          />
        )}
      </div>
    </Section>
  );
}

function unitOf(label: string | undefined): string | undefined {
  const m = /\(([^()]*)\)\s*$/.exec(label ?? "");
  return m ? m[1] : undefined;
}

/* ── Colour (maps) ── */

const PALETTES = [
  ...COLORSCALES,
  { value: "RdBu_r", label: "Red–blue (two-sided)" },
  { value: "RdYlBu_r", label: "Red–yellow–blue (two-sided)" },
  { value: "turbo", label: "Rainbow (Turbo)" },
  { value: "relief", label: "Relief" },
  { value: PLAIN_PALETTE, label: "Plain sea and land" },
];

export function ColourControls({ spec, set, plot }: { spec: FigureSpec; set: (p: Partial<FigureSpec>) => void; plot: PlotData }) {
  const unit = unitOf(plot.zlabel);
  const hasShapes = (plot.shapes ?? []).some((s) => s.type === "circle" || s.type === "core");
  const hasLines = (plot.shapes ?? []).some((s) => s.type === "hline");
  const hasMapShapes = (plot.shapes ?? []).some(isMapShape);
  return (
    <Section title="Colour">
      <Select
        label="Palette"
        tip="The colour palette for the map. Two-sided palettes suit values that run from negative to positive."
        value={spec.colorscale}
        onValueChange={(colorscale) => set({ colorscale })}
        groups={toGroup(PALETTES.some((p) => p.value === spec.colorscale) ? PALETTES : [...PALETTES, { value: spec.colorscale, label: spec.colorscale }])}
      />
      <div className="grid grid-cols-2 gap-3" data-tip="The values the palette starts and ends at. Values beyond take the end colours. Leave blank for the plot's own range.">
        <NumberBox
          id="fig-zmin"
          label="Lowest colour"
          unit={unit}
          value={spec.zMin}
          nullable
          placeholder={plot.zmin !== undefined ? printNumber(plot.zmin) : "Auto"}
          onChange={(zMin) => set({ zMin })}
        />
        <NumberBox
          id="fig-zmax"
          label="Highest colour"
          unit={unit}
          value={spec.zMax}
          nullable
          placeholder={plot.zmax !== undefined ? printNumber(plot.zmax) : "Auto"}
          onChange={(zMax) => set({ zMax })}
        />
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <Switch
          label="Log colour"
          tip="Spread the colours over orders of magnitude so weak far-field values stay visible."
          checked={spec.logColor}
          onChange={(logColor) => set({ logColor })}
        />
        <Switch
          label="Contours"
          tip="Draw lines of equal value over the map."
          checked={spec.contours}
          onChange={(contours) => set({ contours })}
        />
        <Switch
          label="Colour bar"
          tip="Draw the scale that says which value each colour stands for."
          checked={spec.colorbar}
          onChange={(colorbar) => set({ colorbar })}
        />
        {hasShapes && (
          <Switch
            label="Conductors"
            tip="Draw the cable and conductor outlines on the map."
            checked={spec.shapes}
            onChange={(shapes) => set({ shapes })}
          />
        )}
        {hasLines && (
          <Switch
            label="Seabed and surface"
            tip="Draw the seabed and sea-surface lines across the map, with their labels."
            checked={spec.hlines}
            onChange={(hlines) => set({ hlines })}
          />
        )}
        {hasMapShapes && (
          <Switch
            label="Route, area and markers"
            tip="Draw the route, the area outline and the markers with their labels over the map."
            checked={spec.mapShapes}
            onChange={(mapShapes) => set({ mapShapes })}
          />
        )}
        {!!plot.isolines?.length && (
          <Switch
            label="Threshold line"
            tip="Draw the line where the value crosses the plot's threshold, such as where the cable's field equals the Earth's."
            checked={spec.isolines}
            onChange={(isolines) => set({ isolines })}
          />
        )}
      </div>
      {spec.contours && (
        <ContourLevelsField
          title="Contour levels"
          levels={spec.contourLevels}
          labels={spec.contourLabels}
          unit={unit}
          automatic={contourLevelsFor(plot, colorSettings(plot, figureView(plot, spec)))}
          range={autoRangeData(plot)}
          onLevels={(contourLevels) => set(contourLevels ? { contourLevels, contours: true } : { contourLevels })}
          onLabels={(contourLabels) => set(contourLabels ? { contourLabels, contours: true } : { contourLabels })}
          onEnable={() => set({ contours: true })}
        />
      )}
    </Section>
  );
}

/* ── Geographic maps ── */

export function MapControls({ spec, set }: { spec: FigureSpec; set: (p: Partial<FigureSpec>) => void }) {
  return (
    <Section title="Map">
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <Switch
          label="Scale bar"
          tip="Draw a bar of a round length in kilometres in the lower left corner, measured at the map's middle latitude."
          checked={spec.scaleBar}
          onChange={(scaleBar) => set({ scaleBar })}
        />
        <Switch
          label="North arrow"
          tip="Draw a small arrow marked N in the upper right corner. North is always up on these maps."
          checked={spec.northArrow}
          onChange={(northArrow) => set({ northArrow })}
        />
        <Switch
          label="Graticule"
          tip="Draw faint lines of longitude and latitude across the map at the ticks."
          checked={spec.gridLines}
          onChange={(gridLines) => set({ gridLines })}
        />
        <Switch
          label="Degree labels"
          tip="Label the ticks as 54°N and 4°E instead of bare numbers. The axis titles are then left out, as the labels say which is which."
          checked={spec.degreeLabels}
          onChange={(degreeLabels) => set({ degreeLabels })}
        />
      </div>
    </Section>
  );
}

/* ── Lines ── */

const DASHES: { value: LineDash; label: string }[] = [
  { value: "solid", label: "Solid" },
  { value: "dash", label: "Dashed" },
  { value: "dot", label: "Dotted" },
];

const LEGENDS: { value: LegendPlace; label: string }[] = [
  { value: "top-right", label: "Inside, top right" },
  { value: "top-left", label: "Inside, top left" },
  { value: "bottom-right", label: "Inside, bottom right" },
  { value: "bottom-left", label: "Inside, bottom left" },
  { value: "right", label: "Right of the plot" },
  { value: "below", label: "Below the plot" },
  { value: "none", label: "None" },
];

export function LineControls({ spec, set, plot }: { spec: FigureSpec; set: (p: Partial<FigureSpec>) => void; plot: PlotData }) {
  const update = (i: number, patch: Partial<FigureSpec["series"][number]>) =>
    set({ series: spec.series.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  return (
    <Section title={spec.series.length > 1 ? "Lines" : "Line"}>
      <ul className="space-y-3">
        {spec.series.map((s, i) => (
          <li key={i} className="space-y-2">
            <div className="flex min-w-0 items-center gap-2">
              <input
                type="color"
                value={toHex(s.color)}
                onChange={(e) => update(i, { color: e.target.value })}
                aria-label={`Colour of ${s.label}`}
                title="Line colour"
                data-tip="Pick the colour this curve is drawn in."
                className="h-7 w-9 shrink-0 cursor-pointer rounded border border-rule bg-sunken p-0.5"
              />
              <div className="min-w-0 flex-1">
                <FormField
                  id={`fig-series-${i}`}
                  label={`Line ${i + 1}`}
                  value={s.label}
                  mono={false}
                  inputMode="text"
                  tip="The name this curve has in the legend."
                  onChange={(label) => update(i, { label })}
                />
              </div>
            </div>
            <div className="flex items-center justify-between gap-3">
              <Select
                size="sm"
                aria-label={`Style of ${s.label}`}
                tip="Draw this curve solid, dashed or dotted, so it still reads in black and white."
                value={s.dash}
                onValueChange={(v) => update(i, { dash: v as LineDash })}
                groups={toGroup(DASHES)}
                className="w-32"
              />
              {spec.series.length > 1 && (
                <Switch
                  label="Shown"
                  tip="Include this curve in the figure. Turn it off to leave it out."
                  checked={s.visible}
                  onChange={(visible) => update(i, { visible })}
                />
              )}
            </div>
          </li>
        ))}
      </ul>
      {plot.type !== "polar" && <LevelLinesField spec={spec} set={set} plot={plot} />}
      {plot.type !== "polar" && (
        <Switch
          label="Markers"
          tip="Draw a dot at each computed point along the curves."
          checked={spec.markers}
          onChange={(markers) => set({ markers })}
        />
      )}
      <Select
        label="Legend"
        tip="Where the key naming each curve goes, or None to leave it out."
        value={spec.legend}
        onValueChange={(v) => set({ legend: v as LegendPlace })}
        groups={toGroup(LEGENDS)}
      />
    </Section>
  );
}

/** Dashed lines across a line plot at chosen values, each labelled with its value. */
function LevelLinesField({ spec, set, plot }: { spec: FigureSpec; set: (p: Partial<FigureSpec>) => void; plot: PlotData }) {
  const own = (plot.shapes ?? []).flatMap((s) => (s.type === "hline" && Number.isFinite(s.y) ? [s.y] : []));
  const unit = unitOf(spec.yLabel);
  const [text, setText] = useState(() => (spec.levelValues ? formatContourLevels(spec.levelValues) : ""));
  const parsed = text.trim() === "" ? null : parseContourLevels(text);
  const problem = parsed?.problem ?? null;
  return (
    <div className="space-y-2">
      <Switch
        label="Level lines"
        tip="Draw a dashed line across the plot at each level, labelled with its value."
        checked={spec.hlines}
        onChange={(hlines) => set({ hlines })}
      />
      {spec.hlines && (
        <FormField
          id="fig-level-lines"
          label="Levels"
          unit={unit || undefined}
          value={text}
          mono
          inputMode="text"
          placeholder={own.length ? formatContourLevels(own) : "None"}
          error={problem}
          hint={own.length ? "Leave it blank for the plot's own levels." : "Type values separated by commas, such as 1, 10."}
          tip="The values to draw level lines at, separated by commas, in the units of the vertical axis. A range can be typed as start:step:stop."
          onChange={(next) => {
            setText(next);
            if (next.trim() === "") return set({ levelValues: null });
            const result = parseContourLevels(next);
            if (!result.problem) set({ levelValues: result.levels });
          }}
        />
      )}
    </div>
  );
}

/** `#rgb`, `rgb(…)` or a named colour as `#rrggbb` for the colour input. */
function toHex(color: string): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color;
  const ctx = document.createElement("canvas").getContext("2d");
  if (!ctx) return "#000000";
  ctx.fillStyle = "#000000";
  ctx.fillStyle = color;
  const out = ctx.fillStyle;
  return /^#[0-9a-f]{6}$/i.test(out) ? out : "#000000";
}

/* ── Model ── */

export interface ModelChanges {
  params: Record<string, string>;
  options: RunOptions;
}

export const NO_CHANGES: ModelChanges = { params: {}, options: {} };

export function changeCount(c: ModelChanges): number {
  return Object.keys(c.params).length + Object.keys(c.options).length;
}

/** Run options a figure can change: everything but the palette, which the figure sets itself. */
export function modelOptionFields(run: Run): OptionField[] {
  return (getAnalysis(run.analysis)?.options ?? []).filter((f) => f.key !== "colorscale");
}

export function ModelControls({
  run,
  changes,
  onChange,
  onRecompute,
  onReset,
  computing,
  error,
  recomputed,
}: {
  run: Run;
  changes: ModelChanges;
  onChange: (next: ModelChanges) => void;
  onRecompute: () => void;
  onReset: () => void;
  computing: boolean;
  error: string | null;
  /** The figure shows a recomputed plot (so "Use the run's values" has something to undo). */
  recomputed: boolean;
}) {
  const snapshot = isFileSnapshot(run.input_snapshot) ? run.input_snapshot : null;
  if (!snapshot) return null;
  const stored = snapshot.params ?? {};
  const params = { ...stored, ...changes.params };
  const buried = params.buried === "true";
  const config = params.cable_config || "bipole";
  const defs = paramDefsFor(snapshot).filter(
    (d) =>
      !HIDDEN_PARAM_KEYS.has(d.key) &&
      d.key !== "dpi" &&
      // The file's water depth only seeds a run's own option, listed below.
      d.key !== "water_depth" &&
      (d.key !== "burial_depth" || buried) &&
      (!DC_CONFIG_ONLY[d.key] || DC_CONFIG_ONLY[d.key].includes(config)),
  );
  const options = { ...(run.options ?? {}), ...changes.options };
  const setParam = (key: string, value: string) => {
    const next = { ...changes.params };
    if (value === (stored[key] ?? "")) delete next[key];
    else next[key] = value;
    onChange({ ...changes, params: next });
  };
  const setOption = (field: OptionField, raw: string) => {
    const next = { ...changes.options };
    const storedValue = run.options?.[field.key];
    const value = field.type === "number" && raw.trim() !== "" && Number.isFinite(Number(raw)) ? Number(raw) : raw;
    if (String(value) === String(storedValue ?? "")) delete next[field.key];
    else next[field.key] = value;
    onChange({ ...changes, options: next });
  };
  const count = changeCount(changes);

  return (
    <Section
      title="Model"
      aside={
        count > 0 ? (
          <span className="ui-chip" data-tip="Values changed here from the run's own. They apply to this figure only.">
            {count === 1 ? "1 change" : `${count} changes`}
          </span>
        ) : undefined
      }
    >
      <p className="ui-help">
        Change the cable or the run for this figure only, then recompute the plot. The file and the run stay as they are.
      </p>
      <div className="space-y-3">
        <h4 className="ui-label text-ink-3">File: {snapshot.name}</h4>
        {defs.map((def) =>
          def.kind === "toggle" ? (
            <Switch
              key={def.key}
              label={displayLabel(def.label, def.key)}
              checked={params[def.key] === "true"}
              onChange={(on) => setParam(def.key, on ? "true" : "false")}
            />
          ) : (
            <ParamField
              key={def.key}
              idPrefix="fig-param"
              param={def}
              value={params[def.key]}
              onChange={(v) => setParam(def.key, v)}
            />
          ),
        )}
      </div>
      <div className="space-y-3">
        <h4 className="ui-label text-ink-3">Run options</h4>
        {modelOptionFields(run).map((field) =>
          field.type === "select" ? (
            <Select
              key={field.key}
              label={field.label}
              value={String(options[field.key] ?? field.default)}
              onValueChange={(v) => setOption(field, v)}
              groups={toGroup((field.options ?? []).map((o) => ({ value: o.value, label: o.label })))}
              hint={field.help}
            />
          ) : (
            <FormField
              key={field.key}
              id={`fig-option-${field.key}`}
              label={field.label}
              unit={field.type === "date" ? undefined : field.unit}
              value={String(options[field.key] ?? "")}
              placeholder={field.type === "date" ? "DD/MM/YYYY" : String(field.default ?? "")}
              hint={field.help}
              inputMode={field.type === "number" ? "decimal" : "text"}
              onChange={(v) => setOption(field, v)}
            />
          ),
        )}
      </div>
      {error && <p className="text-meta text-alert">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="ui-btn ui-btn-secondary ui-btn-sm"
          data-tip="Compute this plot again with the changed values. Nothing is saved to the file or the run."
          onClick={onRecompute}
          disabled={computing || count === 0}
        >
          {computing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden />}
          {computing ? "Computing…" : "Recompute the plot"}
        </button>
        <button
          type="button"
          className={cn("ui-btn ui-btn-ghost ui-btn-sm")}
          data-tip="Undo the changes here and show the plot as the run computed it."
          onClick={onReset}
          disabled={computing || (count === 0 && !recomputed)}
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden />
          Use the run's values
        </button>
      </div>
    </Section>
  );
}
