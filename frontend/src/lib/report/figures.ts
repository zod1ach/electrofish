/**
 * The run report's figures: each plot drawn by the figure editor's renderer
 * (`render-figure.ts`) on an offscreen canvas, on a white page, and embedded
 * as a PNG data URI.
 *
 * `reportFigureSpec` (pure) decides how a plot is set on an A4 page: maps a
 * text width wide and as tall as drawing them to scale needs, line plots at
 * 3:2, polar plots square. The title and subtitle are left off the image —
 * the report prints them as the caption.
 */

import type { PlotData } from "@/components/plot/types";
import { TWO_SIDED } from "@/components/plot/theme";
import { renderFigure } from "@/components/plot/figure/render-figure";
import { MM_PER_IN, PT_PER_IN, defaultFigureSpec, specProblem, type FigureSpec } from "@/lib/figure/spec";
import type { RunPlots } from "@/types/runs";
import type { ReportImage } from "./html";

/** Resolutions the report offers. */
export const REPORT_DPI = [150, 200] as const;
export type ReportDpi = (typeof REPORT_DPI)[number];

/** Widths on the page, mm (the text width of A4 with the report's margins is 180 mm). */
export const REPORT_WIDTH_MM = { map: 150, line: 150, polar: 100, pair: 85 } as const;

/** The figure spec for one plot of a report. `pair`: one half of a side-by-side figure. */
export function reportFigureSpec(plot: PlotData, dpi: number, pair = false): FigureSpec {
  const base = defaultFigureSpec(plot);
  const polar = plot.type === "polar";
  const map = plot.type === "heatmap";
  const width = pair ? REPORT_WIDTH_MM.pair : map ? REPORT_WIDTH_MM.map : polar ? REPORT_WIDTH_MM.polar : REPORT_WIDTH_MM.line;
  return {
    ...base,
    unit: "mm",
    width,
    aspect: map ? "auto" : polar ? "1:1" : "3:2",
    dpi,
    theme: "paper",
    fontSize: pair ? 7 : 8,
    showTitle: false,
    showSubtitle: false,
  };
}

/** The run's colour scale on its maps, as the Plots tab applies it (two-sided palettes keep theirs). */
export function withRunColourScale(plots: RunPlots, colorscale: unknown): RunPlots {
  if (typeof colorscale !== "string" || !colorscale) return plots;
  const out: RunPlots = {};
  for (const [key, plot] of Object.entries(plots)) {
    out[key] =
      plot.type !== "heatmap" || (plot.colorscale && TWO_SIDED.has(plot.colorscale)) ? plot : { ...plot, colorscale };
  }
  return out;
}

const ptToMm = (pt: number) => (pt / PT_PER_IN) * MM_PER_IN;

/** Draw `plot` for the report. Throws with a readable reason when it cannot. */
export function drawReportFigure(plot: PlotData, dpi: number, alt: string, pair = false): ReportImage {
  const spec = reportFigureSpec(plot, dpi, pair);
  const problem = specProblem(spec);
  if (problem) throw new Error(problem);
  const { canvas, layout } = renderFigure(plot, spec, dpi);
  const src = canvas.toDataURL("image/png");
  if (!src.startsWith("data:image/png")) throw new Error("The image could not be encoded.");
  // Let the browser free the canvas memory now rather than at the next collection.
  canvas.width = 0;
  canvas.height = 0;
  return { src, widthMm: ptToMm(layout.width), heightMm: ptToMm(layout.height), alt };
}

/** Wait for the fonts, so figure text is measured in the face it is drawn in. */
export async function fontsReady(): Promise<void> {
  if (typeof document === "undefined" || !document.fonts) return;
  await document.fonts.ready.catch(() => undefined);
}

/** A pause that lets the page paint the progress between two figures. */
export function nextFrame(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
