/**
 * PNG export for plot cards and pop-out windows.
 *
 * `D3Plot` draws the data on a `<canvas>` and the axes/labels on `<svg>`
 * layers above it, so an export has to flatten them back together. The title
 * is not inside the SVG — the card header owns it — so the exporter draws a
 * header band (title and
 * subtitle in Plex Sans on the panel colour) above the plot, then the legend
 * chips of a multi-series plot, then the plot. The view bar and the readout
 * strip are HTML marked `data-export-hide` and never reach the image.
 *
 * The image is written at 2× (or the screen's pixel ratio, if higher), so a
 * figure pasted into a report stays sharp.
 *
 * CSV export lives in `lib/plot-ops.ts` (`plotToCsv` / `downloadCsv`) because
 * it is a pure transform of the plot data; this file is the DOM-bound half.
 */

import { slug } from "@/lib/plot-ops";

/** `<run name>-<plot key>` — the stem shared by the PNG and CSV downloads. */
export function plotFileBase(runName: string, plotKey: string): string {
  return `${slug(runName)}-${slug(plotKey)}`;
}

export interface PlotExportMeta {
  title?: string;
  subtitle?: string;
  /** One caption per plot, drawn over each half of a side-by-side card. */
  captions?: (string | undefined)[];
}

/* Mirrors the UI tokens (tailwind.config.js). */
const C = {
  panel: "#10161A",
  rule: "#1F2A31",
  raised: "#172026",
  ink: "#E6ECEF",
  ink2: "#A2B1BA",
  ink3: "#7A8B95",
};
const SANS = '"IBM Plex Sans", system-ui, "Segoe UI", sans-serif';

/** Outer padding and the gap between side-by-side plots, in CSS px. */
const PAD = 16;
const GAP = 16;
const TITLE_PX = 15;
const SUB_PX = 12;
const CAPTION_PX = 12;
const LEGEND_PX = 12;
const LEGEND_ROW = 22;

/**
 * Every `<svg>` layer belonging to `canvas`, in DOM order.
 *
 * `D3Plot` renders its layers as siblings inside its surface — canvas, base
 * SVG (axes, curves, colour bar), overlay SVG (pins, measurement) — so an
 * export of the *current view* composites all of them. Anything carrying
 * `data-export-hide` is skipped: the hover crosshair is chrome, the pins and
 * the measurement are part of the picture.
 */
function layerSvgs(canvas: HTMLCanvasElement): SVGSVGElement[] {
  const out: SVGSVGElement[] = [];
  let el: Element | null = canvas.nextElementSibling;
  while (el) {
    if (el instanceof HTMLCanvasElement) break;
    if (el instanceof SVGSVGElement && !el.hasAttribute("data-export-hide")) out.push(el);
    el = el.nextElementSibling;
  }
  return out;
}

/** Rasterise one SVG layer at `scale` into the box `(x, y, w, h)` in CSS px. */
async function drawSvgLayer(
  ctx: CanvasRenderingContext2D,
  svg: SVGSVGElement,
  x: number,
  y: number,
  w: number,
  h: number,
  scale: number,
): Promise<void> {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  // Rasterise at the export resolution rather than upscaling a 1× bitmap.
  clone.setAttribute("viewBox", `0 0 ${w} ${h}`);
  clone.setAttribute("width", String(Math.round(w * scale)));
  clone.setAttribute("height", String(Math.round(h * scale)));
  clone.querySelectorAll("[data-export-hide]").forEach((n) => n.remove());
  const markup = new XMLSerializer().serializeToString(clone);
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
  await new Promise<void>((resolve) => {
    const img = new Image();
    img.onload = () => {
      ctx.drawImage(img, x, y, w, h);
      resolve();
    };
    // A failed layer still yields the heatmap/line pixels.
    img.onerror = () => resolve();
    img.src = url;
  });
}

interface LegendItem {
  label: string;
  color: string;
  hidden: boolean;
}

interface Column {
  canvas: HTMLCanvasElement;
  w: number;
  h: number;
  caption?: string;
  legend: LegendItem[];
  /** Legend rows after wrapping to the column width. */
  legendRows: { item: LegendItem; x: number; w: number }[][];
}

function cssSize(canvas: HTMLCanvasElement): { w: number; h: number } {
  const w = parseFloat(canvas.style.width) || canvas.clientWidth || canvas.width;
  const h = parseFloat(canvas.style.height) || canvas.clientHeight || canvas.height;
  return { w, h };
}

function legendOf(root: Element | null): LegendItem[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>("[data-legend-item]")).map((el) => ({
    label: el.dataset.label ?? "",
    color: el.dataset.color ?? C.ink2,
    hidden: el.dataset.hidden === "true",
  }));
}

/** Flow legend chips into rows no wider than `width`. */
function wrapLegend(ctx: CanvasRenderingContext2D, items: LegendItem[], width: number) {
  ctx.font = `400 ${LEGEND_PX}px ${SANS}`;
  const rows: { item: LegendItem; x: number; w: number }[][] = [];
  let row: { item: LegendItem; x: number; w: number }[] = [];
  let x = 0;
  for (const raw of items) {
    // A label wider than the column is shortened rather than run off the edge.
    const item = { ...raw, label: fitText(ctx, raw.label, Math.max(40, width - 30)) };
    const w = 8 + 6 + ctx.measureText(item.label).width + 16;
    if (row.length && x + w > width) {
      rows.push(row);
      row = [];
      x = 0;
    }
    row.push({ item, x, w });
    x += w;
  }
  if (row.length) rows.push(row);
  return rows;
}

function fitText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo)}…`;
}

/**
 * Flatten the plot(s) under `host` into a PNG download.
 *
 * `host` wraps one or two `D3Plot`s (a `compare-side` card holds two, laid
 * out left to right with a gap). `meta` supplies the header band.
 */
export async function downloadPlotPng(
  host: HTMLElement | null,
  filename: string,
  meta: PlotExportMeta = {},
): Promise<void> {
  if (!host) throw new Error("Nothing to export");
  const canvases = Array.from(host.querySelectorAll("canvas")).filter(
    (c) => c.width > 0 && c.height > 0,
  );
  if (canvases.length === 0) throw new Error("Nothing to export");

  const scale = Math.max(2, Math.min(3, window.devicePixelRatio || 1));
  const measure = document.createElement("canvas").getContext("2d");
  if (!measure) throw new Error("Canvas not available");

  const columns: Column[] = canvases.map((canvas, i) => {
    const { w, h } = cssSize(canvas);
    const legend = legendOf(canvas.closest("[data-plot-root]"));
    return {
      canvas,
      w,
      h,
      caption: canvases.length > 1 ? meta.captions?.[i] : undefined,
      legend,
      legendRows: legend.length > 1 ? wrapLegend(measure, legend, w - 2 * 12) : [],
    };
  });

  const plotsW = columns.reduce((sum, c) => sum + c.w, 0) + GAP * (columns.length - 1);
  const width = Math.ceil(plotsW + 2 * PAD);

  const title = meta.title?.trim() ?? "";
  const subtitle = meta.subtitle?.trim() ?? "";
  const headerH = title || subtitle ? PAD + (title ? 22 : 0) + (subtitle ? 18 : 0) + 8 : PAD;

  const columnH = (c: Column) =>
    (c.caption ? 22 : 0) + (c.legendRows.length ? c.legendRows.length * LEGEND_ROW + 6 : 0) + c.h;
  const bodyH = columns.reduce((m, c) => Math.max(m, columnH(c)), 0);
  const height = Math.ceil(headerH + bodyH + PAD);

  const out = document.createElement("canvas");
  out.width = Math.round(width * scale);
  out.height = Math.round(height * scale);
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("Canvas not available");
  ctx.scale(scale, scale);

  ctx.fillStyle = C.panel;
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = "alphabetic";

  /* ── Header band ── */
  let y = PAD;
  if (title) {
    ctx.font = `600 ${TITLE_PX}px ${SANS}`;
    ctx.fillStyle = C.ink;
    ctx.fillText(fitText(ctx, title, width - 2 * PAD), PAD, y + 15);
    y += 22;
  }
  if (subtitle) {
    ctx.font = `400 ${SUB_PX}px ${SANS}`;
    ctx.fillStyle = C.ink3;
    ctx.fillText(fitText(ctx, subtitle, width - 2 * PAD), PAD, y + 13);
    y += 18;
  }
  if (title || subtitle) {
    ctx.fillStyle = C.rule;
    ctx.fillRect(PAD, headerH - 1, width - 2 * PAD, 1);
  }

  /* ── Columns ── */
  let x = PAD;
  for (const col of columns) {
    let cy = headerH;
    if (col.caption) {
      ctx.font = `500 ${CAPTION_PX}px ${SANS}`;
      ctx.fillStyle = C.ink2;
      ctx.fillText(fitText(ctx, col.caption, col.w - 24), x + 12, cy + 16);
      cy += 22;
    }
    if (col.legendRows.length) {
      ctx.font = `400 ${LEGEND_PX}px ${SANS}`;
      cy += 6;
      for (const row of col.legendRows) {
        for (const cell of row) {
          const lx = x + 12 + cell.x;
          const midY = cy + LEGEND_ROW / 2 - 2;
          ctx.beginPath();
          ctx.arc(lx + 4, midY, 4, 0, Math.PI * 2);
          if (cell.item.hidden) {
            ctx.strokeStyle = cell.item.color;
            ctx.lineWidth = 1;
            ctx.stroke();
          } else {
            ctx.fillStyle = cell.item.color;
            ctx.fill();
          }
          ctx.fillStyle = cell.item.hidden ? C.ink3 : C.ink2;
          ctx.fillText(cell.item.label, lx + 14, midY + 4);
        }
        cy += LEGEND_ROW;
      }
    }

    ctx.drawImage(col.canvas, x, cy, col.w, col.h);
    for (const svg of layerSvgs(col.canvas)) {
      await drawSvgLayer(ctx, svg, x, cy, col.w, col.h, scale);
    }
    x += col.w + GAP;
  }

  const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Could not encode the image");
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = `${filename}.png`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
