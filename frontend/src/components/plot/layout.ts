/**
 * Plot layout: canvas height, margins, the plot frame and the tick sets.
 *
 * Margins depend on the plot type and on the measured tick labels:
 *
 *   top     12 px — the title is in the card header, not in the SVG
 *   left    widest y tick label + the rotated axis title + gaps
 *   bottom  42 px — tick labels and the x axis title
 *   right   16 px for lines (or half the last x label), the colour-bar block
 *           (gap · 10 px bar · ticks · rotated label) for heatmaps
 *
 * **Equal aspect.** A heatmap whose x and y labels carry the same length unit
 * (`x (m)` / `y (m)`) is a picture of physical space, so one metre is the same
 * number of pixels on both axes and a circle is drawn as a circle. When the
 * caller leaves the height to us it follows the width (clamped 280–640 px).
 * Whenever the available box and the data disagree, the frame is shrunk and
 * centred in the box rather than the image stretched. A longitude/latitude map
 * is drawn with the ground's own aspect at its middle latitude, where a degree
 * of longitude is cos φ of a degree of latitude, so a coastline keeps its
 * shape. A map of the plane across a cable — drawn on the polar mesh, or with
 * its conductors drawn — is always locked, whatever its shape, so a conductor
 * is a circle at every zoom. Other heatmaps keep a free aspect, and so does
 * any other strip more than 4:1, where a locked aspect would only leave an
 * unreadable sliver.
 *
 * Pure: no DOM, so it is unit-tested directly (`__tests__/layout.test.ts`).
 */

import { colorSettings, colorbarScale } from "./color";
import { splitLabel } from "./format";
import { buildCartesianScales } from "./scales";
import type { CartesianScales, LogFloors, PlotGeom } from "./scales";
import { axisTicks, colorbarTicks, tickStep, ticksWithStep, widestLabel } from "./ticks";
import type { Ticks } from "./ticks";
import { monoWidth } from "./theme";
import type { PlotData, ViewState } from "./types";

export type PlotKind = "heatmap" | "line" | "polar";

export function plotKind(data: PlotData): PlotKind {
  if (data.type === "heatmap") return "heatmap";
  if (data.type === "polar") return "polar";
  return "line";
}

/* ── Constants ──────────────────────────────────────────────────────────── */

export const MARGIN_TOP = 12;
export const MARGIN_BOTTOM = 42;
export const LINE_RIGHT = 16;
export const POLAR_PAD = 8;

/** Tick mark length and the gap between mark and label, in px. */
export const TICK_SIZE = 4;
export const TICK_PAD = 3;

/** Horizontal band taken by the rotated y-axis title. */
const Y_TITLE_BAND = 28;
/** Baseline of the x-axis title below the plot frame. */
export const X_TITLE_DY = 35;

/** Colour-bar block (a slim 10 px bar). */
export const CB = {
  gap: 12,
  width: 10,
  /** Space between the tick labels and the rotated colour-bar title. */
  labelGap: 10,
  /** Width of the rotated title band (12 px text). */
  title: 14,
  edge: 6,
} as const;

/** Clamps for heights the layout chooses itself. */
export const HEAT_H = { min: 280, max: 640 } as const;
export const FREE_HEAT_H = { min: 280, max: 560 } as const;
export const LINE_H = { min: 260, max: 420, ratio: 0.55 } as const;
export const POLAR_H = { min: 300, max: 520, ratio: 0.7 } as const;

/** Beyond this ratio a spatial heatmap keeps a free aspect, unless it is a cable cross-section. */
export const MAX_LOCKED_ASPECT = 4;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/* ── Equal aspect ───────────────────────────────────────────────────────── */

/** True for a heatmap whose two axes share a length unit (not degrees). */
export function isSpatialHeatmap(data: PlotData): boolean {
  if (data.type !== "heatmap") return false;
  const xu = splitLabel(data.xlabel).unit;
  const yu = splitLabel(data.ylabel).unit;
  if (!xu || xu !== yu) return false;
  return !/°|deg/i.test(xu);
}

/**
 * True for a map of the plane across a cable: a spatial heatmap on the polar
 * mesh, or one that draws its conductors (`circle` / `core` shapes).
 */
export function isCableSection(data: PlotData): boolean {
  if (!isSpatialHeatmap(data)) return false;
  if (data.mesh === "polar") return true;
  return (data.shapes ?? []).some((s) => s.type === "circle" || s.type === "core");
}

/** True for a map with longitude across and latitude up, in degrees. */
export function isGeographicHeatmap(data: PlotData): boolean {
  if (data.type !== "heatmap") return false;
  return /^longitude\b/i.test((data.xlabel ?? "").trim()) && /^latitude\b/i.test((data.ylabel ?? "").trim());
}

/**
 * The frame's aspect (height / width) for the base extent when the plot's
 * aspect is locked, else null: equal aspect for a spatial heatmap, the
 * ground's aspect at the middle latitude for a longitude/latitude map.
 */
export function lockedAspect(data: PlotData, view: ViewState): number | null {
  const xs = view.baseX[1] - view.baseX[0];
  const ys = view.baseY[1] - view.baseY[0];
  if (!(xs > 0) || !(ys > 0)) return null;
  let a: number;
  if (isSpatialHeatmap(data)) {
    a = ys / xs;
  } else if (isGeographicHeatmap(data)) {
    const cosLat = Math.cos((((view.baseY[0] + view.baseY[1]) / 2) * Math.PI) / 180);
    if (!(cosLat > 0.05)) return null;
    a = ys / (xs * cosLat);
  } else {
    return null;
  }
  if (isCableSection(data)) return a;
  if (a > MAX_LOCKED_ASPECT || a < 1 / MAX_LOCKED_ASPECT) return null;
  return a;
}

/* ── Layout ─────────────────────────────────────────────────────────────── */

export interface LayoutInput {
  data: PlotData;
  view: ViewState;
  floors?: LogFloors;
  /** Container width in px. */
  width: number;
  /** Fixed canvas height in px, or null to derive it from the width. */
  height: number | null;
  /** Never use a left margin below this — keeps the frame still while zooming. */
  minLeft?: number;
}

export interface PlotLayout {
  kind: PlotKind;
  geom: PlotGeom;
  scales: CartesianScales;
  /** Equal aspect is in force (spatial heatmap). */
  aspectLocked: boolean;
  xTicks: Ticks | null;
  yTicks: Ticks | null;
  cbTicks: Ticks | null;
  /** Left margin the current view's labels need (before `minLeft`). */
  leftNeeded: number;
}

/** Left margin needed by a y tick set (plus the axis title band). */
function leftFor(yTicks: Ticks, ylabel: string): number {
  const band = ylabel ? Y_TITLE_BAND : 8;
  return Math.ceil(band + widestLabel(yTicks) + TICK_SIZE + TICK_PAD + 2);
}

/** Right margin of the colour-bar block. */
function rightForColorbar(cbTicks: Ticks, zlabel: string): number {
  const titleBand = zlabel ? CB.labelGap + CB.title : 0;
  return Math.ceil(
    CB.gap + CB.width + TICK_SIZE + TICK_PAD + widestLabel(cbTicks) + titleBand + CB.edge,
  );
}

function yTicksFor(view: ViewState, floors: LogFloors | undefined, plotH: number) {
  const scales = buildCartesianScales(view, 100, Math.max(1, plotH), floors);
  return axisTicks(scales.y, plotH, "y", scales.logY);
}

function cbTicksFor(data: PlotData, view: ViewState, barH: number): Ticks {
  const settings = colorSettings(data, view);
  return colorbarTicks(colorbarScale(settings, Math.max(1, barH)), barH, settings.log);
}

/** The full layout for one frame. */
export function layoutPlot(input: LayoutInput): PlotLayout {
  const { data, view, floors } = input;
  const width = Math.max(0, input.width);
  const kind = plotKind(data);

  /* ── Polar: a disc in a square-ish box, no cartesian axes ─────────────── */
  if (kind === "polar") {
    const height =
      input.height ?? Math.round(clamp(width * POLAR_H.ratio, POLAR_H.min, POLAR_H.max));
    const geom: PlotGeom = {
      width,
      height,
      left: POLAR_PAD,
      top: POLAR_PAD,
      plotW: Math.max(0, width - 2 * POLAR_PAD),
      plotH: Math.max(0, height - 2 * POLAR_PAD),
    };
    return {
      kind,
      geom,
      scales: buildCartesianScales(view, geom.plotW, geom.plotH, floors),
      aspectLocked: false,
      xTicks: null,
      yTicks: null,
      cbTicks: null,
      leftNeeded: POLAR_PAD,
    };
  }

  const heat = kind === "heatmap";
  const ratio = heat ? lockedAspect(data, view) : null;
  const top = MARGIN_TOP;
  const bottom = MARGIN_BOTTOM;
  const zlabel = data.zlabel ?? "";

  /* ── Step A: the canvas height ───────────────────────────────────────────
     Derived from the width and the *base* extent only, so zooming never
     changes the height of the card. */
  let height: number;
  if (input.height !== null) {
    height = input.height;
  } else if (!heat) {
    height = Math.round(clamp(width * LINE_H.ratio, LINE_H.min, LINE_H.max));
  } else {
    const baseView: ViewState = { ...view, xDomain: view.baseX, yDomain: view.baseY };
    const guessH = 360;
    const leftBase = leftFor(yTicksFor(baseView, floors, guessH), data.ylabel);
    const rightBase = rightForColorbar(cbTicksFor(data, view, guessH), zlabel);
    const availW = Math.max(1, width - leftBase - rightBase);
    height = ratio
      ? Math.round(clamp(availW * ratio + top + bottom, HEAT_H.min, HEAT_H.max))
      : Math.round(clamp(availW * 0.66 + top + bottom, FREE_HEAT_H.min, FREE_HEAT_H.max));
  }

  const boxH = Math.max(1, height - top - bottom);

  /* ── Step B: margins for the current view ─────────────────────────────── */
  const cbTicks = heat ? cbTicksFor(data, view, boxH) : null;
  let right = heat && cbTicks ? rightForColorbar(cbTicks, zlabel) : LINE_RIGHT;

  let yTicks = yTicksFor(view, floors, boxH);
  const leftNeeded = leftFor(yTicks, data.ylabel);
  let left = Math.max(leftNeeded, input.minLeft ?? 0);

  /* ── Step C: the frame (box-adjusted when the aspect is locked) ───────── */
  let availW = Math.max(1, width - left - right);
  let plotW = availW;
  let plotH = boxH;
  let offX = 0;
  let offY = 0;

  const fitFrame = () => {
    plotW = availW;
    plotH = boxH;
    offX = 0;
    offY = 0;
    if (!ratio) return;
    if (availW * ratio <= boxH) {
      plotH = availW * ratio;
      offY = (boxH - plotH) / 2;
    } else {
      plotW = boxH / ratio;
      offX = (availW - plotW) / 2;
    }
  };
  fitFrame();

  // A shorter frame can change the y tick set; give its labels the room.
  if (ratio && plotH !== boxH) {
    yTicks = yTicksFor(view, floors, plotH);
    const need = leftFor(yTicks, data.ylabel);
    if (need > left) {
      left = need;
      availW = Math.max(1, width - left - right);
      fitFrame();
    }
  }

  /* ── Step D: x ticks, and room for the outermost x labels ─────────────── */
  let scales = buildCartesianScales(view, plotW, plotH, floors);
  let xTicks = axisTicks(scales.x, plotW, "x", scales.logX);

  if (!heat && xTicks.labels.length) {
    const lastHalf = monoWidth(xTicks.labels[xTicks.labels.length - 1]) / 2;
    const lastPx = scales.x(xTicks.values[xTicks.values.length - 1]);
    const spill = lastHalf - (plotW - lastPx) + 4;
    if (spill > right) {
      right = Math.ceil(spill);
      availW = Math.max(1, width - left - right);
      fitFrame();
      scales = buildCartesianScales(view, plotW, plotH, floors);
      xTicks = axisTicks(scales.x, plotW, "x", scales.logX);
    }
  }

  if (ratio || plotH !== boxH) {
    scales = buildCartesianScales(view, plotW, plotH, floors);
    yTicks = axisTicks(scales.y, plotH, "y", scales.logY);
  }

  // Equal aspect: one step on both axes, so the grid cells are squares — the
  // coarser of the two, which keeps both axes free of collisions.
  if (ratio && !scales.logX && !scales.logY) {
    const sx = tickStep(xTicks);
    const sy = tickStep(yTicks);
    if (sx > 0 && sy > 0 && Math.abs(sx - sy) > 1e-12 * Math.max(sx, sy)) {
      if (sx > sy) yTicks = ticksWithStep(scales.y, sx);
      else xTicks = ticksWithStep(scales.x, sy);
    }
  }

  const geom: PlotGeom = {
    width,
    height,
    left: left + offX,
    top: top + offY,
    plotW,
    plotH,
  };

  return {
    kind,
    geom,
    scales,
    aspectLocked: ratio !== null,
    xTicks,
    yTicks,
    cbTicks: heat ? cbTicksFor(data, view, plotH) : cbTicks,
    leftNeeded,
  };
}

/**
 * Colour-bar rectangle in container pixels: right of the frame, same height.
 * Shared by the renderer and the overlay's hovered-value marker.
 */
export function colorbarGeom(geom: PlotGeom) {
  return {
    left: geom.left + geom.plotW + CB.gap,
    width: CB.width,
    top: geom.top,
    height: geom.plotH,
  };
}
