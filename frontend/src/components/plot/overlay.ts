/**
 * The interaction overlay: hover readouts and the marks that go with them.
 *
 * Two halves:
 *  - `computeHover` — pure: pointer pixels → data units → the readout rows and
 *    guide geometry. Uses `sampleBilinear` / `splitLabel` from
 *    `lib/plot-ops.ts`, never its own copies.
 *  - `drawOverlay` — paints the crosshair, guide, dots, axis badges and the
 *    box-zoom rectangle into the **overlay SVG only**. It never touches the
 *    canvas, which is what keeps hover off the redraw path.
 *
 * `pins` and `measure` are drawn into groups of their own in the same layer.
 */

import * as d3 from "d3";
import { sampleBilinear } from "@/lib/plot-ops";
import { colorSettings, colorbarScale } from "./color";
import { axisName, fmtReadout, splitLabel, withUnit } from "./format";
import { colorbarGeom } from "./layout";
import { bearingOf } from "./render-polar";
import type { CartesianScales, LogFloors, PlotGeom } from "./scales";
import { buildPolarScales, lineSeriesOf, polarGeom, polarSeriesOf, toPixel } from "./scales";
import { ACCENT, BADGE_BG, FONT_MONO, HAIR_COL, TOKENS, isNum } from "./theme";
import type { HoverState, Measurement, PlotData, PlotGuide, Pin, ReadoutRow, ViewState } from "./types";

const MONO = FONT_MONO;
/** Width of one 11 px Plex Mono glyph, for sizing the label plates. */
const CHAR_W = 6.6;

function inPlot(geom: PlotGeom, px: number, py: number): boolean {
  return (
    px >= geom.left &&
    px <= geom.left + geom.plotW &&
    py >= geom.top &&
    py <= geom.top + geom.plotH
  );
}

/** Index of the sample in `xs` nearest to `x` (ascending or not). */
function nearestIndex(xs: number[], x: number): number {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < xs.length; i++) {
    const d = Math.abs(xs[i] - x);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/* ── Hover computation ──────────────────────────────────────────────────── */

export function computeHover(
  data: PlotData,
  view: ViewState,
  geom: PlotGeom,
  scales: CartesianScales,
  px: number,
  py: number,
  floors?: LogFloors,
): HoverState | null {
  if (data.type === "polar") return polarHover(data, view, geom, px, py, floors);
  if (!inPlot(geom, px, py)) return null;
  if (data.type === "heatmap") return heatmapHover(data, geom, scales, px, py);
  return lineHover(data, view, geom, scales, px, py);
}

function heatmapHover(
  data: PlotData,
  geom: PlotGeom,
  scales: CartesianScales,
  px: number,
  py: number,
): HoverState {
  const x = scales.x.invert(px - geom.left);
  const y = scales.y.invert(py - geom.top);
  const xl = splitLabel(data.xlabel);
  const yl = splitLabel(data.ylabel);
  const zl = splitLabel(data.zlabel);
  const value = sampleBilinear(data, x, y);

  const rows: ReadoutRow[] = [
    { label: xl.name || "x", value: withUnit(x, xl.unit) },
    { label: yl.name || "y", value: withUnit(y, yl.unit) },
    { label: zl.name || "value", value: withUnit(value, zl.unit) },
  ];

  return {
    px,
    py,
    x,
    y,
    rows,
    guide: { kind: "crosshair", px, py },
    xBadge: fmtReadout(x),
    yBadge: fmtReadout(y),
    zValue: value,
  };
}

function lineHover(
  data: PlotData,
  view: ViewState,
  geom: PlotGeom,
  scales: CartesianScales,
  px: number,
  py: number,
): HoverState | null {
  const list = lineSeriesOf(data);
  if (!list.length) return null;

  const cursorX = scales.x.invert(px - geom.left);
  const cursorY = scales.y.invert(py - geom.top);

  const hits: { index: number; x: number; y: number; color: string; label: string }[] = [];
  list.forEach((s, i) => {
    if (view.hiddenSeries.includes(i)) return;
    const j = nearestIndex(s.x, cursorX);
    if (j < 0) return;
    const value = s.y[j];
    if (!isNum(value) || !isNum(s.x[j])) return;
    hits.push({ index: i, x: s.x[j], y: value, color: s.color || ACCENT, label: s.label });
  });
  if (!hits.length) return null;

  // The guide sits on the sample nearest the cursor across all visible series.
  const guideX = hits.reduce(
    (best, h) => (Math.abs(h.x - cursorX) < Math.abs(best - cursorX) ? h.x : best),
    hits[0].x,
  );
  const guidePx = geom.left + scales.x(guideX);

  const xl = splitLabel(data.xlabel);
  const yl = splitLabel(data.ylabel);

  // Every visible series, in legend order; the readout strip decides how
  // many it has room for (four, then "+N").
  const rows: ReadoutRow[] = [
    { label: xl.name || "x", value: withUnit(guideX, xl.unit) },
    ...hits.map((h) => ({
      label: h.label || axisName(data.ylabel, "y"),
      value: withUnit(h.y, yl.unit),
      color: h.color,
    })),
  ];

  return {
    px,
    py,
    x: guideX,
    y: cursorY,
    rows,
    guide: {
      kind: "vline",
      px: guidePx,
      dots: hits.map((h) => ({
        px: geom.left + scales.x(h.x),
        py: geom.top + scales.y(h.y),
        color: h.color,
      })),
    },
    xBadge: fmtReadout(guideX),
  };
}

function polarHover(
  data: PlotData,
  view: ViewState,
  geom: PlotGeom,
  px: number,
  py: number,
  floors?: LogFloors,
): HoverState | null {
  const list = polarSeriesOf(data);
  if (!list.length) return null;

  const { R, cx, cy } = polarGeom(geom);
  const dx = px - cx;
  const dy = cy - py; // screen y grows downward
  const dist = Math.hypot(dx, dy);
  if (dist > R + 18) return null;

  let theta = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (theta < 0) theta += 360;

  const visible = list.map((s, i) => ({ s, i })).filter(({ i }) => !view.hiddenSeries.includes(i));
  if (!visible.length) return null;

  const rScale = buildPolarScales(view, R, floors).r;
  const tl = splitLabel(data.rlabel ?? data.ylabel);

  const rows: ReadoutRow[] = [
    data.angle_axis === "bearing"
      ? { label: "Bearing", value: `${fmtReadout(bearingOf(theta))} °` }
      : { label: "θ", value: `${fmtReadout(theta)} °` },
  ];
  let mark: { theta: number; value: number } | null = null;

  for (const { s } of visible) {
    // θ wraps, so the nearest sample is measured on the circle.
    let best = -1;
    let bestD = Infinity;
    for (let j = 0; j < s.theta.length; j++) {
      const d = Math.abs((((s.theta[j] - theta) % 360) + 540) % 360 - 180);
      if (d < bestD) {
        bestD = d;
        best = j;
      }
    }
    if (best < 0) continue;
    const value = s.r[best];
    if (!isNum(value)) continue;
    if (!mark) mark = { theta: s.theta[best], value };
    rows.push({
      label: s.label || tl.name || "value",
      value: withUnit(value, tl.unit),
      color: s.color || ACCENT,
    });
  }

  if (!mark) return null;

  const a = (mark.theta * Math.PI) / 180;
  const rr = rScale(mark.value);
  // A log radial axis has nowhere to put a value ≤ 0.
  if (!Number.isFinite(rr)) return null;
  const mx = cx + rr * Math.cos(a);
  const my = cy - rr * Math.sin(a);

  return {
    px,
    py,
    // Polar "data units" are (θ in degrees, radial value): that is what a probe
    // click stores and what `pointPixel` reads back.
    x: theta,
    y: mark.value,
    rows,
    guide: { kind: "spoke", px: mx, py: my, cx, cy },
  };
}

/* ── Probes and measurement ─────────────────────────────────────────────── */

/** Where a probe click lands and what its label says. */
export interface ProbeResult {
  x: number;
  y: number;
  /** The value part of the pin label; the `#n` prefix is added when drawing. */
  label: string;
}

/**
 * Turn a click in data units into a pin.
 *
 * Heatmap pins sit exactly where the pointer was and carry the interpolated
 * value; line and polar pins snap to the nearest sample of the nearest visible
 * series, so a pin can never claim a value between two samples.
 */
export function probePoint(
  data: PlotData,
  view: ViewState,
  x: number,
  y: number,
): ProbeResult | null {
  if (data.type === "heatmap") {
    const value = sampleBilinear(data, x, y);
    const zl = splitLabel(data.zlabel);
    return { x, y, label: withUnit(value, zl.unit) };
  }

  if (data.type === "polar") {
    const hit = nearestPolarSample(data, view, x);
    if (!hit) return null;
    const tl = splitLabel(data.rlabel ?? data.ylabel);
    return {
      x: hit.theta,
      y: hit.value,
      label: `${fmtReadout(hit.theta)}°, ${withUnit(hit.value, tl.unit)}`,
    };
  }

  const list = lineSeriesOf(data);
  let best: { x: number; y: number } | null = null;
  let bestD = Infinity;
  list.forEach((s, i) => {
    if (view.hiddenSeries.includes(i)) return;
    const j = nearestIndex(s.x, x);
    if (j < 0) return;
    const value = s.y[j];
    if (!isNum(value) || !isNum(s.x[j])) return;
    const d = Math.abs(s.x[j] - x);
    if (d < bestD) {
      bestD = d;
      best = { x: s.x[j], y: value };
    }
  });
  if (!best) return null;
  const point = best as { x: number; y: number };
  return {
    x: point.x,
    y: point.y,
    label: `(${fmtReadout(point.x)}, ${fmtReadout(point.y)})`,
  };
}

/** Nearest θ sample across the visible polar series, measured on the circle. */
function nearestPolarSample(
  data: PlotData,
  view: ViewState,
  theta: number,
): { theta: number; value: number } | null {
  let out: { theta: number; value: number } | null = null;
  let bestD = Infinity;
  polarSeriesOf(data).forEach((s, i) => {
    if (view.hiddenSeries.includes(i)) return;
    for (let j = 0; j < s.theta.length; j++) {
      const value = s.r[j];
      if (!isNum(value) || !isNum(s.theta[j])) continue;
      const d = Math.abs(((((s.theta[j] - theta) % 360) + 540) % 360) - 180);
      if (d < bestD) {
        bestD = d;
        out = { theta: s.theta[j], value };
      }
    }
  });
  return out;
}

/** Container pixel for a pin / measurement point, whatever the plot type. */
function pointPixel(
  data: PlotData,
  view: ViewState,
  geom: PlotGeom,
  scales: CartesianScales,
  floors: LogFloors | undefined,
  x: number,
  y: number,
): { px: number; py: number } | null {
  if (data.type === "polar") {
    const { R, cx, cy } = polarGeom(geom);
    const rScale = buildPolarScales(view, R, floors).r;
    if (view.logR && y <= 0) return null;
    const rr = rScale(y);
    if (!Number.isFinite(rr) || rr < 0 || rr > R) return null;
    const a = (x * Math.PI) / 180;
    return { px: cx + rr * Math.cos(a), py: cy - rr * Math.sin(a) };
  }
  if (scales.logX && x <= 0) return null;
  if (scales.logY && y <= 0) return null;
  const p = toPixel(geom, scales, x, y);
  if (!Number.isFinite(p.px) || !Number.isFinite(p.py)) return null;
  return p;
}

/** Hit radius for right-clicking a pin away. */
export const PIN_HIT_PX = 12;

/** Screen positions of the current pins — used by the right-click hit test. */
export function pinPixels(
  data: PlotData,
  view: ViewState,
  geom: PlotGeom,
  scales: CartesianScales,
  floors?: LogFloors,
): { pin: Pin; px: number; py: number }[] {
  const out: { pin: Pin; px: number; py: number }[] = [];
  for (const pin of view.pins) {
    const p = pointPixel(data, view, geom, scales, floors, pin.x, pin.y);
    if (p) out.push({ pin, ...p });
  }
  return out;
}

/** The measurement readout rows. */
export function measureRows(
  data: PlotData,
  a: { x: number; y: number },
  b: { x: number; y: number },
): string[] {
  if (data.type === "polar") {
    const tl = splitLabel(data.rlabel ?? data.ylabel);
    let dth = b.x - a.x;
    while (dth > 180) dth -= 360;
    while (dth < -180) dth += 360;
    return [`Δθ ${fmtReadout(dth)} °`, `Δ ${withUnit(b.y - a.y, tl.unit)}`];
  }

  const xl = splitLabel(data.xlabel);
  const yl = splitLabel(data.ylabel);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const rows = [`Δx ${withUnit(dx, xl.unit)}`, `Δy ${withUnit(dy, yl.unit)}`];

  // |d| is only meaningful when both axes share a unit (both metres here).
  const sameUnit = xl.unit && xl.unit === yl.unit;
  rows.push(`|d| ${withUnit(Math.hypot(dx, dy), sameUnit ? xl.unit : "")}`);

  if (data.type === "heatmap") {
    const za = sampleBilinear(data, a.x, a.y);
    const zb = sampleBilinear(data, b.x, b.y);
    const zl = splitLabel(data.zlabel);
    const name = zl.name || "z";
    rows.push(
      isNum(za) && isNum(zb) ? `Δ${name} ${withUnit(zb - za, zl.unit)}` : `Δ${name} —`,
    );
  }
  return rows;
}

/**
 * The measurement in one line for the readout strip, or null while
 * no complete segment exists. Heatmaps lead with the distance and the value
 * difference; lines with Δx / Δy; polar with Δθ and the radial difference.
 */
export function measureSummary(data: PlotData, m: Measurement | null): string | null {
  if (!m || !m.b) return null;
  const rows = measureRows(data, m.a, m.b);
  if (data.type === "heatmap") {
    const dist = rows.find((r) => r.startsWith("|d|"));
    const dz = rows[rows.length - 1];
    return [dist ? dist.replace("|d|", "Δ") : rows[0], dz].join("   ");
  }
  return rows.slice(0, 2).join("   ");
}

/** The single most useful row, drawn next to the segment on the plot. */
function measureHeadline(
  data: PlotData,
  a: { x: number; y: number },
  b: { x: number; y: number },
): string {
  const rows = measureRows(data, a, b);
  if (data.type === "heatmap") {
    const xl = splitLabel(data.xlabel);
    const yl = splitLabel(data.ylabel);
    const sameUnit = xl.unit && xl.unit === yl.unit;
    const dist = rows.find((r) => r.startsWith("|d|"));
    return sameUnit && dist ? dist.replace("|d|", "Δ") : rows[0];
  }
  return rows[1] ?? rows[0];
}

/* ── Overlay drawing ────────────────────────────────────────────────────── */

export interface OverlayInput {
  data: PlotData;
  geom: PlotGeom;
  scales: CartesianScales;
  view: ViewState;
  hover: HoverState | null;
  /** Polar plots have no cartesian crosshair or badges. */
  isPolar: boolean;
  floors?: LogFloors;
  /** A position chosen outside the plot (the route explorer's), drawn as a vertical line. */
  cursorX?: number | null;
  /** A pinned position, drawn as a dashed line with its label at the top. */
  markX?: { x: number; label: string } | null;
  /** Where a slice being set up will sample, in lime. */
  guide?: PlotGuide | null;
}

/** A slice's path across a map: lime over a dark halo, so it reads on any colour. */
function drawGuide(
  g: d3.Selection<SVGGElement, unknown, null, undefined>,
  { geom, scales, isPolar, guide }: OverlayInput,
) {
  if (isPolar || !guide) return;
  g.style("pointer-events", "none");
  const px = (x: number) => geom.left + scales.x(x);
  const py = (y: number) => geom.top + scales.y(y);
  const clip = `guide-clip-${Math.round(geom.left)}-${Math.round(geom.top)}`;
  g.append("clipPath")
    .attr("id", clip)
    .append("rect")
    .attr("x", geom.left)
    .attr("y", geom.top)
    .attr("width", geom.plotW)
    .attr("height", geom.plotH);
  const layer = g.append("g").attr("clip-path", `url(#${clip})`).attr("fill", "none");
  const halo = "rgba(10,14,16,0.75)";
  const paint = (color: string, width: number) => {
    if (guide.kind === "hline" && isNum(guide.y)) {
      layer.append("line").attr("x1", geom.left).attr("x2", geom.left + geom.plotW).attr("y1", py(guide.y)).attr("y2", py(guide.y))
        .attr("stroke", color).attr("stroke-width", width);
    } else if (guide.kind === "vline" && isNum(guide.x)) {
      layer.append("line").attr("x1", px(guide.x)).attr("x2", px(guide.x)).attr("y1", geom.top).attr("y2", geom.top + geom.plotH)
        .attr("stroke", color).attr("stroke-width", width);
    } else if (guide.kind === "segment") {
      layer.append("line").attr("x1", px(guide.x0)).attr("y1", py(guide.y0)).attr("x2", px(guide.x1)).attr("y2", py(guide.y1))
        .attr("stroke", color).attr("stroke-width", width).attr("stroke-linecap", "round");
    } else if (guide.kind === "circle" && guide.r > 0) {
      layer.append("ellipse")
        .attr("cx", px(guide.cx))
        .attr("cy", py(guide.cy))
        .attr("rx", Math.abs(px(guide.cx + guide.r) - px(guide.cx)))
        .attr("ry", Math.abs(py(guide.cy + guide.r) - py(guide.cy)))
        .attr("stroke", color).attr("stroke-width", width);
    }
  };
  paint(halo, 5);
  paint(ACCENT, 2);
  // The ends of a ray or a drawn line.
  if (guide.kind === "segment") {
    for (const [x, y] of [
      [guide.x0, guide.y0],
      [guide.x1, guide.y1],
    ]) {
      layer.append("circle").attr("cx", px(x)).attr("cy", py(y)).attr("r", 3.5)
        .attr("fill", ACCENT).attr("stroke", halo).attr("stroke-width", 1.5);
    }
  }
}

/**
 * Repaint the overlay SVG. Cheap enough to rebuild wholesale on every pointer
 * move: a handful of nodes, and nothing here touches the canvas.
 */
/** The chosen position: a lime line across the plot with a small marker on top. */
function drawCursor(
  g: d3.Selection<SVGGElement, unknown, null, undefined>,
  { geom, scales, view, isPolar, cursorX }: OverlayInput,
) {
  if (isPolar || !isNum(cursorX)) return;
  const [d0, d1] = view.xDomain;
  if (cursorX < Math.min(d0, d1) || cursorX > Math.max(d0, d1)) return;
  const px = geom.left + scales.x(cursorX);
  if (!Number.isFinite(px)) return;
  g.style("pointer-events", "none");
  g.append("line")
    .attr("x1", px)
    .attr("x2", px)
    .attr("y1", geom.top)
    .attr("y2", geom.top + geom.plotH)
    .attr("stroke", ACCENT)
    .attr("stroke-width", 1.5);
  g.append("path")
    .attr("d", `M${px - 5},${geom.top} L${px + 5},${geom.top} L${px},${geom.top + 6} Z`)
    .attr("fill", ACCENT);
}

/** The pinned position: a dashed ink line across the plot with its label in a badge on top. */
function drawMark(
  g: d3.Selection<SVGGElement, unknown, null, undefined>,
  { geom, scales, view, isPolar, markX }: OverlayInput,
) {
  if (isPolar || !markX || !isNum(markX.x)) return;
  const [d0, d1] = view.xDomain;
  if (markX.x < Math.min(d0, d1) || markX.x > Math.max(d0, d1)) return;
  const px = geom.left + scales.x(markX.x);
  if (!Number.isFinite(px)) return;
  g.style("pointer-events", "none");
  g.append("line")
    .attr("x1", px)
    .attr("x2", px)
    .attr("y1", geom.top)
    .attr("y2", geom.top + geom.plotH)
    .attr("stroke", TOKENS.ink)
    .attr("stroke-width", 1.25)
    .attr("stroke-dasharray", "4 3");
  const w = Math.max(16, markX.label.length * 7.2 + 8);
  g.append("rect")
    .attr("x", px - w / 2)
    .attr("y", geom.top + 1)
    .attr("width", w)
    .attr("height", 16)
    .attr("rx", 2)
    .attr("fill", TOKENS.ink);
  g.append("text")
    .attr("x", px)
    .attr("y", geom.top + 9)
    .attr("text-anchor", "middle")
    .attr("dominant-baseline", "central")
    .attr("fill", TOKENS.abyss)
    .attr("font-family", MONO)
    .attr("font-size", "11px")
    .attr("font-weight", 600)
    .text(markX.label);
}

export function drawOverlay(svgEl: SVGSVGElement, input: OverlayInput) {
  const { data, geom, scales, view, hover, isPolar } = input;
  const svg = d3.select(svgEl);
  // Everything is rebuilt each pass **except** the hit rectangle: a browser
  // only reports `dblclick` when both clicks land on the same element, and a
  // first click that changes the view (toggling a legend series, say) would
  // otherwise destroy the very node the second click needs to hit.
  svg.selectAll(":scope > *:not(.plot-hit)").remove();
  svg.attr("width", geom.width).attr("height", geom.height);

  /* Transparent hit area over the plot region — the interaction surface. */
  let hit = svg.select<SVGRectElement>("rect.plot-hit");
  if (hit.empty()) hit = svg.append("rect").attr("class", "plot-hit");
  hit
    .attr("x", isPolar ? 0 : geom.left)
    .attr("y", isPolar ? 0 : geom.top)
    .attr("width", isPolar ? geom.width : geom.plotW)
    .attr("height", isPolar ? geom.height : geom.plotH)
    .attr("fill", "transparent")
    .style("pointer-events", "all");

  /* Pins and measurement — kept out of the export-hidden group so
     they survive a PNG export, unlike the crosshair and tooltip. */
  drawPins(svg.append("g").attr("class", "plot-pins"), input);
  drawMeasure(svg.append("g").attr("class", "plot-measure"), input);
  drawMark(svg.append("g").attr("class", "plot-mark"), input);
  drawCursor(svg.append("g").attr("class", "plot-cursor"), input);
  drawGuide(svg.append("g").attr("class", "plot-guide").attr("data-export-hide", ""), input);

  /* Box-zoom rectangle (data units → pixels). */
  if (view.box) {
    const a = toPixel(geom, scales, view.box.x0, view.box.y0);
    const b = toPixel(geom, scales, view.box.x1, view.box.y1);
    svg
      .append("rect")
      .attr("x", Math.min(a.px, b.px))
      .attr("y", Math.min(a.py, b.py))
      .attr("width", Math.abs(b.px - a.px))
      .attr("height", Math.abs(b.py - a.py))
      .attr("fill", "rgba(204,255,0,0.10)")
      .attr("stroke", ACCENT)
      .attr("stroke-width", 1)
      .attr("stroke-dasharray", "3 2")
      .style("pointer-events", "none");
  }

  if (!hover || !hover.guide) return;
  /* `data-export-hide`: the crosshair and the colour-bar marker are cursor
     furniture, not part of the picture. */
  const g = svg
    .append("g")
    .attr("class", "plot-hover")
    .attr("data-export-hide", "")
    .style("pointer-events", "none");

  /* Hovered-value marker on the colour bar. */
  if (data.type === "heatmap" && isNum(hover.zValue)) {
    const cb = colorbarGeom(geom);
    const settings = colorSettings(data, view);
    const cbScale = colorbarScale(settings, cb.height);
    const value = hover.zValue as number;
    if (!(settings.log && value <= 0)) {
      const yy = cb.top + Math.max(0, Math.min(cb.height, cbScale(value)));
      g.append("line")
        .attr("x1", cb.left - 1)
        .attr("x2", cb.left + cb.width + 1)
        .attr("y1", yy)
        .attr("y2", yy)
        .attr("stroke", ACCENT)
        .attr("stroke-width", 1.5);
      g.append("path")
        .attr("d", `M${cb.left - 3},${yy} l-5,-4 v8 z`)
        .attr("fill", ACCENT);
    }
  }

  if (hover.guide.kind === "crosshair") {
    const { px, py } = hover.guide;
    g.append("line")
      .attr("x1", px)
      .attr("x2", px)
      .attr("y1", geom.top)
      .attr("y2", geom.top + geom.plotH)
      .attr("stroke", HAIR_COL)
      .attr("stroke-width", 1);
    g.append("line")
      .attr("x1", geom.left)
      .attr("x2", geom.left + geom.plotW)
      .attr("y1", py)
      .attr("y2", py)
      .attr("stroke", HAIR_COL)
      .attr("stroke-width", 1);
    g.append("circle").attr("cx", px).attr("cy", py).attr("r", 3).attr("fill", ACCENT);
  } else if (hover.guide.kind === "vline") {
    const { px, dots } = hover.guide;
    g.append("line")
      .attr("x1", px)
      .attr("x2", px)
      .attr("y1", geom.top)
      .attr("y2", geom.top + geom.plotH)
      .attr("stroke", HAIR_COL)
      .attr("stroke-width", 1);
    dots.forEach((d) => {
      g.append("circle")
        .attr("cx", d.px)
        .attr("cy", d.py)
        .attr("r", 4)
        .attr("fill", d.color)
        .attr("stroke", TOKENS.panel)
        .attr("stroke-width", 1.5);
    });
  } else {
    const { px, py, cx, cy } = hover.guide;
    g.append("line")
      .attr("x1", cx)
      .attr("y1", cy)
      .attr("x2", px)
      .attr("y2", py)
      .attr("stroke", "rgba(204,255,0,0.28)")
      .attr("stroke-width", 1);
    g.append("circle")
      .attr("cx", px)
      .attr("cy", py)
      .attr("r", 4)
      .attr("fill", ACCENT)
      .attr("stroke", TOKENS.panel)
      .attr("stroke-width", 1.5);
  }
  // The values themselves are in the readout strip under the plot, so
  // nothing here covers the axes or the data.
}

type G = d3.Selection<SVGGElement, unknown, null, undefined>;

/** Numbered accent markers with their value labels. */
function drawPins(g: G, input: OverlayInput) {
  const { data, geom, scales, view, floors } = input;
  g.style("pointer-events", "none");

  view.pins.forEach((pin, i) => {
    const p = pointPixel(data, view, geom, scales, floors, pin.x, pin.y);
    if (!p) return;
    if (!input.isPolar && !inPlot(geom, p.px, p.py)) return;

    g.append("circle")
      .attr("cx", p.px)
      .attr("cy", p.py)
      .attr("r", 8)
      .attr("fill", TOKENS.sunken)
      .attr("fill-opacity", 0.9)
      .attr("stroke", ACCENT)
      .attr("stroke-width", 1.5);
    g.append("text")
      .attr("x", p.px)
      .attr("y", p.py + 4)
      .attr("text-anchor", "middle")
      .attr("fill", ACCENT)
      .attr("font-size", "11px")
      .attr("font-family", MONO)
      .text(String(i + 1));

    const text = pin.label;
    const w = Array.from(text).length * CHAR_W + 12;
    // Flip the label to the left of the pin when it would leave the plot.
    const right = p.px + 13 + w <= geom.left + geom.plotW || input.isPolar;
    const bx = right ? p.px + 12 : p.px - 12 - w;
    g.append("rect")
      .attr("x", bx)
      .attr("y", p.py - 9)
      .attr("width", w)
      .attr("height", 18)
      .attr("rx", 4)
      .attr("fill", BADGE_BG)
      .attr("fill-opacity", 0.92)
      .attr("stroke", ACCENT)
      .attr("stroke-opacity", 0.45)
      .attr("stroke-width", 1);
    g.append("text")
      .attr("x", bx + 6)
      .attr("y", p.py + 4)
      .attr("fill", TOKENS.ink)
      .attr("font-size", "11px")
      .attr("font-family", MONO)
      .text(text);
  });
}

/** The A→B segment and its Δ label. */
function drawMeasure(g: G, input: OverlayInput) {
  const { data, geom, scales, view, floors } = input;
  g.style("pointer-events", "none");
  const m = view.measure;
  if (!m) return;

  const a = pointPixel(data, view, geom, scales, floors, m.a.x, m.a.y);
  if (!a) return;

  const dot = (px: number, py: number) =>
    g
      .append("circle")
      .attr("cx", px)
      .attr("cy", py)
      .attr("r", 3.5)
      .attr("fill", ACCENT)
      .attr("stroke", TOKENS.panel)
      .attr("stroke-width", 1.2);

  dot(a.px, a.py);
  if (!m.b) return;
  const b = pointPixel(data, view, geom, scales, floors, m.b.x, m.b.y);
  if (!b) return;

  g.append("line")
    .attr("x1", a.px)
    .attr("y1", a.py)
    .attr("x2", b.px)
    .attr("y2", b.py)
    .attr("stroke", ACCENT)
    .attr("stroke-width", 1.4)
    .attr("stroke-dasharray", "4 3");
  dot(b.px, b.py);

  const text = measureHeadline(data, m.a, m.b);
  const w = Array.from(text).length * CHAR_W + 12;
  const h = 18;
  const mx = (a.px + b.px) / 2;
  const my = (a.py + b.py) / 2;
  const bx = Math.max(geom.left + 2, Math.min(mx + 10, geom.left + geom.plotW - w - 2));
  const by = Math.max(geom.top + 2, Math.min(my - h - 4, geom.top + geom.plotH - h - 2));

  g.append("rect")
    .attr("x", bx)
    .attr("y", by)
    .attr("width", w)
    .attr("height", h)
    .attr("rx", 4)
    .attr("fill", BADGE_BG)
    .attr("fill-opacity", 0.92)
    .attr("stroke", ACCENT)
    .attr("stroke-opacity", 0.45)
    .attr("stroke-width", 1);
  g.append("text")
    .attr("x", bx + 6)
    .attr("y", by + 13)
    .attr("fill", TOKENS.ink)
    .attr("font-size", "11px")
    .attr("font-family", MONO)
    .text(text);
}
