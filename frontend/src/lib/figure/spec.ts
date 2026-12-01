/**
 * A figure for a report or a paper: what the figure editor lets you set, and
 * where each setting starts.
 *
 * A figure is laid out in **points** (1/72 in), the unit fonts and line widths
 * are given in, so the same spec draws the small preview and the full-size
 * image alike: only the pixels per point change (`dpi / 72` for the file).
 * Its size is set in millimetres or inches, at a resolution in dots per inch,
 * as journals ask for it.
 *
 * Nothing here touches the plot's data, the file or the run: a spec only says
 * how one plot is drawn.
 */

import { isGeographicHeatmap, isSpatialHeatmap } from "@/components/plot/layout";
import { PLAIN_PALETTE } from "@/components/plot/theme";
import { prefersLogColor } from "@/components/plot/color";
import { lineSeriesOf, polarSeriesOf, prefersLogY } from "@/components/plot/scales";
import type { PlotData, ViewState } from "@/components/plot/types";
import { plotPhrase } from "@/lib/text-case";

export type FigureUnit = "mm" | "in";
export type FigureTheme = "paper" | "dark";
export type FigureFont = "arial" | "times" | "plex";
/** Width over height of the figure; `auto` fits a map drawn to scale, else 4:3. */
export type AspectChoice = "auto" | "4:3" | "3:2" | "16:9" | "1:1" | "golden" | "custom";
export type LegendPlace = "top-right" | "top-left" | "bottom-right" | "bottom-left" | "right" | "below" | "none";
export type LineDash = "solid" | "dash" | "dot";

export interface SeriesStyle {
  label: string;
  color: string;
  dash: LineDash;
  visible: boolean;
}

export interface FigureSpec {
  /* Size */
  unit: FigureUnit;
  /** In `unit`. */
  width: number;
  /** In `unit`; used when `aspect` is `custom`. */
  height: number;
  aspect: AspectChoice;
  dpi: number;
  /* Look */
  theme: FigureTheme;
  font: FigureFont;
  /** Tick labels and legend, in pt; axis titles are 1 pt larger, the title 2 pt. */
  fontSize: number;
  /** Data lines, in pt. */
  lineWidth: number;
  /* Text */
  showTitle: boolean;
  title: string;
  showSubtitle: boolean;
  subtitle: string;
  xLabel: string;
  yLabel: string;
  zLabel: string;
  /* Axes: null = from the data */
  xMin: number | null;
  xMax: number | null;
  yMin: number | null;
  yMax: number | null;
  logX: boolean;
  logY: boolean;
  /** One metre is the same length on both axes (a map of physical space). */
  equalAxes: boolean;
  grid: boolean;
  /** The frame on all four sides, not just the axes. */
  box: boolean;
  ticksInside: boolean;
  /* Colour (maps) */
  colorscale: string;
  zMin: number | null;
  zMax: number | null;
  logColor: boolean;
  contours: boolean;
  /** Contour levels in the colour bar's units; null = automatic. */
  contourLevels: number[] | null;
  /** Write each contour's value on its line. */
  contourLabels: boolean;
  colorbar: boolean;
  /** Conductors and cores. */
  shapes: boolean;
  /** Seabed and sea-surface lines on a map; level lines on a line plot. */
  hlines: boolean;
  /** Level lines of a line plot, in the y axis's units; null = the plot's own. */
  levelValues: number[] | null;
  isolines: boolean;
  /** Routes, areas and markers drawn over a map. */
  mapShapes: boolean;
  /* Geographic maps (longitude and latitude axes) */
  /** A bar of a round length in kilometres, measured at the map's middle latitude. */
  scaleBar: boolean;
  /** A small arrow marked N in the upper right corner: north is up. */
  northArrow: boolean;
  /** Faint lines of longitude and latitude at the ticks. */
  gridLines: boolean;
  /** Ticks read 54°N and 4°E rather than bare numbers; the axis titles are then left out. */
  degreeLabels: boolean;
  /* Lines */
  series: SeriesStyle[];
  legend: LegendPlace;
  markers: boolean;
}

/* ── Units ── */

export const PT_PER_IN = 72;
export const MM_PER_IN = 25.4;

export function toPt(value: number, unit: FigureUnit): number {
  return unit === "mm" ? (value / MM_PER_IN) * PT_PER_IN : value * PT_PER_IN;
}

export function fromPt(pt: number, unit: FigureUnit): number {
  return unit === "mm" ? (pt / PT_PER_IN) * MM_PER_IN : pt / PT_PER_IN;
}

/** A length converted between units, rounded to a sensible step (0.5 mm, 0.01 in). */
export function convertLength(value: number, from: FigureUnit, to: FigureUnit): number {
  if (from === to) return value;
  const v = fromPt(toPt(value, from), to);
  return to === "mm" ? Math.round(v * 2) / 2 : Math.round(v * 100) / 100;
}

/** Image pixels for a length in points at `dpi`. */
export function ptToPx(pt: number, dpi: number): number {
  return Math.max(1, Math.round((pt * dpi) / PT_PER_IN));
}

/** The longest side the image may have; past it, browsers fail to make the canvas. */
export const MAX_SIDE_PX = 12000;

/* ── Presets ── */

export interface SizePreset {
  id: string;
  label: string;
  widthMm: number;
  aspect?: AspectChoice;
}

/** Common journal widths (they differ a little between publishers) and a slide. */
export const SIZE_PRESETS: SizePreset[] = [
  { id: "single", label: "Single column (89 mm)", widthMm: 89 },
  { id: "one-half", label: "One and a half columns (140 mm)", widthMm: 140 },
  { id: "double", label: "Double column (183 mm)", widthMm: 183 },
  { id: "slide", label: "Slide (254 mm, 16:9)", widthMm: 254, aspect: "16:9" },
];

export const DPI_CHOICES = [150, 300, 600] as const;

export const ASPECT_RATIOS: Record<Exclude<AspectChoice, "auto" | "custom">, number> = {
  "4:3": 4 / 3,
  "3:2": 3 / 2,
  "16:9": 16 / 9,
  "1:1": 1,
  golden: (1 + Math.sqrt(5)) / 2,
};

export const FONT_FAMILIES: Record<FigureFont, string> = {
  arial: 'Arial, Helvetica, "Liberation Sans", sans-serif',
  times: '"Times New Roman", Times, "Liberation Serif", serif',
  plex: '"IBM Plex Sans", Arial, sans-serif',
};

/**
 * Line colours for a white page: the Okabe–Ito set, which stays apart for
 * readers with colour-vision deficiency and in greyscale print.
 */
export const PRINT_PALETTE = ["#0072B2", "#D55E00", "#009E73", "#CC79A7", "#E69F00", "#56B4E9", "#000000"];

/** The preset a width matches, if any. */
export function presetFor(spec: Pick<FigureSpec, "unit" | "width">): SizePreset | null {
  const mm = convertLength(spec.width, spec.unit, "mm");
  return SIZE_PRESETS.find((p) => Math.abs(p.widthMm - mm) < 0.25) ?? null;
}

/* ── Defaults ── */

/** What the plot looked like on screen when the editor opened. */
export type FigureSeed = Partial<
  Pick<ViewState, "xDomain" | "yDomain" | "baseX" | "baseY" | "colorscale" | "colorRange" | "logColor" | "logX" | "logY" | "contours" | "contourLevels" | "contourLabels" | "markers" | "hiddenSeries">
>;

/** True when the plot is a map drawn to scale (metres on both axes, or the ground's own aspect). */
export function drawnToScale(plot: PlotData): boolean {
  return isSpatialHeatmap(plot) || isGeographicHeatmap(plot);
}

/** The curves of a line or polar plot, whatever their source. */
export function plotSeries(plot: PlotData): { label: string; color: string }[] {
  if (plot.type === "polar") return polarSeriesOf(plot).map((s) => ({ label: s.label, color: s.color }));
  if (plot.type === "line" || plot.type === "multi_line") {
    return lineSeriesOf(plot).map((s) => ({ label: s.label, color: s.color }));
  }
  return [];
}

/** Series styles for a theme: print colours on paper, the plot's own on the dark page. */
export function seriesFor(plot: PlotData, theme: FigureTheme, previous: SeriesStyle[] = []): SeriesStyle[] {
  return plotSeries(plot).map((s, i) => ({
    label: previous[i]?.label ?? plotPhrase(plot, s.label || plot.ylabel || `Series ${i + 1}`),
    color: theme === "paper" ? PRINT_PALETTE[i % PRINT_PALETTE.length] : s.color,
    dash: previous[i]?.dash ?? "solid",
    visible: previous[i]?.visible ?? true,
  }));
}

const differs = (a: [number, number] | undefined, b: [number, number] | undefined) =>
  !!a && !!b && (Math.abs(a[0] - b[0]) > 1e-12 || Math.abs(a[1] - b[1]) > 1e-12);

/**
 * A figure of `plot` as it was on screen: its labels, its zoom (when zoomed),
 * its colours and scales, on a white page at 140 mm and 300 dpi.
 */
export function defaultFigureSpec(plot: PlotData, seed: FigureSeed = {}): FigureSpec {
  const heat = plot.type === "heatmap";
  const zoomedX = differs(seed.xDomain, seed.baseX);
  const zoomedY = differs(seed.yDomain, seed.baseY);
  const series = seriesFor(plot, "paper").map((s, i) => ({ ...s, visible: !seed.hiddenSeries?.includes(i) }));
  const geographic = isGeographicHeatmap(plot);
  const colorscale = seed.colorscale ?? plot.colorscale ?? "viridis";
  return {
    unit: "mm",
    width: 140,
    height: 105,
    aspect: "auto",
    dpi: 300,
    theme: "paper",
    font: "arial",
    fontSize: 8,
    lineWidth: 1,
    showTitle: true,
    title: plotPhrase(plot, plot.title),
    showSubtitle: false,
    subtitle: plotPhrase(plot, plot.subtitle),
    xLabel: plotPhrase(plot, plot.xlabel),
    yLabel: plotPhrase(plot, plot.type === "polar" ? (plot.rlabel ?? plot.ylabel) : plot.ylabel),
    zLabel: plotPhrase(plot, plot.zlabel),
    xMin: zoomedX ? seed.xDomain![0] : null,
    xMax: zoomedX ? seed.xDomain![1] : null,
    yMin: zoomedY ? seed.yDomain![0] : null,
    yMax: zoomedY ? seed.yDomain![1] : null,
    logX: seed.logX ?? false,
    logY: seed.logY ?? (!heat && plot.type !== "polar" && prefersLogY(plot)),
    equalAxes: heat && drawnToScale(plot),
    grid: !heat,
    box: true,
    ticksInside: false,
    colorscale,
    zMin: seed.colorRange ? seed.colorRange[0] : null,
    zMax: seed.colorRange ? seed.colorRange[1] : null,
    logColor: seed.logColor ?? (heat && prefersLogColor(plot)),
    contours: seed.contours ?? !!plot.contour_levels?.length,
    contourLevels: seed.contourLevels ? [...seed.contourLevels] : null,
    contourLabels: seed.contourLabels ?? false,
    // Two flat colours need no scale.
    colorbar: colorscale !== PLAIN_PALETTE,
    shapes: true,
    hlines: true,
    levelValues: null,
    isolines: true,
    mapShapes: true,
    scaleBar: geographic,
    northArrow: geographic,
    gridLines: false,
    degreeLabels: geographic,
    series,
    legend: series.length > 1 ? "top-right" : "none",
    markers: seed.markers ?? false,
  };
}

/* ── Size ── */

/** The figure's width over height for an aspect choice; null for `auto` (decided by the layout). */
export function aspectRatio(spec: Pick<FigureSpec, "aspect" | "width" | "height">): number | null {
  if (spec.aspect === "auto") return null;
  if (spec.aspect === "custom") return spec.height > 0 ? spec.width / spec.height : null;
  return ASPECT_RATIOS[spec.aspect];
}

/** Why a spec cannot be drawn, or null. */
export function specProblem(spec: FigureSpec): string | null {
  if (!(spec.width > 0)) return "The width must be more than 0.";
  if (spec.aspect === "custom" && !(spec.height > 0)) return "The height must be more than 0.";
  if (!(spec.dpi >= 30 && spec.dpi <= 2400)) return "The resolution must be between 30 and 2400 dpi.";
  if (!(spec.fontSize >= 4 && spec.fontSize <= 72)) return "The font size must be between 4 and 72 pt.";
  if (ptToPx(toPt(spec.width, spec.unit), spec.dpi) > MAX_SIDE_PX) {
    return `At ${spec.dpi} dpi this width would be over ${MAX_SIDE_PX} pixels. Lower the resolution or the width.`;
  }
  const pair = (lo: number | null, hi: number | null, axis: string) =>
    lo !== null && hi !== null && !(hi > lo) ? `${axis} max must be greater than ${axis} min.` : null;
  return pair(spec.xMin, spec.xMax, "x") ?? pair(spec.yMin, spec.yMax, "y") ?? pair(spec.zMin, spec.zMax, "Colour");
}
