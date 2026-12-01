/**
 * The plot's view bar.
 *
 * A normal-flow row *above* the plot — never floating over the plot area,
 * where it would hide the data — on the sunken surface, with four groups
 * separated by hairlines:
 *
 *   mode (Probe · Pan · Box zoom · Measure) | Zoom out · Zoom in · Reset |
 *   type-specific                            |          Clear · Keyboard help
 *
 *   heatmap   Contours · Log colour · Colours…
 *   line      Log y · Log x (only when every x > 0) · Markers
 *   polar     Log r (only when every r > 0) · Markers
 *
 * Every control is a `ui-icon-btn` with `aria-label`, `title` and, for
 * toggles, `aria-pressed` (which the class turns signal-lime). The colour panel
 * and the shortcut help are popovers anchored under the bar, above the plot.
 *
 * The bar and its popovers carry `data-export-hide`: a PNG export keeps the
 * pins and the measurement but not the chrome.
 */

import { useEffect, useRef, useState } from "react";
import {
  BoxSelect,
  CircleDot,
  Contrast,
  Crosshair,
  Eraser,
  Hand,
  Keyboard,
  Palette,
  RotateCcw,
  Ruler,
  Waves,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { COLORSCALES } from "@/lib/analyses";
import { Select, toGroup } from "@/components/ui/select";
import { autoRangeData, autoRangeView, colorSettings } from "./color";
import { shortcutsFor, type PlotTools } from "./interaction";
import { allPositive, lineSeriesOf, nonPositiveCount, polarSeriesOf } from "./scales";
import { fmtNum, splitLabel } from "./format";
import { ContourLevelsField } from "./contour-levels-field";
import { contourLevelsFor } from "./render-heatmap";
import type { Mode, PlotAction, PlotData, ViewState } from "./types";
import { ZOOM_STEP, isDefaultView } from "./view-reducer";

/* ── Button ─────────────────────────────────────────────────────────────── */

interface BarButtonProps {
  icon?: LucideIcon;
  /** Short mono glyph instead of an icon (the log toggles: there is no
   *  lucide icon that says "log y" without a tooltip). */
  glyph?: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** Toggle state; omitted for plain actions. */
  pressed?: boolean;
  title?: string;
  /** Hover help: what the control does. */
  tip?: string;
  /** Keyboard keys for the hover help, space separated. */
  keys?: string;
  className?: string;
}

function BarButton({ icon: Icon, glyph, label, onClick, disabled, pressed, title, tip, keys, className }: BarButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={title ?? label}
      data-tip={tip}
      data-tip-keys={keys}
      {...(pressed === undefined ? {} : { "aria-pressed": pressed })}
      className={cn("ui-icon-btn", glyph && "w-auto shrink-0 whitespace-nowrap px-1.5 font-mono text-meta", className)}
    >
      {glyph ?? (Icon && <Icon className="h-4 w-4" strokeWidth={1.75} />)}
    </button>
  );
}

function Divider() {
  return <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-rule" />;
}

const MODES: { mode: Mode; icon: LucideIcon; label: string; key: string; tip: string }[] = [
  { mode: "probe", icon: Crosshair, label: "Probe", key: "P", tip: "Read values under the pointer. Click to pin a value to the plot." },
  { mode: "pan", icon: Hand, label: "Pan", key: "H", tip: "Drag to move the plot around without changing the zoom." },
  { mode: "box", icon: BoxSelect, label: "Box zoom", key: "B", tip: "Drag a rectangle to zoom in on that area." },
  { mode: "measure", icon: Ruler, label: "Measure", key: "M", tip: "Click two points to measure the distance and the change in value between them." },
];

/** Colormaps offered by the colour panel: the run options, a rainbow and the two-sided ones. */
export const COLORMAP_CHOICES = [
  ...COLORSCALES,
  { value: "turbo", label: "Rainbow (Turbo)" },
  { value: "RdBu_r", label: "Red–blue (two-sided)" },
  { value: "RdYlBu_r", label: "Red–yellow–blue (two-sided)" },
];
/** A relief map also offers its own palette back. */
const RELIEF_CHOICE = { value: "relief", label: "Relief (sea and land)" };

/* ── View bar ───────────────────────────────────────────────────────────── */

export type PlotPopover = "color" | "help" | null;

export interface PlotViewBarProps {
  data: PlotData;
  view: ViewState;
  dispatch: (action: PlotAction) => void;
  /** Polar plots have no pan or box zoom. */
  isPolar: boolean;
  popover: PlotPopover;
  setPopover: (next: PlotPopover) => void;
  /** "basic": Probe, zoom, reset, contours, log colour, log y and the shortcuts only. */
  tools?: PlotTools;
}

export function PlotViewBar({ data, view, dispatch, isPolar, popover, setPopover, tools = "full" }: PlotViewBarProps) {
  const full = tools === "full";
  const axes = isPolar ? ("r" as const) : ("xy" as const);
  const centre = {
    cx: (view.xDomain[0] + view.xDomain[1]) / 2,
    cy: (view.yDomain[0] + view.yDomain[1]) / 2,
  };

  const isHeatmap = data.type === "heatmap";
  const hasMarks = view.pins.length > 0 || view.measure !== null;

  /* Markers: auto-off above 2000 points per series. */
  const maxPoints = isPolar
    ? polarSeriesOf(data).reduce((m, s) => Math.max(m, s.theta.length), 0)
    : lineSeriesOf(data).reduce((m, s) => Math.max(m, s.x.length), 0);
  const markersBlocked = maxPoints > 2000;

  const dropY = nonPositiveCount(data, "y", view.hiddenSeries);
  const dropR = nonPositiveCount(data, "r", view.hiddenSeries);
  const logXOk = allPositive(data, "x");
  const logROk = allPositive(data, "r");

  const toggle = (which: Exclude<PlotPopover, null>) => setPopover(popover === which ? null : which);

  return (
    <div
      data-export-hide=""
      data-tour="plot-toolbar"
      role="toolbar"
      aria-label="Plot view"
      className="flex h-9 shrink-0 items-center overflow-hidden border-y border-rule bg-sunken px-2"
    >
      {/* ── Mode ── */}
      <div role="group" aria-label="Pointer mode" className="ui-segmented gap-0.5">
        {MODES.map(({ mode, icon, label, key, tip }) => {
          // Pan and box zoom are meaningless on a polar axis.
          if (isPolar && (mode === "pan" || mode === "box")) return null;
          if (!full && mode !== "probe") return null;
          return (
            <BarButton
              key={mode}
              icon={icon}
              label={label}
              title={label}
              tip={
                mode === "measure" && data.type === "heatmap"
                  ? "Click two points to draw a line, then export the values along it as CSV or add it as a profile."
                  : tip
              }
              keys={key}
              pressed={view.mode === mode}
              className="h-6 w-7"
              onClick={() => dispatch({ type: "SET_MODE", mode })}
            />
          );
        })}
      </div>

      <Divider />

      {/* ── Zoom ── */}
      <BarButton
        icon={ZoomOut}
        label="Zoom out"
        title="Zoom out"
        tip="Zoom out around the centre of the current view."
        keys="−"
        onClick={() => dispatch({ type: "ZOOM", factor: 1 / ZOOM_STEP, ...centre, axes })}
      />
      <BarButton
        icon={ZoomIn}
        label="Zoom in"
        title="Zoom in"
        tip="Zoom in around the centre of the current view. Scroll on the plot to zoom at the pointer instead."
        keys="+"
        onClick={() => dispatch({ type: "ZOOM", factor: ZOOM_STEP, ...centre, axes })}
      />
      <BarButton
        icon={RotateCcw}
        label="Reset view"
        title="Reset view"
        tip="Return to the whole plot as first drawn. Double-clicking the plot does the same."
        keys="0"
        disabled={isDefaultView(view)}
        onClick={() => dispatch({ type: "RESET" })}
      />

      <Divider />

      {/* ── Plot-type specific ── */}
      {isHeatmap && (
        <>
          <BarButton
            icon={Waves}
            label="Contours"
            title="Contour lines"
            tip="Draw lines of equal value over the map."
            keys="C"
            pressed={view.contours}
            onClick={() => dispatch({ type: "TOGGLE_CONTOURS" })}
          />
          <BarButton
            icon={Contrast}
            label="Log colour"
            title="Logarithmic colour scale"
            tip="Spread the colours over orders of magnitude so weak far-field values stay visible. Values at or below zero are not drawn."
            keys="L"
            pressed={view.logColor}
            onClick={() => dispatch({ type: "TOGGLE_LOG", axis: "color" })}
          />
          {full && (
            <BarButton
              icon={Palette}
              label="Colours"
              title="Colour scale"
              tip="Choose the colour map and set the range of values the colours span."
              pressed={popover === "color"}
              onClick={() => toggle("color")}
            />
          )}
        </>
      )}

      {!isHeatmap && !isPolar && (
        <>
          <BarButton
            glyph="Log y"
            label="Log y"
            title="Logarithmic y axis"
            tip={
              dropY > 0
                ? `Show the y axis on a log scale. ${dropY} value${dropY === 1 ? " is" : "s are"} at or below zero and hidden.`
                : "Show the y axis on a log scale, useful when values span several orders of magnitude."
            }
            keys="L"
            pressed={view.logY}
            onClick={() => dispatch({ type: "TOGGLE_LOG", axis: "y" })}
          />
          {full && (
            <BarButton
              glyph="Log x"
              label="Log x"
              title="Logarithmic x axis"
              tip={
                logXOk
                  ? "Show the x axis on a log scale, useful when distances span several orders of magnitude."
                  : "Not available here. A log x axis needs every x value above zero."
              }
              disabled={!logXOk}
              pressed={view.logX}
              onClick={() => dispatch({ type: "TOGGLE_LOG", axis: "x" })}
            />
          )}
        </>
      )}

      {full && isPolar && (
        <BarButton
          glyph="Log r"
          label="Log r"
          title="Logarithmic radial axis"
          tip={
            logROk
              ? "Show the radial axis on a log scale, useful when values span several orders of magnitude."
              : `Not available here. A log radial axis needs every value above zero, and ${dropR} ${dropR === 1 ? "is" : "are"} not.`
          }
          keys="L"
          disabled={!logROk}
          pressed={view.logR}
          onClick={() => dispatch({ type: "TOGGLE_LOG", axis: "r" })}
        />
      )}

      {full && !isHeatmap && (
        <BarButton
          icon={CircleDot}
          label="Markers"
          title="Markers"
          tip={
            markersBlocked
              ? `Not available here. Markers are hidden above 2000 points per series, and this plot has ${maxPoints}.`
              : "Draw a dot at each computed point, to see where the curve was sampled."
          }
          disabled={markersBlocked}
          pressed={view.markers && !markersBlocked}
          onClick={() => dispatch({ type: "TOGGLE_MARKERS" })}
        />
      )}

      {/* ── Right: clear + help ── */}
      <div className="ml-auto flex shrink-0 items-center gap-0.5 pl-2">
        {hasMarks && (
          <BarButton
            icon={Eraser}
            label="Clear pins and measurement"
            title="Clear pins and measurement"
            tip="Remove every pinned value and the measurement line from this plot."
            keys="Esc"
            onClick={() => dispatch({ type: "CLEAR" })}
          />
        )}
        <BarButton
          icon={Keyboard}
          label="Keyboard shortcuts"
          title="Keyboard shortcuts"
          tip="List the keys and mouse gestures this plot understands."
          keys="?"
          pressed={popover === "help"}
          onClick={() => toggle("help")}
        />
      </div>
    </div>
  );
}

/* ── Popovers ───────────────────────────────────────────────────────────── */

/** Close on Escape or a mousedown outside `ref` (Radix select menus excepted). */
export function useDismiss(ref: React.RefObject<HTMLElement | null>, onClose: () => void) {
  useEffect(() => {
    const away = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!target || !ref.current) return;
      if (ref.current.contains(target)) return;
      // The colormap dropdown renders in a portal; picking from it is not "away".
      if (target.closest("[data-radix-popper-content-wrapper]")) return;
      // This plot's own view bar toggles the popover itself.
      const root = ref.current.closest("[data-plot-root]");
      if (root && target.closest("[role=toolbar]") && root.contains(target)) return;
      onClose();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [ref, onClose]);
}

export function PopoverHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-2">
      <span className="ui-heading" title={title}>
        {title}
      </span>
      <button
        type="button"
        className="ui-icon-btn h-6 w-6"
        aria-label="Close"
        title="Close"
        data-tip="Close this panel."
        data-tip-keys="Esc"
        onClick={onClose}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

const POPOVER =
  "absolute right-2 top-10 z-20 rounded-lg border border-rule bg-panel p-3 shadow-pop";

export function ColorPanel({
  data,
  view,
  dispatch,
  onClose,
}: {
  data: PlotData;
  view: ViewState;
  dispatch: (action: PlotAction) => void;
  onClose: () => void;
}) {
  const settings = colorSettings(data, view);
  const [map, setMap] = useState(settings.name);
  const [min, setMin] = useState(() => fmtNum(settings.zmin, 6));
  const [max, setMax] = useState(() => fmtNum(settings.zmax, 6));
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);

  const fill = (range: [number, number] | null) => {
    if (!range) return;
    setMin(fmtNum(range[0], 6));
    setMax(fmtNum(range[1], 6));
    dispatch({ type: "SET_COLOR", colorRange: range });
  };

  const lo = Number(min);
  const hi = Number(max);
  const valid = min.trim() !== "" && max.trim() !== "" && Number.isFinite(lo) && Number.isFinite(hi) && hi > lo;

  const apply = () => {
    dispatch({ type: "SET_COLOR", colorscale: map, colorRange: valid ? [lo, hi] : view.colorRange });
    if (valid) onClose();
  };

  return (
    <div
      ref={ref}
      data-export-hide=""
      role="dialog"
      aria-label="Colour scale"
      className={cn(POPOVER, "w-[264px]")}
    >
      <PopoverHeader title="Colour scale" onClose={onClose} />
      <div className="space-y-3">
        <Select
          label="Colormap"
          size="sm"
          tip="The colour palette for this map. It changes straight away, on this plot only."
          value={map}
          onValueChange={(v) => {
            setMap(v);
            dispatch({ type: "SET_COLOR", colorscale: v });
          }}
          groups={toGroup(data.colorscale === "relief" ? [RELIEF_CHOICE, ...COLORMAP_CHOICES] : COLORMAP_CHOICES)}
        />
        <div className="grid grid-cols-2 gap-2">
          <label className="ui-field">
            <span className="ui-label">Min</span>
            <input
              value={min}
              onChange={(e) => setMin(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && apply()}
              inputMode="decimal"
              aria-invalid={!valid || undefined}
              data-tip="The value drawn in the lowest colour. Anything lower takes that colour too."
              data-tip-keys="Enter"
              className="ui-input h-7 font-mono text-label"
            />
          </label>
          <label className="ui-field">
            <span className="ui-label">Max</span>
            <input
              value={max}
              onChange={(e) => setMax(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && apply()}
              inputMode="decimal"
              aria-invalid={!valid || undefined}
              data-tip="The value drawn in the highest colour. Anything higher takes that colour too."
              data-tip-keys="Enter"
              className="ui-input h-7 font-mono text-label"
            />
          </label>
        </div>
        {!valid && <p className="ui-help text-alert">Max must be greater than min.</p>}
        <div className="border-t border-rule pt-3">
          <ContourLevelsField
            levels={view.contourLevels}
            labels={view.contourLabels}
            unit={splitLabel(data.zlabel).unit || undefined}
            automatic={contourLevelsFor(data, settings)}
            range={autoRangeData(data)}
            onLevels={(levels) => dispatch({ type: "SET_CONTOUR_LEVELS", levels })}
            onLabels={(on) => dispatch({ type: "SET_CONTOUR_LABELS", on })}
            onEnable={() => !view.contours && dispatch({ type: "TOGGLE_CONTOURS" })}
          />
        </div>
        <div className="flex items-center gap-1 border-t border-rule pt-3">
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-ghost px-2"
            data-tip="Set the range to span every value in the plot."
            onClick={() => fill(autoRangeData(data))}
          >
            Fit data
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-sm ui-btn-ghost px-2"
            data-tip="Set the range to span only the values in the current zoomed view."
            onClick={() => fill(autoRangeView(data, view))}
          >
            Fit view
          </button>
          <button
            type="button"
            onClick={apply}
            disabled={!valid}
            className="ui-btn ui-btn-sm ui-btn-primary ml-auto"
            data-tip="Use this colour map and range, then close the panel."
            data-tip-keys="Enter"
          >
            Apply
          </button>
        </div>
      </div>
    </div>
  );
}

/** What the mouse does, listed under the keys. */
const MOUSE: [string, string][] = [
  ["Scroll", "Zoom"],
  ["Drag", "Pan"],
  ["Double-click", "Reset view"],
  ["Right-click", "Remove a pin"],
];

export function HelpPopover({ onClose, tools = "full" }: { onClose: () => void; tools?: PlotTools }) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(ref, onClose);
  return (
    <div
      ref={ref}
      data-export-hide=""
      role="dialog"
      aria-label="Keyboard shortcuts"
      className={cn(POPOVER, "w-[300px]")}
    >
      <PopoverHeader title="Keyboard shortcuts" onClose={onClose} />
      <dl className="space-y-1.5">
        {shortcutsFor(tools).map((s) => (
          <div key={s.what} className="flex items-center gap-3">
            <dt className="flex w-[96px] shrink-0 items-center gap-1">
              {s.keys.map((key) => (
                <kbd key={key} className="ui-kbd">
                  {key}
                </kbd>
              ))}
            </dt>
            <dd className="min-w-0 text-label text-ink-2">{s.what}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-3 space-y-1.5 border-t border-rule pt-3">
        <p className="ui-help">Click the plot first to give it the keyboard.</p>
        <dl className="space-y-1.5">
          {MOUSE.map(([gesture, what]) => (
            <div key={gesture} className="flex items-center gap-3">
              <dt className="w-[96px] shrink-0">
                <kbd className="ui-kbd">{gesture}</kbd>
              </dt>
              <dd className="min-w-0 text-label text-ink-2">{what}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}

/** CSS cursor for the current mode (no custom cursor images). */
export function cursorFor(mode: Mode, dragging: boolean): string {
  switch (mode) {
    case "pan":
      return dragging ? "grabbing" : "grab";
    case "box":
    case "measure":
    case "probe":
    default:
      return "crosshair";
  }
}
