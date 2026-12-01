/**
 * Draws a figure — one plot laid out by `lib/figure/layout.ts` — on a canvas.
 *
 * Everything is drawn in points under one scale (`k` canvas pixels per
 * point), so the preview and the saved image are the same drawing at two
 * resolutions. A map's colours come from the same code as the screen: the
 * polar mesh is sampled at every output pixel (`rasterisePolar`), a grid map
 * is its cached colour image, contours and isolines are the screen's own.
 *
 * Two looks: `paper` (white, near-black ink, for print) and `dark` (the app's
 * own panel colours).
 */

import * as d3 from "d3";
import { heatmapGrid } from "@/lib/plot-ops";
import { polarGrid } from "@/lib/polar-mesh";
import { colorbarStops } from "@/components/plot/color";
import { chainSegments, gridContourLines, placeContourLabels, type LevelLines, type Pt } from "@/components/plot/contour-labels";
import {
  contourLevelsFor,
  getContours,
  getIsolines,
  getPolarContours,
  getPolarIsolines,
  getRaster,
  rasterisePolar,
} from "@/components/plot/render-heatmap";
import { lineSeriesOf, polarSeriesOf } from "@/components/plot/scales";
import { MAP_OVERLAY, MAP_OVERLAY_PRINT, TOKENS, type MapOverlayLook } from "@/components/plot/theme";
import { isMapShape, type CoreShape, type PlotData } from "@/components/plot/types";
import { FONT_FAMILIES, ptToPx, type FigureSpec, type FigureTheme, type LineDash } from "@/lib/figure/spec";
import { layoutFigure, type FigureLayout, type Rect } from "@/lib/figure/layout";
import { printNumber, type Measure } from "@/lib/figure/ticks";
import { drawMapFurniture, drawMapShapesOnCanvas, overlaySizes, type FurnitureLook } from "./map-furniture-draw";

/* ── Looks ── */

interface Look {
  bg: string;
  ink: string;
  ink2: string;
  grid: string;
  frame: string;
  /** Inside a conductor, where nothing is computed. */
  hole: string;
  ring: string;
  core: string;
  seabed: string;
  surface: string;
  contour: string;
  isoline: string;
  /** Drawn under a line that crosses a map, so it reads on any colour. */
  halo: string;
  legendBg: string;
  /** Routes, areas and markers on a map. */
  overlay: MapOverlayLook;
  /** The scale bar and north arrow. */
  furniture: FurnitureLook;
}

const LOOKS: Record<FigureTheme, Look> = {
  paper: {
    bg: "#FFFFFF",
    ink: "#111111",
    ink2: "#333333",
    grid: "#DADADA",
    frame: "#111111",
    hole: "#FFFFFF",
    ring: "#111111",
    core: "#E4E4E4",
    seabed: "#8A5A00",
    surface: "#1F5F98",
    contour: "rgba(255,255,255,0.6)",
    isoline: "#000000",
    halo: "rgba(255,255,255,0.9)",
    legendBg: "rgba(255,255,255,0.92)",
    overlay: MAP_OVERLAY_PRINT,
    furniture: { ink: "#111111", paper: "#FFFFFF", plate: "rgba(255,255,255,0.85)" },
  },
  dark: {
    bg: TOKENS.panel,
    ink: TOKENS.ink,
    ink2: TOKENS.ink2,
    grid: TOKENS.rule,
    frame: TOKENS.ink2,
    hole: TOKENS.panel,
    ring: TOKENS.ink,
    core: TOKENS.raised,
    seabed: TOKENS.caution,
    surface: TOKENS.info,
    contour: "rgba(255,255,255,0.38)",
    isoline: TOKENS.ink,
    halo: "rgba(10,14,16,0.75)",
    legendBg: "rgba(16,22,26,0.92)",
    overlay: MAP_OVERLAY,
    furniture: { ink: TOKENS.ink, paper: TOKENS.panel, plate: "rgba(16,22,26,0.85)" },
  },
};

/* ── Text ── */

/** Text widths in points for a font family, from an offscreen canvas. */
export function canvasMeasure(family: string): Measure {
  const ctx = document.createElement("canvas").getContext("2d");
  const cache = new Map<string, number>();
  return (text, size) => {
    const key = `${size}|${text}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    if (!ctx) return text.length * size * 0.55;
    ctx.font = `${size}px ${family}`;
    const w = ctx.measureText(text).width;
    cache.set(key, w);
    return w;
  };
}

function font(ctx: CanvasRenderingContext2D, size: number, family: string, weight = 400): void {
  ctx.font = `${weight} ${size}px ${family}`;
}

/** The size `text` fits `maxW` at, down to 70 % of `size`; then cut with an ellipsis. */
function fitted(text: string, size: number, maxW: number, measure: Measure): { text: string; size: number } {
  let s = size;
  while (s > size * 0.7 && measure(text, s) > maxW) s -= 0.25;
  if (measure(text, s) <= maxW) return { text, size: s };
  let cut = text;
  while (cut.length > 1 && measure(`${cut}…`, s) > maxW) cut = cut.slice(0, -1);
  return { text: `${cut}…`, size: s };
}

/* ── Strokes ── */

function dashFor(dash: LineDash, width: number): number[] {
  if (dash === "dash") return [4 * Math.max(width, 0.6), 2.5 * Math.max(width, 0.6)];
  if (dash === "dot") return [0.01, 2.2 * Math.max(width, 0.6)];
  return [];
}

function clipTo(ctx: CanvasRenderingContext2D, r: Rect): void {
  ctx.beginPath();
  ctx.rect(r.x, r.y, r.w, r.h);
  ctx.clip();
}

/** Stroke world-space segments `[x0, y0, x1, y1, …]` through the figure's scales. */
function strokeSegments(ctx: CanvasRenderingContext2D, layout: FigureLayout, segs: number[]): void {
  const sx = layout.scaleX!;
  const sy = layout.scaleY!;
  ctx.beginPath();
  for (let i = 0; i + 3 < segs.length; i += 4) {
    ctx.moveTo(sx(segs[i]), sy(segs[i + 1]));
    ctx.lineTo(sx(segs[i + 2]), sy(segs[i + 3]));
  }
  ctx.stroke();
}

/* ── Maps ── */

function drawMap(ctx: CanvasRenderingContext2D, plot: PlotData, spec: FigureSpec, layout: FigureLayout, k: number, look: Look): void {
  const { frame } = layout;
  const sx = layout.scaleX!;
  const sy = layout.scaleY!;
  const settings = layout.color!;
  const view = layout.view;
  const pg = polarGrid(plot);
  const grid = pg ? null : heatmapGrid(plot);

  ctx.save();
  clipTo(ctx, frame);
  ctx.fillStyle = look.bg;
  ctx.fillRect(frame.x, frame.y, frame.w, frame.h);

  /* The colour image, at the output's own pixels. */
  if (pg) {
    const raster = rasterisePolar(
      pg,
      settings,
      [view.xDomain[0], view.xDomain[1]],
      [view.yDomain[0], view.yDomain[1]],
      ptToPx(frame.w, k * 72),
      ptToPx(frame.h, k * 72),
    );
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(raster, frame.x, frame.y, frame.w, frame.h);
  } else if (grid) {
    const raster = getRaster(plot, view);
    if (raster) {
      const { xs, ys, ncols, nrows } = grid;
      const spanX = xs[ncols - 1] - xs[0];
      const spanY = ys[nrows - 1] - ys[0];
      // The image spans [xs0, xsN] × [ys0, ysN]; draw it where that lands.
      const left = sx(xs[0]);
      const right = sx(xs[ncols - 1]);
      const topY = sy(ys[nrows - 1]);
      const bottomY = sy(ys[0]);
      if (spanX > 0 && spanY > 0 && right > left && bottomY > topY) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(raster.canvas, left, topY, right - left, bottomY - topY);
      }
    }
  }

  /* Contours of the colour scale, at the view's own levels when it has them. */
  if (spec.contours) {
    ctx.strokeStyle = look.contour;
    ctx.lineWidth = 0.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const custom = spec.contourLevels;
    const levels = contourLevelsFor(plot, settings, custom) ?? [];
    const labelled: LevelLines[] = [];
    const toPt = (x: number, y: number): Pt => [sx(x), sy(y)];
    if (pg) {
      (getPolarContours(plot, pg, settings, custom) ?? []).forEach((segs, i) => {
        strokeSegments(ctx, layout, segs);
        if (spec.contourLabels && segs.length) {
          labelled.push({ level: levels[i], text: printNumber(levels[i]), lines: chainSegments(segs, toPt) });
        }
      });
    } else if (grid) {
      const polygons = getContours(plot, settings, custom) ?? [];
      gridPaths(ctx, grid, sx, sy, polygons);
      if (spec.contourLabels) {
        const { xs, ys, ncols, nrows } = grid;
        for (const polygon of polygons) {
          if (!polygon.coordinates.length) continue;
          labelled.push({
            level: polygon.value,
            text: printNumber(polygon.value),
            lines: gridContourLines(polygon, ncols, nrows, (col, row) =>
              toPt(xs[0] + (col / ncols) * (xs[ncols - 1] - xs[0]), ys[0] + (row / nrows) * (ys[nrows - 1] - ys[0])),
            ),
          });
        }
      }
    }
    if (labelled.length) drawContourLabels(ctx, spec, layout, look, labelled);
  }

  /* Isolines of a second quantity, haloed so they read on any colour. */
  if (spec.isolines && plot.isolines?.length) {
    const width = Math.max(0.6, spec.lineWidth * 0.9);
    for (const pass of [0, 1]) {
      ctx.strokeStyle = pass === 0 ? look.halo : look.isoline;
      ctx.lineWidth = pass === 0 ? width + 1.2 : width;
      if (pg) {
        for (const segs of getPolarIsolines(plot, pg)) strokeSegments(ctx, layout, segs);
      } else if (grid) {
        gridPaths(ctx, grid, sx, sy, getIsolines(plot));
      }
    }
  }

  /* Seabed and sea-surface lines. */
  if (spec.hlines) {
    for (const s of plot.shapes ?? []) {
      if (s.type !== "hline" || !Number.isFinite(s.y)) continue;
      const y = sy(s.y);
      const colour = /surface/i.test(s.label ?? "") ? look.surface : look.seabed;
      ctx.setLineDash([4, 2.5]);
      ctx.lineWidth = Math.max(0.6, spec.lineWidth * 0.9);
      ctx.strokeStyle = colour;
      ctx.beginPath();
      ctx.moveTo(frame.x, y);
      ctx.lineTo(frame.x + frame.w, y);
      ctx.stroke();
      ctx.setLineDash([]);
      if (s.label) {
        const size = layout.size.tick * 0.9;
        font(ctx, size, FONT_FAMILIES[spec.font]);
        ctx.textAlign = "left";
        ctx.textBaseline = "bottom";
        ctx.lineWidth = 2;
        ctx.strokeStyle = look.halo;
        ctx.strokeText(s.label, frame.x + 0.5 * size, y - 0.3 * size);
        ctx.fillStyle = colour;
        ctx.fillText(s.label, frame.x + 0.5 * size, y - 0.3 * size);
      }
    }
  }

  /* Conductors, then the cores inside them. */
  if (spec.shapes) {
    const shapes = plot.shapes ?? [];
    const cores = shapes.filter((s): s is CoreShape => s.type === "core");
    for (const s of shapes) {
      if (s.type !== "circle" || ![s.cx, s.cy, s.r].every(Number.isFinite)) continue;
      const px = sx(s.cx);
      const py = sy(s.cy);
      const rx = Math.abs(sx(s.cx + s.r) - px);
      const ry = Math.abs(sy(s.cy + s.r) - py);
      ctx.beginPath();
      ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = look.hole;
      ctx.fill();
      ctx.strokeStyle = look.ring;
      ctx.lineWidth = 0.6;
      ctx.stroke();
      if (!cores.length) {
        ctx.beginPath();
        ctx.arc(px, py, Math.min(0.9, Math.max(0.3, Math.min(rx, ry) * 0.3)), 0, Math.PI * 2);
        ctx.fillStyle = look.ring;
        ctx.fill();
      }
    }
    for (const core of cores) {
      if (![core.cx, core.cy, core.r].every(Number.isFinite)) continue;
      const px = sx(core.cx);
      const py = sy(core.cy);
      const rx = Math.abs(sx(core.cx + core.r) - px);
      const ry = Math.abs(sy(core.cy + core.r) - py);
      ctx.beginPath();
      ctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
      ctx.fillStyle = look.core;
      ctx.fill();
      ctx.strokeStyle = look.ring;
      ctx.lineWidth = 0.6;
      ctx.stroke();
      if (core.label && Math.min(rx, ry) >= layout.size.tick * 0.8) {
        font(ctx, layout.size.tick * 0.85, FONT_FAMILIES[spec.font]);
        ctx.fillStyle = look.ink;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(core.label, px, py);
      }
    }
  }
  /* Routes, areas and markers, over everything else on the map. */
  const mapShapes = (plot.shapes ?? []).filter(isMapShape);
  if (spec.mapShapes && mapShapes.length) {
    drawMapShapesOnCanvas(ctx, mapShapes, sx, sy, look.overlay, overlaySizes(layout.size.tick, spec.lineWidth), FONT_FAMILIES[spec.font]);
  }
  ctx.restore();
}

/** Each contour level's value on its line, in the figure's font, haloed in the page colour. */
function drawContourLabels(
  ctx: CanvasRenderingContext2D,
  spec: FigureSpec,
  layout: FigureLayout,
  look: Look,
  levels: LevelLines[],
): void {
  const size = layout.size.tick * 0.85;
  const family = FONT_FAMILIES[spec.font];
  const measure = canvasMeasure(family);
  const placed = placeContourLabels(levels, layout.frame, (text) => measure(text, size), size);
  font(ctx, size, family);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  for (const label of placed) {
    ctx.save();
    ctx.translate(label.x, label.y);
    ctx.rotate(label.angle);
    ctx.lineWidth = Math.max(1, size * 0.3);
    ctx.strokeStyle = look.bg;
    ctx.strokeText(label.text, 0, 0);
    ctx.fillStyle = look.ink;
    ctx.fillText(label.text, 0, 0);
    ctx.restore();
  }
}

/** Stroke d3 contour polygons of a grid map (index space) through the figure's scales. */
function gridPaths(
  ctx: CanvasRenderingContext2D,
  grid: NonNullable<ReturnType<typeof heatmapGrid>>,
  sx: (v: number) => number,
  sy: (v: number) => number,
  polygons: d3.ContourMultiPolygon[],
): void {
  const { xs, ys, ncols, nrows } = grid;
  const path = d3
    .geoPath()
    .projection(
      d3.geoTransform({
        point(col: number, row: number) {
          const xv = xs[0] + (col / ncols) * (xs[ncols - 1] - xs[0]);
          const yv = ys[0] + (row / nrows) * (ys[nrows - 1] - ys[0]);
          this.stream.point(sx(xv), sy(yv));
        },
      }),
    )
    .context(ctx);
  for (const polygon of polygons) {
    ctx.beginPath();
    path(polygon);
    ctx.stroke();
  }
}

/* ── Line plots ── */

function drawLines(ctx: CanvasRenderingContext2D, plot: PlotData, spec: FigureSpec, layout: FigureLayout): void {
  const sx = layout.scaleX!;
  const sy = layout.scaleY!;
  ctx.save();
  clipTo(ctx, layout.frame);
  lineSeriesOf(plot).forEach((series, i) => {
    const style = spec.series[i];
    if (!style || !style.visible) return;
    ctx.strokeStyle = style.color;
    ctx.fillStyle = style.color;
    ctx.lineWidth = spec.lineWidth;
    ctx.lineJoin = "round";
    ctx.lineCap = style.dash === "dot" ? "round" : "butt";
    ctx.setLineDash(dashFor(style.dash, spec.lineWidth));
    ctx.beginPath();
    let pen = false;
    const points: [number, number][] = [];
    series.x.forEach((xv, j) => {
      const yv = series.y[j];
      const ok =
        typeof yv === "number" &&
        Number.isFinite(yv) &&
        Number.isFinite(xv) &&
        (!layout.logX || xv > 0) &&
        (!layout.logY || yv > 0);
      if (!ok) {
        pen = false;
        return;
      }
      const px = sx(xv);
      const py = sy(yv as number);
      if (pen) ctx.lineTo(px, py);
      else ctx.moveTo(px, py);
      pen = true;
      points.push([px, py]);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    if (spec.markers) {
      const r = Math.max(0.8, spec.lineWidth * 1.4);
      for (const [px, py] of points) {
        ctx.beginPath();
        ctx.arc(px, py, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  });
  ctx.restore();
}

/** The level lines of a line plot: the typed ones, else the plot's own. */
export function figureLevelLines(plot: PlotData, spec: FigureSpec): { y: number; label: string }[] {
  if (!spec.hlines) return [];
  if (spec.levelValues) {
    const unit = /\(([^()]+)\)\s*$/.exec(spec.yLabel)?.[1] ?? "";
    return spec.levelValues.map((y) => ({ y, label: unit ? `${printNumber(y)} ${unit}` : printNumber(y) }));
  }
  const out: { y: number; label: string }[] = [];
  for (const s of plot.shapes ?? []) {
    if (s.type === "hline" && Number.isFinite(s.y)) out.push({ y: s.y, label: s.label ?? "" });
  }
  return out;
}

/** Dashed lines across a line plot at given values, each with its label above its left end. */
function drawLevelLines(ctx: CanvasRenderingContext2D, plot: PlotData, spec: FigureSpec, layout: FigureLayout, look: Look): void {
  const levels = figureLevelLines(plot, spec);
  if (levels.length === 0) return;
  const { frame } = layout;
  const sy = layout.scaleY!;
  const size = layout.size.tick * 0.9;
  ctx.save();
  clipTo(ctx, frame);
  for (const level of levels) {
    if (layout.logY && level.y <= 0) continue;
    const y = sy(level.y);
    if (!(y >= frame.y - 0.1 && y <= frame.y + frame.h + 0.1)) continue;
    ctx.setLineDash([4, 2.5]);
    ctx.lineWidth = Math.max(0.6, spec.lineWidth * 0.8);
    ctx.strokeStyle = look.seabed;
    ctx.beginPath();
    ctx.moveTo(frame.x, y);
    ctx.lineTo(frame.x + frame.w, y);
    ctx.stroke();
    ctx.setLineDash([]);
    if (level.label) {
      font(ctx, size, FONT_FAMILIES[spec.font]);
      ctx.textAlign = "left";
      // Under the line when there is no room above it.
      const above = y - frame.y > 1.5 * size;
      ctx.textBaseline = above ? "bottom" : "top";
      const ty = above ? y - 0.3 * size : y + 0.3 * size;
      ctx.lineWidth = 2;
      ctx.strokeStyle = look.halo;
      ctx.strokeText(level.label, frame.x + 0.6 * size, ty);
      ctx.fillStyle = look.seabed;
      ctx.fillText(level.label, frame.x + 0.6 * size, ty);
    }
  }
  ctx.restore();
}

/* ── Axes ── */

/** The grid at the ticks. Under the curves of a line plot; over a map, where it is the graticule. */
function drawGrid(ctx: CanvasRenderingContext2D, spec: FigureSpec, layout: FigureLayout, look: Look): void {
  const { frame } = layout;
  const sx = layout.scaleX!;
  const sy = layout.scaleY!;
  const bottom = frame.y + frame.h;
  const right = frame.x + frame.w;
  if (spec.grid || (layout.mapFurniture && spec.gridLines)) {
    ctx.strokeStyle = look.grid;
    ctx.lineWidth = 0.4;
    ctx.beginPath();
    for (const v of layout.xTicks.values) {
      const x = sx(v);
      if (x <= frame.x + 0.1 || x >= right - 0.1) continue;
      ctx.moveTo(x, frame.y);
      ctx.lineTo(x, bottom);
    }
    for (const v of layout.yTicks.values) {
      const y = sy(v);
      if (y <= frame.y + 0.1 || y >= bottom - 0.1) continue;
      ctx.moveTo(frame.x, y);
      ctx.lineTo(right, y);
    }
    ctx.stroke();
  }
}

function drawAxes(ctx: CanvasRenderingContext2D, spec: FigureSpec, layout: FigureLayout, look: Look, measure: Measure): void {
  const { frame, size, tickLen } = layout;
  const sx = layout.scaleX!;
  const sy = layout.scaleY!;
  const family = FONT_FAMILIES[spec.font];
  const dir = spec.ticksInside ? -1 : 1;
  const bottom = frame.y + frame.h;
  const right = frame.x + frame.w;

  /* Frame. */
  ctx.strokeStyle = look.frame;
  ctx.lineWidth = 0.6;
  ctx.beginPath();
  if (spec.box) {
    ctx.rect(frame.x, frame.y, frame.w, frame.h);
  } else {
    ctx.moveTo(frame.x, frame.y);
    ctx.lineTo(frame.x, bottom);
    ctx.lineTo(right, bottom);
  }
  ctx.stroke();

  /* Ticks: on the labelled sides, mirrored on the others when boxed. */
  ctx.beginPath();
  for (const v of layout.xTicks.values) {
    const x = sx(v);
    if (x < frame.x - 0.1 || x > right + 0.1) continue;
    ctx.moveTo(x, bottom);
    ctx.lineTo(x, bottom + dir * tickLen);
    if (spec.box) {
      ctx.moveTo(x, frame.y);
      ctx.lineTo(x, frame.y - dir * tickLen);
    }
  }
  for (const v of layout.yTicks.values) {
    const y = sy(v);
    if (y < frame.y - 0.1 || y > bottom + 0.1) continue;
    ctx.moveTo(frame.x, y);
    ctx.lineTo(frame.x - dir * tickLen, y);
    if (spec.box) {
      ctx.moveTo(right, y);
      ctx.lineTo(right + dir * tickLen, y);
    }
  }
  ctx.stroke();

  /* Tick labels. */
  const out = spec.ticksInside ? 0 : tickLen;
  const gap = 0.4 * size.tick;
  font(ctx, size.tick, family);
  ctx.fillStyle = look.ink2;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  layout.xTicks.values.forEach((v, i) => {
    const x = sx(v);
    if (x < frame.x - 0.1 || x > right + 0.1) return;
    ctx.fillText(layout.xTicks.labels[i], x, bottom + out + gap);
  });
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  layout.yTicks.values.forEach((v, i) => {
    const y = sy(v);
    if (y < frame.y - 0.1 || y > bottom + 0.1) return;
    ctx.fillText(layout.yTicks.labels[i], frame.x - out - gap, y);
  });

  /* Axis titles. */
  font(ctx, size.label, family);
  ctx.fillStyle = look.ink;
  if (layout.xLabel) {
    const t = fitted(spec.xLabel.trim(), size.label, layout.width - 1.2 * size.tick, measure);
    font(ctx, t.size, family);
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(t.text, layout.xLabel.x, layout.xLabel.y);
  }
  if (layout.yLabel) {
    const t = fitted(spec.yLabel.trim(), size.label, frame.h + 2 * size.tick, measure);
    font(ctx, t.size, family);
    ctx.save();
    ctx.translate(layout.yLabel.x, layout.yLabel.y);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(t.text, 0, 0);
    ctx.restore();
  }
}

function drawColorbar(ctx: CanvasRenderingContext2D, spec: FigureSpec, layout: FigureLayout, look: Look, measure: Measure): void {
  const cb = layout.colorbar;
  const settings = layout.color;
  if (!cb || !settings) return;
  const { rect } = cb;
  const family = FONT_FAMILIES[spec.font];
  const gradient = ctx.createLinearGradient(0, rect.y + rect.h, 0, rect.y);
  for (const stop of colorbarStops(settings, 128)) gradient.addColorStop(stop.offset, stop.color);
  ctx.fillStyle = gradient;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  ctx.strokeStyle = look.frame;
  ctx.lineWidth = 0.5;
  ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);

  const { size, tickLen } = layout;
  const gap = 0.4 * size.tick;
  ctx.beginPath();
  for (const v of cb.ticks.values) {
    const y = cb.scale(v);
    ctx.moveTo(rect.x + rect.w, y);
    ctx.lineTo(rect.x + rect.w + tickLen, y);
  }
  ctx.stroke();
  font(ctx, size.tick, family);
  ctx.fillStyle = look.ink2;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  cb.ticks.values.forEach((v, i) => ctx.fillText(cb.ticks.labels[i], rect.x + rect.w + tickLen + gap, cb.scale(v)));

  if (cb.label) {
    const t = fitted(spec.zLabel.trim(), size.label, rect.h + 2 * size.tick, measure);
    font(ctx, t.size, family);
    ctx.fillStyle = look.ink;
    ctx.save();
    ctx.translate(cb.label.x, cb.label.y);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(t.text, 0, 0);
    ctx.restore();
  }
}

/* ── Polar plots ── */

function drawPolar(ctx: CanvasRenderingContext2D, plot: PlotData, spec: FigureSpec, layout: FigureLayout, look: Look, measure: Measure): void {
  const p = layout.polar!;
  const family = FONT_FAMILIES[spec.font];
  const { size } = layout;
  const [r0] = p.r.domain() as [number, number];

  ctx.strokeStyle = look.grid;
  ctx.lineWidth = 0.4;
  if (spec.grid) {
    ctx.beginPath();
    for (const v of p.rTicks.values) {
      const rr = p.r(v);
      if (rr <= 0.1 || rr >= p.radius - 0.1) continue;
      ctx.moveTo(p.cx + rr, p.cy);
      ctx.arc(p.cx, p.cy, rr, 0, Math.PI * 2);
    }
    for (const a of p.angles) {
      const rad = (a.deg * Math.PI) / 180;
      ctx.moveTo(p.cx, p.cy);
      ctx.lineTo(p.cx + p.radius * Math.cos(rad), p.cy - p.radius * Math.sin(rad));
    }
    ctx.stroke();
  }
  ctx.strokeStyle = look.frame;
  ctx.lineWidth = 0.6;
  ctx.beginPath();
  ctx.arc(p.cx, p.cy, p.radius, 0, Math.PI * 2);
  ctx.stroke();

  font(ctx, size.tick, family);
  ctx.fillStyle = look.ink2;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const a of p.angles) ctx.fillText(a.text, a.x, a.y);
  // Ring values along the 0° spoke, just above it.
  ctx.textBaseline = "bottom";
  p.rTicks.values.forEach((v, i) => {
    const rr = p.r(v);
    if (rr < 0 || rr > p.radius + 0.1) return;
    ctx.fillText(p.rTicks.labels[i], p.cx + rr, p.cy - 0.25 * size.tick);
  });

  ctx.save();
  ctx.beginPath();
  ctx.arc(p.cx, p.cy, p.radius, 0, Math.PI * 2);
  ctx.clip();
  polarSeriesOf(plot).forEach((series, i) => {
    const style = spec.series[i];
    if (!style || !style.visible) return;
    ctx.strokeStyle = style.color;
    ctx.lineWidth = spec.lineWidth;
    ctx.setLineDash(dashFor(style.dash, spec.lineWidth));
    ctx.beginPath();
    let pen = false;
    series.theta.forEach((deg, j) => {
      const v = series.r[j];
      if (typeof v !== "number" || !Number.isFinite(v) || !Number.isFinite(deg)) {
        pen = false;
        return;
      }
      const rr = Math.max(0, p.r(Math.max(v, r0)));
      const rad = (deg * Math.PI) / 180;
      const x = p.cx + rr * Math.cos(rad);
      const y = p.cy - rr * Math.sin(rad);
      if (pen) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      pen = true;
    });
    ctx.stroke();
    ctx.setLineDash([]);
  });
  ctx.restore();

  if (layout.yLabel) {
    const t = fitted(spec.yLabel.trim(), size.label, layout.width - 2 * size.tick, measure);
    font(ctx, t.size, family);
    ctx.fillStyle = look.ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(t.text, layout.yLabel.x, layout.yLabel.y);
  }
}

/* ── Legend and titles ── */

function drawLegend(ctx: CanvasRenderingContext2D, spec: FigureSpec, layout: FigureLayout, look: Look): void {
  const legend = layout.legend;
  if (!legend) return;
  const { size } = layout;
  if (legend.boxed) {
    ctx.fillStyle = look.legendBg;
    ctx.fillRect(legend.rect.x, legend.rect.y, legend.rect.w, legend.rect.h);
    ctx.strokeStyle = look.grid;
    ctx.lineWidth = 0.4;
    ctx.strokeRect(legend.rect.x, legend.rect.y, legend.rect.w, legend.rect.h);
  }
  const sample = 2.2 * size.tick;
  font(ctx, size.tick, FONT_FAMILIES[spec.font]);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (const item of legend.items) {
    ctx.strokeStyle = item.color;
    ctx.lineWidth = spec.lineWidth;
    ctx.lineCap = item.dash === "dot" ? "round" : "butt";
    ctx.setLineDash(dashFor(item.dash, spec.lineWidth));
    ctx.beginPath();
    ctx.moveTo(item.x, item.y);
    ctx.lineTo(item.x + sample, item.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = look.ink2;
    ctx.fillText(item.label, item.x + sample + 0.5 * size.tick, item.y);
  }
}

function drawTitles(ctx: CanvasRenderingContext2D, spec: FigureSpec, layout: FigureLayout, look: Look, measure: Measure): void {
  const family = FONT_FAMILIES[spec.font];
  const pad = 0.6 * layout.size.tick;
  // Centred over the plot when it fits there, else over the figure.
  const centreOf = (text: string, s: number) => {
    const w = measure(text, s);
    const span = layout.kind === "polar" ? { x: pad, w: layout.width - 2 * pad } : { x: layout.frame.x, w: layout.frame.w };
    return w <= span.w ? span.x + span.w / 2 : layout.width / 2;
  };
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  if (layout.title) {
    const t = fitted(spec.title.trim(), layout.size.title, layout.width - 2 * pad, measure);
    font(ctx, t.size, family, 600);
    ctx.fillStyle = look.ink;
    ctx.fillText(t.text, centreOf(t.text, t.size), layout.title.y);
  }
  if (layout.subtitle) {
    const t = fitted(spec.subtitle.trim(), layout.size.subtitle, layout.width - 2 * pad, measure);
    font(ctx, t.size, family);
    ctx.fillStyle = look.ink2;
    ctx.fillText(t.text, centreOf(t.text, t.size), layout.subtitle.y);
  }
}

/* ── Entry points ── */

/** Draw `plot` as `spec` onto `ctx`, at `k` canvas pixels per point. */
export function drawFigure(
  ctx: CanvasRenderingContext2D,
  plot: PlotData,
  spec: FigureSpec,
  layout: FigureLayout,
  k: number,
  measure: Measure,
): void {
  const look = LOOKS[spec.theme];
  ctx.save();
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.fillStyle = look.bg;
  ctx.fillRect(0, 0, layout.width, layout.height);
  drawTitles(ctx, spec, layout, look, measure);
  if (layout.kind === "heatmap") {
    drawMap(ctx, plot, spec, layout, k, look);
    drawGrid(ctx, spec, layout, look);
    drawAxes(ctx, spec, layout, look, measure);
    if (layout.mapFurniture) drawMapFurniture(ctx, layout.mapFurniture, look.furniture, FONT_FAMILIES[spec.font]);
    if (spec.colorbar) drawColorbar(ctx, spec, layout, look, measure);
  } else if (layout.kind === "line") {
    drawGrid(ctx, spec, layout, look);
    drawLevelLines(ctx, plot, spec, layout, look);
    drawLines(ctx, plot, spec, layout);
    drawAxes(ctx, spec, layout, look, measure);
  } else {
    drawPolar(ctx, plot, spec, layout, look, measure);
  }
  drawLegend(ctx, spec, layout, look);
  ctx.restore();
}

/** Lay out and draw the figure at `dpi`, on a new canvas of its full size. */
export function renderFigure(plot: PlotData, spec: FigureSpec, dpi = spec.dpi): { canvas: HTMLCanvasElement; layout: FigureLayout } {
  const measure = canvasMeasure(FONT_FAMILIES[spec.font]);
  const layout = layoutFigure(plot, spec, measure);
  const canvas = document.createElement("canvas");
  canvas.width = ptToPx(layout.width, dpi);
  canvas.height = ptToPx(layout.height, dpi);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas not available");
  drawFigure(ctx, plot, spec, layout, canvas.width / layout.width, measure);
  return { canvas, layout };
}
