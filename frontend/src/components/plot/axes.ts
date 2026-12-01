/**
 * Shared axis, grid and colour-bar drawing for the cartesian renderers.
 *
 * The plot title is not drawn here — the card header owns it — and the tick
 * sets come from `layout.ts`, so the grid, the axes and the margin
 * measurement all agree on the same values and nothing collides.
 */

import * as d3 from "d3";
import type { ColorSettings } from "./color";
import { colorbarScale, colorbarStops } from "./color";
import { CB, TICK_PAD, TICK_SIZE, X_TITLE_DY, colorbarGeom } from "./layout";
import type { CartesianScales, PlotGeom } from "./scales";
import type { Ticks } from "./ticks";
import { widestLabel } from "./ticks";
import {
  AXIS_COL,
  FONT_MONO,
  FONT_SANS,
  LABEL_COL,
  LABEL_FONT_PX,
  TICK_COL,
  TICK_FONT_PX,
} from "./theme";
import type { PlotData } from "./types";


type Svg = d3.Selection<SVGSVGElement, unknown, null, undefined>;
type G = d3.Selection<SVGGElement, unknown, null, undefined>;

/** Snap a coordinate to the pixel grid so 1 px strokes stay crisp. */
const crisp = (v: number) => Math.round(v) + 0.5;

function styleAxis(g: G) {
  g.select(".domain").remove();
  g.selectAll(".tick line").attr("stroke", AXIS_COL).attr("shape-rendering", "crispEdges");
  g.selectAll(".tick text")
    .attr("fill", TICK_COL)
    .attr("font-size", `${TICK_FONT_PX}px`)
    .attr("font-family", FONT_MONO);
}

/** Labels by index: the layout already formatted them with one precision. */
const labelAt = (t: Ticks) => (_: d3.NumberValue, i: number) => t.labels[i] ?? "";

/** Grid lines at the tick positions, inside the frame only. */
export function drawGrid(
  svg: Svg,
  geom: PlotGeom,
  scales: CartesianScales,
  xTicks: Ticks | null,
  yTicks: Ticks | null,
  color: string,
) {
  const { left, top, plotW, plotH } = geom;
  const g = svg.append("g").attr("class", "grid").attr("shape-rendering", "crispEdges");
  for (const v of xTicks?.values ?? []) {
    const px = scales.x(v);
    if (!(px > 0.5 && px < plotW - 0.5)) continue;
    const x = crisp(left + px);
    g.append("line")
      .attr("x1", x)
      .attr("x2", x)
      .attr("y1", top)
      .attr("y2", top + plotH)
      .attr("stroke", color);
  }
  for (const v of yTicks?.values ?? []) {
    const py = scales.y(v);
    if (!(py > 0.5 && py < plotH - 0.5)) continue;
    const y = crisp(top + py);
    g.append("line")
      .attr("x1", left)
      .attr("x2", left + plotW)
      .attr("y1", y)
      .attr("y2", y)
      .attr("stroke", color);
  }
}

export function drawAxes(
  svg: Svg,
  geom: PlotGeom,
  scales: CartesianScales,
  xTicks: Ticks | null,
  yTicks: Ticks | null,
  data: PlotData,
) {
  const { left, top, plotW, plotH } = geom;

  /* Bottom x axis */
  if (xTicks) {
    svg
      .append("g")
      .attr("transform", `translate(${left},${top + plotH})`)
      .call(
        d3
          .axisBottom(scales.x)
          .tickValues(xTicks.values)
          .tickFormat(labelAt(xTicks))
          .tickSize(TICK_SIZE)
          .tickSizeOuter(0)
          .tickPadding(TICK_PAD),
      )
      .call(styleAxis);
  }

  /* Left y axis */
  if (yTicks) {
    svg
      .append("g")
      .attr("transform", `translate(${left},${top})`)
      .call(
        d3
          .axisLeft(scales.y)
          .tickValues(yTicks.values)
          .tickFormat(labelAt(yTicks))
          .tickSize(TICK_SIZE)
          .tickSizeOuter(0)
          .tickPadding(TICK_PAD),
      )
      .call(styleAxis);
  }

  /* Frame */
  svg
    .append("rect")
    .attr("x", crisp(left) - 1)
    .attr("y", crisp(top) - 1)
    .attr("width", Math.round(plotW) + 1)
    .attr("height", Math.round(plotH) + 1)
    .attr("fill", "none")
    .attr("stroke", AXIS_COL)
    .attr("shape-rendering", "crispEdges");

  /* x axis title */
  if (data.xlabel) {
    svg
      .append("text")
      .attr("x", left + plotW / 2)
      .attr("y", top + plotH + X_TITLE_DY)
      .attr("text-anchor", "middle")
      .attr("fill", LABEL_COL)
      .attr("font-size", `${LABEL_FONT_PX}px`)
      .attr("font-family", FONT_SANS)
      .text(data.xlabel);
  }

  /* y axis title — just outside the widest tick label */
  if (data.ylabel) {
    const labelsW = yTicks ? widestLabel(yTicks) : 0;
    const x = left - TICK_SIZE - TICK_PAD - labelsW - 10 - LABEL_FONT_PX / 2;
    svg
      .append("text")
      .attr("transform", `translate(${Math.max(LABEL_FONT_PX / 2 + 2, x)},${top + plotH / 2}) rotate(-90)`)
      .attr("text-anchor", "middle")
      .attr("dominant-baseline", "central")
      .attr("fill", LABEL_COL)
      .attr("font-size", `${LABEL_FONT_PX}px`)
      .attr("font-family", FONT_SANS)
      .text(data.ylabel);
  }
}

/** Slim colour bar: 10 px wide, 4–6 ticks, rotated title. */
export function drawColorbar(
  svg: Svg,
  geom: PlotGeom,
  settings: ColorSettings,
  label: string,
  ticks: Ticks | null,
) {
  const cb = colorbarGeom(geom);

  /* Gradient definition */
  const gradId = `cb-${Math.random().toString(36).slice(2)}`;
  const grad = svg
    .append("defs")
    .append("linearGradient")
    .attr("id", gradId)
    .attr("x1", "0")
    .attr("y1", "1")
    .attr("x2", "0")
    .attr("y2", "0");
  for (const stop of colorbarStops(settings)) {
    grad
      .append("stop")
      .attr("offset", `${(stop.offset * 100).toFixed(2)}%`)
      .attr("stop-color", stop.color);
  }

  svg
    .append("rect")
    .attr("x", cb.left)
    .attr("y", cb.top)
    .attr("width", cb.width)
    .attr("height", cb.height)
    .attr("rx", 1)
    .attr("fill", `url(#${gradId})`);

  /* Ticks — decades when log colour is on */
  const scale = colorbarScale(settings, cb.height);
  if (ticks) {
    svg
      .append("g")
      .attr("transform", `translate(${cb.left + cb.width},${cb.top})`)
      .call(
        d3
          .axisRight(scale)
          .tickValues(ticks.values)
          .tickFormat(labelAt(ticks))
          .tickSize(TICK_SIZE)
          .tickSizeOuter(0)
          .tickPadding(TICK_PAD),
      )
      .call(styleAxis);
  }

  /* Title, rotated, right of the tick labels */
  if (label) {
    const x =
      cb.left + cb.width + TICK_SIZE + TICK_PAD + (ticks ? widestLabel(ticks) : 0) + CB.labelGap + LABEL_FONT_PX / 2;
    svg
      .append("text")
      .attr("transform", `translate(${x},${cb.top + cb.height / 2}) rotate(-90)`)
      .attr("text-anchor", "middle")
      .attr("dominant-baseline", "central")
      .attr("fill", LABEL_COL)
      .attr("font-size", `${LABEL_FONT_PX}px`)
      .attr("font-family", FONT_SANS)
      .text(label);
  }

  return { ...cb, scale };
}
