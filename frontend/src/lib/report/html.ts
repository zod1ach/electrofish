/**
 * A run report as one self-contained HTML document.
 *
 * The document is described as data first (`ReportDocument`: sections of
 * paragraphs, key/value tables, tables, figures and code blocks) and written
 * out here, so what a report says can be tested without a browser and the
 * markup has a single source. Every text is escaped; figures are PNG data
 * URIs, so the file needs nothing else to open, print or archive.
 *
 * The stylesheet is light whatever the app's theme, sized for A4 with print
 * margins, keeps figures and table rows whole across pages, and repeats a
 * table's heading on each page it spans.
 */

import type { FactRow } from "./facts";

/* ── The document ── */

export interface ReportImage {
  /** `data:image/png;base64,…`. */
  src: string;
  /** Printed width and height, mm. */
  widthMm: number;
  heightMm: number;
  alt: string;
  /** Caption over this image when a figure has two side by side. */
  label?: string;
}

export type ReportBlock =
  | { kind: "paragraph"; text: string; tone?: "muted" | "caution" }
  | { kind: "facts"; title?: string; rows: FactRow[]; note?: string }
  | { kind: "headline"; label: string; value: string; unit?: string; note?: string }
  | { kind: "list"; title?: string; items: string[]; tone?: "caution" }
  | {
      kind: "table";
      title?: string;
      columns: { label: string; unit?: string; numeric?: boolean }[];
      rows: string[][];
      note?: string;
    }
  | {
      kind: "figure";
      number: number;
      images: ReportImage[];
      title: string;
      /** A second line of the caption (the plot's subtitle, a view's detail). */
      detail?: string;
      /** Label and value pairs under the caption (a threshold's share and area). */
      facts?: [string, string][];
    }
  | { kind: "code"; title?: string; text: string };

export interface ReportSection {
  id: string;
  title: string;
  blocks: ReportBlock[];
}

export interface ReportDocument {
  /** The run's name. */
  title: string;
  /** The analysis, e.g. "Cross-section field map". */
  subtitle: string;
  /** One line: what the analysis produces. */
  description: string;
  /** Short facts under the title: date, version, status. */
  meta: { label: string; value: string }[];
  sections: ReportSection[];
  /** The last line of the document. */
  footer: string;
}

/* ── Escaping ── */

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Text made safe for HTML content and attribute values. */
export function escapeHtml(text: string | number | null | undefined): string {
  return String(text ?? "").replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
}

/** Only PNG/JPEG data URIs are embedded; anything else is dropped. */
export function safeImageSrc(src: string): string | null {
  return /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(src) ? src : null;
}

/** Millimetres for a CSS length, rounded so the markup stays short. */
const mm = (value: number) => `${Math.round(value * 10) / 10}mm`;

/* ── Blocks ── */

function valueCell(row: FactRow): string {
  const cls = [row.plain ? "" : "num", row.muted ? "muted" : ""].filter(Boolean).join(" ");
  const unit = row.unit ? ` <span class="unit">${escapeHtml(row.unit)}</span>` : "";
  return `<td${cls ? ` class="${cls}"` : ""}>${escapeHtml(row.value)}${unit}</td>`;
}

/** Key/value rows; long lists go two pairs to a line to keep the page short. */
function factsHtml(rows: FactRow[]): string {
  const pairs = rows.length > 8 ? 2 : 1;
  const lines: string[] = [];
  for (let i = 0; i < rows.length; i += pairs) {
    const cells = rows
      .slice(i, i + pairs)
      .map((row) => `<th scope="row">${escapeHtml(row.label)}</th>${valueCell(row)}`)
      .join("");
    lines.push(`<tr>${cells}</tr>`);
  }
  return `<table class="facts${pairs === 2 ? " two" : ""}"><tbody>${lines.join("")}</tbody></table>`;
}

function tableHtml(block: Extract<ReportBlock, { kind: "table" }>): string {
  const head = block.columns
    .map((c) => {
      const unit = c.unit ? ` <span class="unit">${escapeHtml(c.unit)}</span>` : "";
      return `<th scope="col"${c.numeric ? ' class="num"' : ""}>${escapeHtml(c.label)}${unit}</th>`;
    })
    .join("");
  const body = block.rows
    .map(
      (row) =>
        `<tr>${row.map((cell, i) => `<td${block.columns[i]?.numeric ? ' class="num"' : ""}>${escapeHtml(cell)}</td>`).join("")}</tr>`,
    )
    .join("");
  return `<table class="data"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function figureHtml(block: Extract<ReportBlock, { kind: "figure" }>): string {
  const images = block.images
    .map((image) => {
      const src = safeImageSrc(image.src);
      if (!src) return "";
      const label = image.label ? `<div class="panel-label">${escapeHtml(image.label)}</div>` : "";
      const width = block.images.length > 1 ? "" : ` style="width:${mm(image.widthMm)}"`;
      return `<div class="panel">${label}<img src="${src}" alt="${escapeHtml(image.alt)}"${width}></div>`;
    })
    .join("");
  const detail = block.detail ? ` <span class="detail">${escapeHtml(block.detail)}</span>` : "";
  const facts = block.facts?.length
    ? `<span class="figure-facts">${block.facts
        .map(([label, value]) => `${escapeHtml(label)}: <span class="num">${escapeHtml(value)}</span>`)
        .join("; ")}.</span>`
    : "";
  return (
    `<figure id="figure-${block.number}"><div class="panels${block.images.length > 1 ? " pair" : ""}">${images}</div>` +
    `<figcaption><b>Figure ${block.number}.</b> ${escapeHtml(block.title)}.${detail}${facts ? ` ${facts}` : ""}</figcaption></figure>`
  );
}

function blockHtml(block: ReportBlock): string {
  switch (block.kind) {
    case "paragraph":
      return `<p${block.tone ? ` class="${block.tone}"` : ""}>${escapeHtml(block.text)}</p>`;
    case "facts":
      return [
        block.title ? `<h3>${escapeHtml(block.title)}</h3>` : "",
        block.rows.length ? factsHtml(block.rows) : "",
        block.note ? `<p class="muted">${escapeHtml(block.note)}</p>` : "",
      ].join("");
    case "headline": {
      const unit = block.unit ? ` <span class="unit">${escapeHtml(block.unit)}</span>` : "";
      return (
        `<div class="headline"><div class="headline-label">${escapeHtml(block.label)}</div>` +
        `<div class="headline-value num">${escapeHtml(block.value)}${unit}</div>` +
        (block.note ? `<p class="muted">${escapeHtml(block.note)}</p>` : "") +
        `</div>`
      );
    }
    case "list":
      return (
        (block.title ? `<h3>${escapeHtml(block.title)}</h3>` : "") +
        `<ul${block.tone ? ` class="${block.tone}"` : ""}>${block.items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`
      );
    case "table":
      return [
        block.title ? `<h3>${escapeHtml(block.title)}</h3>` : "",
        tableHtml(block),
        block.note ? `<p class="muted">${escapeHtml(block.note)}</p>` : "",
      ].join("");
    case "figure":
      return figureHtml(block);
    case "code":
      return (block.title ? `<h3>${escapeHtml(block.title)}</h3>` : "") + `<pre>${escapeHtml(block.text)}</pre>`;
  }
}

/* ── Stylesheet ── */

export const REPORT_CSS = `
@page { size: A4; margin: 16mm 15mm 18mm; }
:root { color-scheme: light; }
* { box-sizing: border-box; }
html { background: #ffffff; }
body {
  margin: 0 auto; max-width: 180mm; padding: 14mm 0 18mm;
  font: 10pt/1.45 "Segoe UI", Arial, Helvetica, sans-serif; color: #141414; background: #ffffff;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
header.report-head { border-bottom: 0.6pt solid #141414; padding-bottom: 4mm; margin-bottom: 2mm; }
.kicker { font-size: 9pt; color: #555555; margin: 0 0 1mm; }
h1 { font-size: 19pt; line-height: 1.2; font-weight: 600; margin: 0 0 1.5mm; overflow-wrap: anywhere; }
.subtitle { font-size: 11.5pt; margin: 0 0 1mm; }
.description { color: #444444; margin: 0 0 3mm; }
dl.meta { display: flex; flex-wrap: wrap; gap: 1mm 7mm; margin: 0; font-size: 9pt; }
dl.meta div { display: flex; gap: 1.5mm; }
dl.meta dt { color: #555555; }
dl.meta dd { margin: 0; }
nav.contents { font-size: 9pt; color: #444444; margin: 3mm 0 0; }
nav.contents a { color: inherit; text-decoration: none; margin-right: 4mm; }
h2 {
  font-size: 13pt; font-weight: 600; margin: 9mm 0 3mm; padding-bottom: 1.2mm;
  border-bottom: 0.4pt solid #b4b4b4; break-after: avoid; page-break-after: avoid;
}
h3 { font-size: 10pt; font-weight: 600; margin: 4.5mm 0 1.5mm; break-after: avoid; page-break-after: avoid; }
p { margin: 0 0 2.5mm; }
.muted { color: #555555; }
.caution { color: #7a4f00; }
.num { font-variant-numeric: tabular-nums; }
.unit { color: #666666; }
table { border-collapse: collapse; width: 100%; font-size: 9pt; margin: 0 0 3mm; }
thead { display: table-header-group; }
tr { break-inside: avoid; page-break-inside: avoid; }
th, td { padding: 1.1mm 2mm; border-bottom: 0.3pt solid #dcdcdc; text-align: left; vertical-align: top; }
table.facts th { font-weight: 400; color: #444444; width: 55%; }
table.facts td { text-align: right; }
table.facts.two th { width: 30%; }
table.facts.two td { width: 20%; }
table.facts.two td + th { padding-left: 6mm; }
table.data th { font-weight: 600; font-size: 8.5pt; border-bottom: 0.6pt solid #888888; }
table.data th.num, table.data td.num { text-align: right; }
.headline { border: 0.4pt solid #c8c8c8; border-radius: 1.5mm; padding: 3mm 4mm; margin: 0 0 3mm; break-inside: avoid; }
.headline-label { font-size: 9pt; color: #444444; }
.headline-value { font-size: 18pt; font-weight: 600; margin: 0.5mm 0 1mm; }
.headline .unit { font-size: 12pt; font-weight: 400; }
ul { margin: 0 0 3mm; padding-left: 5mm; }
li { margin: 0 0 1.2mm; }
figure { margin: 5mm 0 6mm; break-inside: avoid; page-break-inside: avoid; }
.panels { text-align: center; }
.panels.pair { display: flex; gap: 4mm; justify-content: center; }
.panels.pair .panel { flex: 1 1 0; min-width: 0; }
.panel img { max-width: 100%; height: auto; }
.panel-label { font-size: 8.5pt; color: #444444; margin: 0 0 1mm; }
figcaption { font-size: 9pt; color: #222222; margin-top: 2mm; }
figcaption .detail { color: #555555; }
.figure-facts { color: #333333; }
pre {
  white-space: pre-wrap; overflow-wrap: anywhere; font: 8.5pt/1.45 Consolas, "Courier New", monospace;
  background: #f4f4f4; border: 0.3pt solid #dddddd; border-radius: 1mm; padding: 3mm; margin: 0 0 3mm;
  break-inside: avoid; page-break-inside: avoid;
}
footer.report-foot { margin-top: 10mm; padding-top: 2mm; border-top: 0.4pt solid #b4b4b4; font-size: 8.5pt; color: #555555; }
@media screen { body { padding-left: 6mm; padding-right: 6mm; } }
@media print {
  body { max-width: none; padding: 0; }
  nav.contents { display: none; }
  h2 { break-before: auto; }
}
`;

/* ── Document ── */

/** The report as a complete HTML document. */
export function renderReportHtml(doc: ReportDocument): string {
  const meta = doc.meta
    .map((m) => `<div><dt>${escapeHtml(m.label)}</dt><dd>${escapeHtml(m.value)}</dd></div>`)
    .join("");
  const contents = doc.sections
    .map((s) => `<a href="#${escapeHtml(s.id)}">${escapeHtml(s.title)}</a>`)
    .join("");
  const sections = doc.sections
    .map(
      (s) =>
        `<section id="${escapeHtml(s.id)}"><h2>${escapeHtml(s.title)}</h2>${s.blocks.map(blockHtml).join("\n")}</section>`,
    )
    .join("\n");
  return [
    "<!doctype html>",
    '<html lang="en-GB">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<meta name="generator" content="${escapeHtml(doc.footer)}">`,
    `<title>${escapeHtml(doc.title)}</title>`,
    `<style>${REPORT_CSS}</style>`,
    "</head>",
    "<body>",
    '<header class="report-head">',
    '<p class="kicker">Run report</p>',
    `<h1>${escapeHtml(doc.title)}</h1>`,
    `<p class="subtitle">${escapeHtml(doc.subtitle)}</p>`,
    doc.description ? `<p class="description">${escapeHtml(doc.description)}</p>` : "",
    `<dl class="meta">${meta}</dl>`,
    contents ? `<nav class="contents">${contents}</nav>` : "",
    "</header>",
    sections,
    `<footer class="report-foot">${escapeHtml(doc.footer)}</footer>`,
    "</body>",
    "</html>",
  ]
    .filter(Boolean)
    .join("\n");
}
