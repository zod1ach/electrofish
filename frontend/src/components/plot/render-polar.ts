/**
 * Polar renderer.
 *
 * Angular convention: θ = 0° points east (+x) and increases counter-clockwise,
 * matching the backend sampling x = r·cos θ, y = r·sin θ.
 * The radial axis carries the *value* (e.g. |B| in µT), not a distance, so the
 * sampling radius is stated in the card's subtitle instead of being drawn.
 *
 * The title and subtitle are not drawn here (the card header owns them); the
 * radial-axis label sits in the top-left corner, and the legend is the HTML
 * chip row above the plot.
 *
 * d3.lineRadial measures its angle from 12 o'clock, clockwise, so the mapping
 * is a = π/2 − θ.
 *
 * Only the radial extent is view-controlled (`view.rDomain`); θ is never zoomed
 * and there is no pan.
 */

import * as d3 from "d3";
import { buildPolarScales, polarGeom, polarSeriesOf } from "./scales";
import type { LogFloors, PlotGeom } from "./scales";
import { fmtLogTick, fmtTick, logTickValues } from "./ticks";
import {
  ACCENT,
  AXIS_COL,
  BG,
  FONT_MONO,
  FONT_SANS,
  GRID_COL,
  LABEL_COL,
  LABEL_FONT_PX,
  PLOT_BG,
  TICK_COL,
  TICK_FONT_PX,
  isNum,
} from "./theme";
import type { PlotData, ViewState } from "./types";

type Svg = d3.Selection<SVGSVGElement, unknown, null, undefined>;

/** The compass bearing at polar angle θ (0 = east, counter-clockwise): N, E, S, W or degrees. */
export function bearingOf(thetaDeg: number): number {
  return (((90 - thetaDeg) % 360) + 360) % 360;
}

function bearingLabel(thetaDeg: number): string {
  const b = Math.round(bearingOf(thetaDeg));
  return ({ 0: "N", 90: "E", 180: "S", 270: "W" } as Record<number, string>)[b] ?? `${b}°`;
}
type Point = [number, number | null];

export function renderPolar(
  ctx: CanvasRenderingContext2D,
  svg: Svg,
  geom: PlotGeom,
  data: PlotData,
  view: ViewState,
  floors?: LogFloors,
) {
  const { width, height } = geom;

  const seriesList = polarSeriesOf(data);
  if (!seriesList.length) return;

  const { R, cx, cy } = polarGeom(geom);
  const rScale = buildPolarScales(view, R, floors).r;
  const [rLo, rHi] = rScale.domain() as [number, number];

  /* ── Canvas: repaint the rectangular plot area as a disc ─────────────── */
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, width, height);
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.fillStyle = PLOT_BG;
  ctx.fill();

  const gGrid = svg.append("g").attr("class", "polar-grid");

  /* ── Value rings + tick labels along the 90° spoke ───────────────────── */
  const fmtR = view.logR ? fmtLogTick : fmtTick;
  // Fewer rings on a small disc, so the labels on the 90° spoke never stack.
  const ringCount = Math.max(2, Math.min(5, Math.round(R / 36)));
  const ticks = (view.logR ? logTickValues(rScale) : rScale.ticks(ringCount)).filter(
    (t) => t >= rLo - 1e-12 && t <= rHi + 1e-12,
  );
  ticks.forEach((t) => {
    const rr = rScale(t);
    if (rr <= 1 || rr >= R) return;
    gGrid
      .append("circle")
      .attr("cx", cx)
      .attr("cy", cy)
      .attr("r", rr)
      .attr("fill", "none")
      .attr("stroke", GRID_COL)
      .attr("stroke-width", 1);
  });
  gGrid
    .append("circle")
    .attr("cx", cx)
    .attr("cy", cy)
    .attr("r", R)
    .attr("fill", "none")
    .attr("stroke", AXIS_COL)
    .attr("stroke-width", 1);

  /* ── 12 spokes, labelled 0°…330° ─────────────────────────────────────── */
  for (let k = 0; k < 12; k++) {
    const deg = k * 30;
    const a = (deg * Math.PI) / 180;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    gGrid
      .append("line")
      .attr("x1", cx)
      .attr("y1", cy)
      .attr("x2", cx + R * dx)
      .attr("y2", cy - R * dy)
      .attr("stroke", GRID_COL)
      .attr("stroke-width", 1);
    gGrid
      .append("text")
      .attr("x", cx + (R + 15) * dx)
      .attr("y", cy - (R + 15) * dy + 4)
      .attr("text-anchor", Math.abs(dx) < 0.25 ? "middle" : dx > 0 ? "start" : "end")
      .attr("fill", TICK_COL)
      .attr("font-size", `${TICK_FONT_PX}px`)
      .attr("font-family", FONT_MONO)
      .text(data.angle_axis === "bearing" ? bearingLabel(deg) : `${deg}°`);
  }

  // Radial values along the 90° spoke; skip a label that would crowd the
  // previous one (rings closer than one text line).
  let lastY = Infinity;
  ticks.forEach((t) => {
    const rr = rScale(t);
    if (rr < 8 || rr > R - 2) return;
    const y = cy - rr - 3;
    if (Math.abs(lastY - y) < TICK_FONT_PX + 3) return;
    lastY = y;
    gGrid
      .append("text")
      .attr("x", cx + 5)
      .attr("y", y)
      .attr("text-anchor", "start")
      .attr("fill", TICK_COL)
      .attr("paint-order", "stroke")
      .attr("stroke", PLOT_BG)
      .attr("stroke-width", 3)
      .attr("font-size", `${TICK_FONT_PX}px`)
      .attr("font-family", FONT_MONO)
      .text(fmtR(t));
  });

  /* ── Curves ──────────────────────────────────────────────────────────── */
  // Log r drops non-positive radii as gaps, same rule as the lines.
  const definedPt = ([th, v]: Point) =>
    isNum(th) && isNum(v) && (!view.logR || (v as number) > 0);
  const radial = d3
    .lineRadial<Point>()
    .defined(definedPt)
    .angle(([th]) => Math.PI / 2 - (th * Math.PI) / 180)
    .radius(([, v]) => rScale(v as number))
    .curve(d3.curveCatmullRom.alpha(0.5));

  // A zoomed radial extent must not draw outside the rim.
  const discClipId = `polar-clip-${Math.random().toString(36).slice(2)}`;
  svg
    .append("defs")
    .append("clipPath")
    .attr("id", discClipId)
    .append("circle")
    .attr("cx", cx)
    .attr("cy", cy)
    .attr("r", R);

  const gLines = svg
    .append("g")
    .attr("clip-path", `url(#${discClipId})`)
    .append("g")
    .attr("transform", `translate(${cx},${cy})`);

  seriesList.forEach((s, i) => {
    if (view.hiddenSeries.includes(i)) return;
    const pts: Point[] = s.theta.map((th, j) => [th, s.r[j] ?? null]);
    // A sampling that covers a whole turn without repeating 0° (the circle
    // slice) is closed by repeating the first point at θ + 360.
    if (pts.length > 2) {
      const step = (pts[pts.length - 1][0] - pts[0][0]) / (pts.length - 1);
      const sweep = pts[pts.length - 1][0] - pts[0][0] + step;
      if (
        Math.abs(sweep - 360) < Math.abs(step) * 0.5 + 1e-6 &&
        isNum(pts[0][1]) &&
        isNum(pts[pts.length - 1][1])
      ) {
        pts.push([pts[0][0] + 360, pts[0][1]]);
      }
    }
    const d = radial(pts);
    if (!d) return;
    const color = s.color || ACCENT;
    gLines
      .append("path")
      .attr("d", d)
      .attr("fill", seriesList.length === 1 ? color : "none")
      .attr("fill-opacity", seriesList.length === 1 ? 0.1 : 0)
      .attr("stroke", color)
      .attr("stroke-width", seriesList.length === 1 ? 2 : 1.75)
      .attr("stroke-linecap", "round")
      .attr("stroke-linejoin", "round");

    if (view.markers && pts.length <= 2000) {
      pts.forEach(([th, v]) => {
        if (!definedPt([th, v])) return;
        const a = (th * Math.PI) / 180;
        const rr = rScale(v as number);
        gLines
          .append("circle")
          .attr("cx", rr * Math.cos(a))
          .attr("cy", -rr * Math.sin(a))
          .attr("r", 2)
          .attr("fill", color);
      });
    }
  });

  /* ── Radial-axis label, top-left ────────────────────────────────────── */
  const rlabel = data.rlabel ?? data.ylabel;
  if (rlabel) {
    svg
      .append("text")
      .attr("x", geom.left + 4)
      .attr("y", geom.top + LABEL_FONT_PX + 2)
      .attr("text-anchor", "start")
      .attr("fill", LABEL_COL)
      .attr("font-size", `${LABEL_FONT_PX}px`)
      .attr("font-family", FONT_SANS)
      .text(rlabel);
  }
}
