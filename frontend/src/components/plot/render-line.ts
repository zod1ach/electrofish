/**
 * Line / multi-line renderer.
 *
 * The scales come from the view state (identical to the data extent at the
 * default view, since `dataExtents` adds a 6 % y padding) and the
 * curves are clipped to the plot frame so a zoomed view cannot spill into the
 * margins.
 *
 * The grid is drawn in the SVG (crisp at any device pixel ratio and in the 2×
 * PNG export) and the legend is an HTML chip row above the plot
 * (`legend.tsx`), not text inside the plot area.
 */

import * as d3 from "d3";
import { drawAxes, drawGrid } from "./axes";
import type { PlotLayout } from "./layout";
import { lineSeriesOf } from "./scales";
import { FONT_SANS, GRID_COL, TOKENS, isNum } from "./theme";
import type { PlotData, ViewState } from "./types";

type Svg = d3.Selection<SVGSVGElement, unknown, null, undefined>;

/** One plotted point; a null value is a gap, not a zero. */
export type Point = [number, number | null];

/** `series[i]` as drawable points. */
export function seriesPoints(s: { x: number[]; y: (number | null)[] }): Point[] {
  return s.x.map((xi, i) => [xi, s.y[i] ?? null] as Point);
}

export function renderLine(
  svg: Svg,
  layout: PlotLayout,
  data: PlotData,
  view: ViewState,
  clipId: string,
) {
  const seriesList = lineSeriesOf(data);
  if (!seriesList.length) return;

  const { geom, scales } = layout;
  const { left, top } = geom;
  const xScale = scales.x;
  const yScale = scales.y;
  // On a log y axis the area fill has to start at the bottom of the *scale*,
  // which is the clamped positive floor rather than `view.yDomain[0]`.
  const yBottom = scales.logY ? (yScale.domain() as number[])[0] : view.yDomain[0];

  drawGrid(svg, geom, scales, layout.xTicks, layout.yTicks, GRID_COL);

  /* ── Lines + area fills ──────────────────────────────────────────────── */
  const curveFn = d3.curveCatmullRom.alpha(0.5);
  // `.defined()` breaks the path wherever a value is null (e.g. inside the
  // cable) and, on a log axis, wherever a value is ≤ 0: those are rendered
  // as gaps rather than clamped onto the floor.
  const defined = ([x, y]: Point) =>
    isNum(x) &&
    isNum(y) &&
    (!scales.logX || x > 0) &&
    (!scales.logY || (y as number) > 0);
  const lineFn = d3
    .line<Point>()
    .defined(defined)
    .x(([x]) => left + xScale(x))
    .y(([, y]) => top + yScale(y as number))
    .curve(curveFn);

  const gLines = svg.append("g").attr("clip-path", `url(#${clipId})`);
  const single = seriesList.length === 1;

  /* Detail curves are drawn first, thinner and dashed, so a main curve they
     coincide with stays on top and in view. */
  const drawOrder = seriesList
    .map((_, i) => i)
    .sort((a, b) => Number(!!seriesList[b].detail) - Number(!!seriesList[a].detail));
  drawOrder.forEach((i) => {
    const s = seriesList[i];
    if (view.hiddenSeries.includes(i)) return;
    const pts = seriesPoints(s);

    // Soft area under a single series
    if (single) {
      const areaFn = d3
        .area<Point>()
        .defined(defined)
        .x(([x]) => left + xScale(x))
        .y0(top + yScale(yBottom))
        .y1(([, y]) => top + yScale(y as number))
        .curve(curveFn);
      gLines
        .append("path")
        .datum(pts)
        .attr("d", areaFn)
        .attr("fill", s.color)
        .attr("fill-opacity", 0.1)
        .attr("stroke", "none");
    }

    gLines
      .append("path")
      .datum(pts)
      .attr("d", lineFn)
      .attr("fill", "none")
      .attr("stroke", s.color)
      .attr("stroke-width", single ? 2 : s.detail ? 1.25 : 1.75)
      .attr("stroke-dasharray", s.detail ? "5 4" : null)
      .attr("stroke-linecap", "round")
      .attr("stroke-linejoin", "round");

    // Sample markers (toolbar toggle; auto-hidden on dense series)
    if (view.markers && pts.length <= 2000) {
      const gDots = gLines.append("g");
      pts.forEach(([x, y]) => {
        if (!defined([x, y])) return;
        gDots
          .append("circle")
          .attr("cx", left + xScale(x))
          .attr("cy", top + yScale(y as number))
          .attr("r", 2.25)
          .attr("fill", s.color);
      });
    }
  });

  /* ── Reference levels: `hline` shapes at a value of the y quantity ─────── */
  const levels = (data.shapes ?? []).filter((s) => s.type === "hline");
  if (levels.length) {
    const gLevels = svg.append("g").attr("class", "hlines").attr("clip-path", `url(#${clipId})`);
    levels.forEach((s) => {
      if (s.type !== "hline" || !Number.isFinite(s.y) || (scales.logY && s.y <= 0)) return;
      const py = top + yScale(s.y);
      gLevels
        .append("line")
        .attr("x1", left)
        .attr("x2", left + geom.plotW)
        .attr("y1", py)
        .attr("y2", py)
        .attr("stroke", TOKENS.caution)
        .attr("stroke-width", 1.25)
        .attr("stroke-dasharray", "6 4");
      if (s.label) {
        gLevels
          .append("text")
          .attr("x", left + 8)
          .attr("y", py - 6)
          .attr("fill", TOKENS.caution)
          .attr("font-size", "11px")
          .attr("font-family", FONT_SANS)
          .text(s.label);
      }
    });
  }

  drawAxes(svg, geom, scales, layout.xTicks, layout.yTicks, data);
}
