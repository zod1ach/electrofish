/**
 * Drawing a geographic map's annotations and furniture on a canvas: routes,
 * areas and markers, the scale bar and the north arrow.
 *
 * Shared by the figure renderer (a figure laid out in points) and the online
 * basemap export (a map image in pixels): both call these under a transform
 * that makes one unit a point, so every size here is in points.
 */

import type { MapOverlayLook } from "@/components/plot/theme";
import type { MapShape } from "@/components/plot/types";
import type { MapFurniture } from "@/lib/figure/map-furniture";
import { headingTick } from "@/components/plot/render-heatmap";

/** Ink, page and the plate drawn under the furniture so it reads over the map. */
export interface FurnitureLook {
  ink: string;
  paper: string;
  plate: string;
}

export interface OverlaySizes {
  route: number;
  casing: number;
  area: number;
  dot: number;
  cable: number;
  ring: number;
  heading: number;
  label: number;
}

/** Sizes of the annotations, in points, from the figure's text size and line width. */
export function overlaySizes(fontSize: number, lineWidth: number): OverlaySizes {
  return {
    route: Math.max(1, 1.5 * lineWidth),
    casing: Math.max(2.2, 1.5 * lineWidth + 1.6),
    area: Math.max(0.6, 0.9 * lineWidth),
    dot: 0.32 * fontSize,
    cable: 0.42 * fontSize,
    ring: Math.max(0.5, 0.6 * lineWidth),
    heading: 1.3 * fontSize,
    label: fontSize,
  };
}

/**
 * Routes over a dark casing, areas as dashed outlines, markers as ringed
 * dots, then every label on a halo. `toX`/`toY` take data units to points.
 */
export function drawMapShapesOnCanvas(
  ctx: CanvasRenderingContext2D,
  shapes: MapShape[],
  toX: (x: number) => number,
  toY: (y: number) => number,
  look: MapOverlayLook,
  sizes: OverlaySizes,
  fontFamily: string,
): void {
  const labels: { x: number; y: number; text: string }[] = [];
  const dash = [4 * sizes.area + 2, 2.5 * sizes.area + 1.5];
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const s of shapes) {
    if (s.type === "rect") {
      if (![s.x0, s.y0, s.x1, s.y1].every(Number.isFinite)) continue;
      const x = Math.min(toX(s.x0), toX(s.x1));
      const y = Math.min(toY(s.y0), toY(s.y1));
      const w = Math.abs(toX(s.x1) - toX(s.x0));
      const h = Math.abs(toY(s.y1) - toY(s.y0));
      ctx.setLineDash(dash);
      ctx.lineCap = "butt";
      ctx.globalAlpha = 0.55;
      ctx.strokeStyle = look.casing;
      ctx.lineWidth = sizes.area + 1.2;
      ctx.strokeRect(x, y, w, h);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = look.area;
      ctx.lineWidth = sizes.area;
      ctx.strokeRect(x, y, w, h);
      ctx.setLineDash([]);
      ctx.lineCap = "round";
      if (s.label) labels.push({ x: x + 0.4 * sizes.label, y: y - 0.45 * sizes.label, text: s.label });
    } else if (s.type === "polyline") {
      const pts = s.points.filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
      if (pts.length < 2) continue;
      const route = s.role !== "outline";
      const trace = () => {
        ctx.beginPath();
        pts.forEach(([x, y], i) => (i ? ctx.lineTo(toX(x), toY(y)) : ctx.moveTo(toX(x), toY(y))));
      };
      if (!route) ctx.setLineDash(dash);
      trace();
      ctx.strokeStyle = look.casing;
      ctx.lineWidth = route ? sizes.casing : sizes.area + 1.2;
      ctx.stroke();
      trace();
      ctx.strokeStyle = route ? look.route : look.area;
      ctx.lineWidth = route ? sizes.route : sizes.area;
      ctx.stroke();
      ctx.setLineDash([]);
      if (s.label) {
        const mid = pts[Math.floor(pts.length / 2)];
        labels.push({ x: toX(mid[0]) + 0.6 * sizes.label, y: toY(mid[1]) - 0.6 * sizes.label, text: s.label });
      }
    } else {
      if (!Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
      const px = toX(s.x);
      const py = toY(s.y);
      const symbol = s.symbol ?? "dot";
      const r = symbol === "dot" ? sizes.dot : sizes.cable;
      if (symbol === "cable" && s.heading !== undefined && Number.isFinite(s.heading)) {
        const [x0, y0, x1, y1] = headingTick(px, py, s.heading, sizes.heading);
        for (const [colour, width] of [
          [look.casing, sizes.casing],
          [look.route, sizes.route],
        ] as const) {
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.strokeStyle = colour;
          ctx.lineWidth = width;
          ctx.stroke();
        }
      }
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fillStyle = symbol === "pin" ? look.ring : look.marker;
      ctx.fill();
      ctx.strokeStyle = symbol === "pin" ? look.marker : look.ring;
      ctx.lineWidth = sizes.ring;
      ctx.stroke();
      if (symbol !== "dot") {
        ctx.beginPath();
        ctx.arc(px, py, r * 0.32, 0, Math.PI * 2);
        ctx.fillStyle = symbol === "pin" ? look.marker : look.ring;
        ctx.fill();
      }
      if (s.label) labels.push({ x: px + r + 0.35 * sizes.label, y: py - r - 0.15 * sizes.label, text: s.label });
    }
  }
  ctx.font = `400 ${sizes.label}px ${fontFamily}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  for (const l of labels) {
    ctx.lineWidth = Math.max(1, 0.32 * sizes.label);
    ctx.strokeStyle = look.halo;
    ctx.strokeText(l.text, l.x, l.y);
    ctx.fillStyle = look.label;
    ctx.fillText(l.text, l.x, l.y);
  }
  ctx.restore();
}

function roundedPlate(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, look: FurnitureLook): void {
  const r = Math.min(2, h / 4);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
  ctx.fillStyle = look.plate;
  ctx.fill();
}

/** The scale bar and north arrow placed by `placeMapFurniture`. */
export function drawMapFurniture(
  ctx: CanvasRenderingContext2D,
  furniture: MapFurniture,
  look: FurnitureLook,
  fontFamily: string,
): void {
  ctx.save();
  const bar = furniture.scaleBar;
  if (bar) {
    const fs = bar.fontSize;
    const pad = 0.4 * fs;
    roundedPlate(ctx, bar.x - pad, bar.y - 1.25 * fs - pad, bar.length + 2 * pad, bar.height + 1.25 * fs + 2 * pad, look);
    const seg = bar.length / bar.segments;
    for (let i = 0; i < bar.segments; i++) {
      ctx.fillStyle = i % 2 === 0 ? look.ink : look.paper;
      ctx.fillRect(bar.x + i * seg, bar.y, seg, bar.height);
    }
    ctx.strokeStyle = look.ink;
    ctx.lineWidth = Math.max(0.4, 0.06 * fs);
    ctx.strokeRect(bar.x, bar.y, bar.length, bar.height);
    ctx.font = `400 ${fs}px ${fontFamily}`;
    ctx.fillStyle = look.ink;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.fillText("0", bar.x, bar.y - 0.3 * fs);
    ctx.textAlign = "right";
    ctx.fillText(bar.label, bar.x + bar.length, bar.y - 0.3 * fs);
  }
  const n = furniture.north;
  if (n) {
    const fs = n.fontSize;
    const half = 0.45 * fs;
    const pad = 0.35 * fs;
    roundedPlate(ctx, n.x - half - pad, n.y - pad, 2 * (half + pad), n.size + 2 * pad, look);
    ctx.font = `600 ${fs}px ${fontFamily}`;
    ctx.fillStyle = look.ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText("N", n.x, n.y);
    const apex = n.y + 1.1 * fs;
    const base = n.y + n.size;
    const notch = base - 0.3 * fs;
    // The left half filled, the right half open: the usual north arrow.
    ctx.beginPath();
    ctx.moveTo(n.x, apex);
    ctx.lineTo(n.x - half, base);
    ctx.lineTo(n.x, notch);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(n.x, apex);
    ctx.lineTo(n.x + half, base);
    ctx.lineTo(n.x, notch);
    ctx.closePath();
    ctx.fillStyle = look.paper;
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(n.x, apex);
    ctx.lineTo(n.x - half, base);
    ctx.lineTo(n.x, notch);
    ctx.lineTo(n.x + half, base);
    ctx.closePath();
    ctx.strokeStyle = look.ink;
    ctx.lineWidth = Math.max(0.4, 0.07 * fs);
    ctx.lineJoin = "round";
    ctx.stroke();
  }
  ctx.restore();
}
