/**
 * Where everything in a figure goes, in points from its top-left corner.
 *
 *   ┌──────────────────────────────────────────────────────┐
 *   │ Title                                                │
 *   │ subtitle                                             │
 *   │      ┌─────────────────────────────┐ ┌┐ 0.03         │
 *   │  y   │                             │ ││ 0.02  z      │
 *   │ tick │            frame            │ ││ 0.01  label  │
 *   │      └─────────────────────────────┘ └┘ 0            │
 *   │       tick labels    x label                         │
 *   └──────────────────────────────────────────────────────┘
 *
 * Margins are measured from the labels actually drawn (two passes: ticks for
 * a first frame, margins for those ticks, ticks again for the final frame).
 * A map drawn to scale keeps one metre the same length on both axes — the
 * frame's height follows its width — and with the height left automatic the
 * figure is as tall as the map needs, up to 1.25 × its width; past that, or
 * at a fixed height, the frame shrinks and centres instead of stretching.
 *
 * Pure: text widths come from the `Measure` the caller passes.
 */

import * as d3 from "d3";
import { colorSettings, colorbarScale, type ColorSettings } from "@/components/plot/color";
import { buildCartesianScales, dataExtents, logFloors } from "@/components/plot/scales";
import { makeInitialView } from "@/components/plot/view-reducer";
import type { PlotData, ViewState } from "@/components/plot/types";
import { isGeographicHeatmap } from "@/components/plot/layout";
import { aspectRatio, toPt, type FigureSpec, type LineDash } from "./spec";
import { figureTicks, stepOf, ticksForStep, widest, type FigTicks, type Measure, type NumScale } from "./ticks";
import { degreeTicks, placeMapFurniture, type MapFurniture } from "./map-furniture";

export type FigureKind = "heatmap" | "line" | "polar";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LegendItem {
  label: string;
  color: string;
  dash: LineDash;
  /** Left end of the line sample and the text baseline's middle, in points. */
  x: number;
  y: number;
}

export interface FigureLayout {
  kind: FigureKind;
  width: number;
  height: number;
  /** Text sizes in points. */
  size: { tick: number; label: number; title: number; subtitle: number };
  tickLen: number;
  /** Data → figure points. Null for a polar plot. */
  scaleX: NumScale | null;
  scaleY: NumScale | null;
  logX: boolean;
  logY: boolean;
  frame: Rect;
  xTicks: FigTicks;
  yTicks: FigTicks;
  title: { x: number; y: number } | null;
  subtitle: { x: number; y: number } | null;
  /** Centre of each axis title (the y one is drawn rotated). */
  xLabel: { x: number; y: number } | null;
  yLabel: { x: number; y: number } | null;
  colorbar: { rect: Rect; scale: NumScale; ticks: FigTicks; label: { x: number; y: number } | null } | null;
  legend: { rect: Rect; items: LegendItem[]; boxed: boolean } | null;
  polar: {
    cx: number;
    cy: number;
    radius: number;
    r: NumScale;
    rTicks: FigTicks;
    angles: { deg: number; x: number; y: number; text: string }[];
  } | null;
  /** The colours of a map, after the figure's own colour settings. */
  color: ColorSettings | null;
  /** A view carrying the figure's domains and colour choices, for the shared colour code. */
  view: ViewState;
  /** A geographic map's scale bar and north arrow; null on any other plot. */
  mapFurniture: MapFurniture | null;
  /** Set when the text leaves the plot too little room to be useful. */
  warning: string | null;
}

/** The plot should keep at least this many text heights across and up. */
const MIN_PLOT_IN_TEXT = { w: 6, h: 4 };
const CRAMPED = "The text is too large for a figure this small: make the text smaller or the figure larger.";

export function figureKind(plot: PlotData): FigureKind {
  if (plot.type === "heatmap") return "heatmap";
  if (plot.type === "polar") return "polar";
  return "line";
}

/** The plot's domains after the spec's limits (each end left blank follows the data). */
export function figureDomains(plot: PlotData, spec: FigureSpec): { x: [number, number]; y: [number, number] } {
  const hidden = spec.series.map((s, i) => (s.visible ? -1 : i)).filter((i) => i >= 0);
  const ext = dataExtents(plot, hidden);
  const base = figureKind(plot) === "polar" ? { x: ext.x, y: ext.r } : ext;
  return {
    x: [spec.xMin ?? base.x[0], spec.xMax ?? base.x[1]],
    y: [spec.yMin ?? base.y[0], spec.yMax ?? base.y[1]],
  };
}

/** The view the shared colour and raster code is given: the figure's domains, scales and colours. */
export function figureView(plot: PlotData, spec: FigureSpec): ViewState {
  const d = figureDomains(plot, spec);
  const view = makeInitialView({ x: d.x, y: d.y, r: d.y });
  const range: [number, number] | null =
    spec.zMin !== null || spec.zMax !== null ? [spec.zMin ?? plot.zmin ?? 0, spec.zMax ?? plot.zmax ?? 1] : null;
  return {
    ...view,
    logX: spec.logX,
    logY: spec.logY,
    logR: false,
    logColor: spec.logColor,
    contours: spec.contours,
    contourLevels: spec.contourLevels,
    contourLabels: spec.contourLabels,
    markers: spec.markers,
    colorscale: spec.colorscale,
    colorRange: range,
    hiddenSeries: spec.series.map((s, i) => (s.visible ? -1 : i)).filter((i) => i >= 0),
  };
}

/** Frame height over width for a map drawn to scale; null when the aspect is free. */
export function scaleRatio(plot: PlotData, spec: FigureSpec, x: [number, number], y: [number, number]): number | null {
  if (!spec.equalAxes || plot.type !== "heatmap" || spec.logX || spec.logY) return null;
  const xs = Math.abs(x[1] - x[0]);
  const ys = Math.abs(y[1] - y[0]);
  if (!(xs > 0) || !(ys > 0)) return null;
  if (isGeographicHeatmap(plot)) {
    const cosLat = Math.cos((((y[0] + y[1]) / 2) * Math.PI) / 180);
    return cosLat > 0.05 ? ys / (xs * cosLat) : null;
  }
  return ys / xs;
}

/** Figure height over width when the height is left automatic and the map's shape cannot set it. */
const AUTO_RATIO = 3 / 4;
/** The tallest an automatic figure gets, over its width. */
const MAX_AUTO_HEIGHT = 1.25;

const lineH = (size: number) => size * 1.25;

/** Lay out `plot` drawn as `spec`. */
export function layoutFigure(plot: PlotData, spec: FigureSpec, measure: Measure): FigureLayout {
  const kind = figureKind(plot);
  const width = toPt(spec.width, spec.unit);
  const size = {
    tick: spec.fontSize,
    label: spec.fontSize + 1,
    title: spec.fontSize + 2,
    subtitle: spec.fontSize,
  };
  const pad = 0.6 * size.tick;
  const gap = 0.4 * size.tick;
  const tickLen = 0.45 * size.tick;
  const tickOut = spec.ticksInside ? 0 : tickLen;
  const view = figureView(plot, spec);
  const domains = { x: view.xDomain, y: view.yDomain };

  /* ── Title block ── */
  const titleText = spec.showTitle ? spec.title.trim() : "";
  const subtitleText = spec.showSubtitle ? spec.subtitle.trim() : "";
  let top = pad;
  const title = titleText ? { x: pad, y: top + size.title } : null;
  if (title) top += lineH(size.title);
  const subtitle = subtitleText ? { x: pad, y: top + size.subtitle } : null;
  if (subtitle) top += lineH(size.subtitle);
  if (title || subtitle) top += gap;

  /* ── Legend (line and polar plots) ── */
  const legendItems = spec.series
    .map((s, i) => ({ ...s, i }))
    .filter((s) => s.visible && kind !== "heatmap");
  const showLegend = spec.legend !== "none" && legendItems.length > 0;
  const sample = 2.2 * size.tick;
  const rowH = 1.45 * size.tick;
  const itemW = (label: string) => sample + 0.5 * size.tick + measure(label, size.tick);
  const legendColumnW = showLegend ? Math.max(...legendItems.map((s) => itemW(s.label))) + 1.2 * size.tick : 0;

  /* ── Colour bar ── */
  const heat = kind === "heatmap";
  const color = heat ? colorSettings(plot, view) : null;
  const barW = 0.9 * size.tick;
  const zLabel = spec.zLabel.trim();

  /* ── Margins, in two passes ── */
  // A longitude/latitude map labelled in degrees says which axis is which in
  // its tick labels (54°N, 4°E), so it needs no axis titles.
  const geographic = kind === "heatmap" && isGeographicHeatmap(plot);
  const degrees = geographic && spec.degreeLabels;
  const xLabelText = degrees ? "" : spec.xLabel.trim();
  const yLabelText = degrees ? "" : spec.yLabel.trim();
  const axisTicks = (scale: NumScale, length: number, orient: "x" | "y", log: boolean): FigTicks =>
    degrees && !log
      ? degreeTicks(scale, length, orient, orient === "x" ? "lon" : "lat", size.tick, measure)
      : figureTicks(scale, length, orient, log, size.tick, measure);
  const floors = logFloors(plot, view.hiddenSeries);
  const height0 = (() => {
    const ratio = aspectRatio(spec);
    return ratio ? width / ratio : width * AUTO_RATIO;
  })();

  if (kind === "polar") {
    return layoutPolar(spec, measure, {
      width,
      height: height0,
      size,
      pad,
      top,
      title,
      subtitle,
      legendItems,
      showLegend,
      legendColumnW,
      sample,
      rowH,
      itemW,
      view,
      tickLen,
    });
  }

  const scalesFor = (w: number, h: number) =>
    buildCartesianScales({ ...view, xDomain: domains.x, yDomain: domains.y }, Math.max(1, w), Math.max(1, h), floors);

  const cbTicksFor = (h: number): FigTicks | null => {
    if (!color || !spec.colorbar) return null;
    const scale = colorbarScale(color, Math.max(1, h));
    return figureTicks(scale, h, "y", color.log, size.tick, measure);
  };

  const legendRight = showLegend && spec.legend === "right";
  const legendBelow = showLegend && spec.legend === "below";

  const marginsFor = (yTicks: FigTicks, xTicks: FigTicks, cbTicks: FigTicks | null, frameW: number) => {
    const left = pad + (yLabelText ? lineH(size.label) + gap : 0) + widest(yTicks, size.tick, measure) + tickOut + gap;
    const lastX = xTicks.labels.length ? measure(xTicks.labels[xTicks.labels.length - 1], size.tick) / 2 : 0;
    let right = pad;
    if (cbTicks) {
      right += 1.1 * size.tick + barW + tickLen + gap + widest(cbTicks, size.tick, measure);
      if (zLabel) right += gap + lineH(size.label);
    } else {
      right += Math.max(0, lastX - 0.2 * size.tick);
    }
    if (legendRight) right += legendColumnW + size.tick;
    let bottom = pad + tickOut + gap + size.tick + (xLabelText ? gap + lineH(size.label) : 0);
    if (legendBelow) bottom += legendRows(legendItems.map((s) => itemW(s.label)), frameW, size.tick).rows * rowH + gap;
    // Half a tick label above the frame, so the top label is not cut.
    return { left, right, top: top + 0.6 * size.tick, bottom };
  };

  let frameW = width * 0.75;
  let frameH = height0 * 0.7;
  let scales = scalesFor(frameW, frameH);
  let xTicks = axisTicks(scales.x, frameW, "x", scales.logX);
  let yTicks = axisTicks(scales.y, frameH, "y", scales.logY);
  let cbTicks = cbTicksFor(frameH);
  let m = marginsFor(yTicks, xTicks, cbTicks, frameW);
  const ratio = scaleRatio(plot, spec, domains.x, domains.y);
  let height = height0;
  let frame: Rect = { x: 0, y: 0, w: 0, h: 0 };

  // Margins only grow from pass to pass, so this settles; the last pass's
  // labels always fit the margins they are drawn in.
  for (let pass = 0; pass < 4; pass++) {
    const availW = Math.max(1, width - m.left - m.right);
    if (ratio && spec.aspect === "auto") {
      height = Math.min(m.top + availW * ratio + m.bottom, width * MAX_AUTO_HEIGHT);
    }
    const availH = Math.max(1, height - m.top - m.bottom);
    frameW = availW;
    frameH = availH;
    let offX = 0;
    let offY = 0;
    if (ratio) {
      if (availW * ratio <= availH) {
        frameH = availW * ratio;
        offY = (availH - frameH) / 2;
      } else {
        frameW = availH / ratio;
        offX = (availW - frameW) / 2;
      }
    }
    frame = { x: m.left + offX, y: m.top + offY, w: frameW, h: frameH };
    scales = scalesFor(frameW, frameH);
    xTicks = axisTicks(scales.x, frameW, "x", scales.logX);
    yTicks = axisTicks(scales.y, frameH, "y", scales.logY);
    // Drawn to scale in metres, the grid squares should be squares: one step
    // on both axes, as long as each axis keeps two ticks. (A degree of
    // longitude is not a degree of latitude, so a map in degrees keeps its own.)
    if (ratio && !scales.logX && !scales.logY && !isGeographicHeatmap(plot)) {
      const step = Math.max(stepOf(xTicks), stepOf(yTicks));
      const xs = ticksForStep(scales.x, step);
      const ys = ticksForStep(scales.y, step);
      if (step > 0 && xs.values.length >= 2 && ys.values.length >= 2) {
        xTicks = xs;
        yTicks = ys;
      }
    }
    cbTicks = cbTicksFor(frameH);
    const need = marginsFor(yTicks, xTicks, cbTicks, frameW);
    const fits =
      need.left <= m.left + 1e-6 && need.right <= m.right + 1e-6 && need.bottom <= m.bottom + 1e-6 && need.top <= m.top + 1e-6;
    if (pass > 0 && fits) break;
    m = {
      left: pass === 0 ? need.left : Math.max(m.left, need.left),
      right: pass === 0 ? need.right : Math.max(m.right, need.right),
      top: Math.max(m.top, need.top),
      bottom: pass === 0 ? need.bottom : Math.max(m.bottom, need.bottom),
    };
  }

  const warning =
    frame.w < MIN_PLOT_IN_TEXT.w * size.tick || frame.h < MIN_PLOT_IN_TEXT.h * size.tick ? CRAMPED : null;
  const scaleX = scales.x.copy().range([frame.x, frame.x + frame.w]);
  const scaleY = scales.y.copy().range([frame.y + frame.h, frame.y]);

  /* ── Axis titles ── */
  const xLabel = xLabelText
    ? { x: frame.x + frame.w / 2, y: frame.y + frame.h + tickOut + gap + size.tick + gap + size.label }
    : null;
  // Beside its tick labels, wherever a frame drawn to scale has been centred.
  const yLabel = yLabelText
    ? { x: frame.x - tickOut - gap - widest(yTicks, size.tick, measure) - gap - lineH(size.label) / 2, y: frame.y + frame.h / 2 }
    : null;

  /* ── Colour bar ── */
  let colorbar: FigureLayout["colorbar"] = null;
  if (color && cbTicks) {
    const rect = { x: frame.x + frame.w + 1.1 * size.tick, y: frame.y, w: barW, h: frame.h };
    const scale = colorbarScale(color, frame.h).copy();
    scale.range(scale.range().map((v) => frame.y + v));
    const labelX = rect.x + rect.w + tickLen + gap + widest(cbTicks, size.tick, measure) + gap + size.label * 0.5;
    colorbar = { rect, scale, ticks: cbTicks, label: zLabel ? { x: labelX, y: frame.y + frame.h / 2 } : null };
  }

  /* ── Legend ── */
  let legend: FigureLayout["legend"] = null;
  if (showLegend) {
    legend = placeLegend(spec.legend, legendItems, itemW, {
      frame,
      width,
      height,
      size: size.tick,
      rowH,
      sample,
      legendColumnW,
      bottomOfLabels: xLabel ? xLabel.y + 0.4 * size.label : frame.y + frame.h + tickOut + gap + size.tick,
    });
  }

  const mapFurniture = geographic
    ? placeMapFurniture(frame, domains.x, domains.y, size.tick, { scaleBar: spec.scaleBar, northArrow: spec.northArrow })
    : null;

  return {
    kind,
    width,
    height,
    size,
    tickLen,
    scaleX,
    scaleY,
    logX: scales.logX,
    logY: scales.logY,
    frame,
    xTicks,
    yTicks,
    title,
    subtitle,
    xLabel,
    yLabel,
    colorbar,
    legend,
    polar: null,
    color,
    view: { ...view, xDomain: domains.x, yDomain: domains.y },
    mapFurniture,
    warning,
  };
}

/* ── Legend placement ── */

/** How a row of legend entries wraps in `width`. */
export function legendRows(widths: number[], width: number, size: number): { rows: number; breaks: number[] } {
  const breaks: number[] = [];
  let x = 0;
  let rows = widths.length ? 1 : 0;
  widths.forEach((w, i) => {
    const need = w + (x > 0 ? 1.2 * size : 0);
    if (x > 0 && x + need > width) {
      rows++;
      breaks.push(i);
      x = w;
    } else {
      x += need;
    }
  });
  return { rows, breaks };
}

function placeLegend(
  place: FigureSpec["legend"],
  items: { label: string; color: string; dash: LineDash }[],
  itemW: (label: string) => number,
  g: {
    frame: Rect;
    width: number;
    height: number;
    size: number;
    rowH: number;
    sample: number;
    legendColumnW: number;
    bottomOfLabels: number;
  },
): FigureLayout["legend"] {
  const { frame, size, rowH } = g;
  if (place === "below") {
    const widths = items.map((s) => itemW(s.label));
    const { breaks } = legendRows(widths, frame.w, size);
    const out: LegendItem[] = [];
    let x = frame.x;
    let y = g.bottomOfLabels + 0.6 * size + rowH / 2;
    items.forEach((s, i) => {
      if (breaks.includes(i)) {
        x = frame.x;
        y += rowH;
      }
      out.push({ label: s.label, color: s.color, dash: s.dash, x, y });
      x += widths[i] + 1.2 * size;
    });
    const rows = breaks.length + 1;
    return { rect: { x: frame.x, y: y - rowH / 2 - (rows - 1) * rowH, w: frame.w, h: rows * rowH }, items: out, boxed: false };
  }
  const w = g.legendColumnW;
  const h = items.length * rowH + 0.5 * size;
  let x: number;
  let y: number;
  if (place === "right") {
    x = frame.x + frame.w + size;
    y = frame.y;
  } else {
    const inset = 0.6 * size;
    x = place.endsWith("left") ? frame.x + inset : frame.x + frame.w - inset - w;
    y = place.startsWith("bottom") ? frame.y + frame.h - inset - h : frame.y + inset;
  }
  const out = items.map((s, i) => ({
    label: s.label,
    color: s.color,
    dash: s.dash,
    x: x + 0.6 * size,
    y: y + 0.25 * size + rowH * (i + 0.5),
  }));
  return { rect: { x, y, w, h }, items: out, boxed: place !== "right" };
}

/* ── Polar plots ── */

interface PolarContext {
  width: number;
  height: number;
  size: FigureLayout["size"];
  pad: number;
  top: number;
  title: FigureLayout["title"];
  subtitle: FigureLayout["subtitle"];
  legendItems: { label: string; color: string; dash: LineDash }[];
  showLegend: boolean;
  legendColumnW: number;
  sample: number;
  rowH: number;
  itemW: (label: string) => number;
  view: ViewState;
  tickLen: number;
}

function layoutPolar(spec: FigureSpec, measure: Measure, c: PolarContext): FigureLayout {
  const { size, pad } = c;
  const height = spec.aspect === "auto" ? c.width * 0.85 : c.height;
  const legendSide = c.showLegend && spec.legend !== "below";
  const legendBelow = c.showLegend && spec.legend === "below";
  const angleRoom = measure("330°", size.tick) + 0.8 * size.tick;
  const rLabelText = spec.yLabel.trim();
  const rLabelRoom = rLabelText ? lineH(size.label) : 0;
  const bottomRoom =
    rLabelRoom +
    (legendBelow ? legendRows(c.legendItems.map((s) => c.itemW(s.label)), c.width - 2 * pad, size.tick).rows * c.rowH + size.tick : 0);
  const availW = c.width - 2 * pad - (legendSide ? c.legendColumnW + size.tick : 0);
  const availH = height - c.top - pad - bottomRoom;
  const radius = Math.max(4, Math.min(availW, availH) / 2 - angleRoom);
  const cx = pad + availW / 2;
  const cy = c.top + availH / 2;
  const rDomain = c.view.yDomain;
  const r = d3.scaleLinear(rDomain, [0, radius]) as NumScale;
  const rTicks = figureTicks(d3.scaleLinear(rDomain, [radius, 0]) as NumScale, radius, "y", false, size.tick, measure);
  const step = radius > 9 * size.tick ? 30 : 45;
  const angles: { deg: number; x: number; y: number; text: string }[] = [];
  for (let deg = 0; deg < 360; deg += step) {
    const a = (deg * Math.PI) / 180;
    const d = radius + 0.6 * size.tick + measure(`${deg}°`, size.tick) / 2;
    angles.push({ deg, x: cx + d * Math.cos(a), y: cy - d * Math.sin(a), text: `${deg}°` });
  }
  const frame = { x: cx - radius, y: cy - radius, w: 2 * radius, h: 2 * radius };
  let legend: FigureLayout["legend"] = null;
  if (c.showLegend) {
    legend = placeLegend(legendSide ? "right" : "below", c.legendItems, c.itemW, {
      frame: legendSide ? { x: cx + radius + angleRoom - size.tick, y: c.top, w: 0, h: availH } : { x: pad, y: 0, w: c.width - 2 * pad, h: 0 },
      width: c.width,
      height,
      size: size.tick,
      rowH: c.rowH,
      sample: c.sample,
      legendColumnW: c.legendColumnW,
      bottomOfLabels: cy + radius + angleRoom + rLabelRoom,
    });
  }
  return {
    kind: "polar",
    width: c.width,
    height,
    size,
    tickLen: c.tickLen,
    scaleX: null,
    scaleY: null,
    logX: false,
    logY: false,
    frame,
    xTicks: { values: [], labels: [] },
    yTicks: { values: [], labels: [] },
    title: c.title,
    subtitle: c.subtitle,
    xLabel: null,
    /* The value axis of a polar plot is labelled under the disc. */
    yLabel: rLabelText ? { x: cx, y: cy + radius + angleRoom + 0.9 * size.label } : null,
    colorbar: null,
    legend,
    polar: { cx, cy, radius, r, rTicks, angles },
    color: null,
    view: c.view,
    mapFurniture: null,
    warning: radius < 3 * size.tick ? CRAMPED : null,
  };
}
