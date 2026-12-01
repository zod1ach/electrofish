/**
 * What a run report says, section by section, built from the run and its
 * figures (already drawn, as PNG data URIs) into a `ReportDocument`.
 *
 *   Notes · Input · Options · Results · Figures · Derived views · Methods ·
 *   About the model · Provenance · How to cite
 *
 * Pure: drawing the figures needs a canvas and happens in
 * `lib/report/figures.ts`; this module only arranges what it is given.
 */

import { getAnalysis } from "@/lib/analyses";
import {
  AUTHORS_PLACEHOLDER,
  SOFTWARE_CITATION,
  VERSION_PLACEHOLDER,
  citationBibtex,
  citationText,
  citationYear,
  hasAuthors,
} from "@/lib/citation";
import { fmtNum } from "@/lib/plot-ops";
import { batchSweepParameters, isBatchSnapshot } from "@/lib/run-snapshot";
import type { BatchSummary, Run, RunItem, SingleRunResults } from "@/types/runs";
import {
  type FactRow,
  batchSummaryRows,
  inputKindLabel,
  inputRows,
  optionRows,
  provenanceFacts,
  resultLayout,
  routeSummaryTable,
  sentenceCase,
  sweptAxisRows,
} from "./facts";
import type { ReportBlock, ReportDocument, ReportImage, ReportSection } from "./html";
import { methodsParagraph } from "./methods";
import { EARTH_FIELD_NOT_INCLUDED, earthFieldLeftOut } from "@/lib/earth-field";

/** One of the run's plots, drawn. */
export interface ReportFigureInput {
  key: string;
  title: string;
  subtitle?: string;
  images: ReportImage[];
}

/** One derived view, drawn (or why it could not be). */
export interface ReportViewInput {
  /** "Slice", "Threshold", "Difference"… */
  kind: string;
  title: string;
  detail: string;
  /** Title of the plot it was made from. */
  sourceTitle: string;
  images: ReportImage[];
  facts?: [string, string][];
  error?: string;
}

export interface ReportInputs {
  run: Run;
  /** A batch run's member rows. */
  items?: RunItem[];
  figures: ReportFigureInput[];
  /** Plots that could not be drawn, and why. */
  figureProblems?: { title: string; reason: string }[];
  /** The derived views; null leaves the section out. */
  views?: ReportViewInput[] | null;
  generatedAt: Date;
  /** The app's version, for a run that recorded none. */
  appVersion?: string | null;
}

const STATUS_WORDS: Record<string, string> = {
  done: "Finished",
  error: "Failed",
  cancelled: "Stopped",
  running: "Running",
  queued: "Queued",
};

/** "9 October 2026, 14:03", or null for a missing or unreadable time. */
export function reportDate(iso: string | Date | null | undefined, withTime = true): string | null {
  if (!iso) return null;
  const date = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  });
}

function durationText(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  const total = Math.floor(ms / 1000);
  return total < 60 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(total / 60)} min ${String(total % 60).padStart(2, "0")} s`;
}

/** The version a report names: the run's own, else the running app's. */
export function reportVersion(run: Run, appVersion?: string | null): string {
  return run.provenance?.app_version?.trim() || appVersion?.trim() || VERSION_PLACEHOLDER;
}

/* ── Sections ── */

function inputSection(run: Run): ReportSection {
  const blocks: ReportBlock[] = [];
  const snapshot = run.input_snapshot;
  if (!snapshot) {
    blocks.push({ kind: "paragraph", text: "This run stored no input snapshot.", tone: "muted" });
  } else if (isBatchSnapshot(snapshot)) {
    const model = snapshot.cable_model_type === "dc_bipole" ? "DC cable" : "HVAC";
    blocks.push({
      kind: "paragraph",
      text: `Batch ${snapshot.name}${snapshot.tag ? ` (@${snapshot.tag})` : ""} of ${model} files, made from ${snapshot.parent_file_name}. Runs: ${snapshot.total_runs}.`,
    });
    blocks.push({ kind: "facts", title: "Fixed parameters", rows: inputRows(snapshot) });
    const axes = sweptAxisRows(snapshot);
    blocks.push(
      axes.length
        ? { kind: "facts", title: "Swept parameters", rows: axes }
        : { kind: "paragraph", text: "No parameter sweep: this batch varies by location and date.", tone: "muted" },
    );
  } else {
    const about: FactRow[] = [
      { key: "type", label: "Type", value: inputKindLabel(snapshot), plain: true },
      ...(snapshot.tag ? [{ key: "tag", label: "Tag", value: `@${snapshot.tag}` }] : []),
      ...(snapshot.category === "cable"
        ? [{ key: "magnetic", label: "Magnetic armour", value: snapshot.magnetic ? "On" : "Off", plain: true }]
        : []),
    ];
    const rows = inputRows(snapshot);
    blocks.push({
      kind: "facts",
      title: snapshot.name,
      rows: [...about, ...rows],
      note: rows.length ? undefined : "No parameters stored on this file.",
    });
  }
  if (run.secondary_snapshot) {
    const rows = inputRows(run.secondary_snapshot);
    blocks.push({
      kind: "facts",
      title: `Secondary input: ${run.secondary_snapshot.name}`,
      rows,
      note: rows.length ? undefined : "No parameters stored on this file.",
    });
  }
  blocks.push({
    kind: "paragraph",
    text: "The values are those the run was computed with, stored with it when it started.",
    tone: "muted",
  });
  return { id: "input", title: "Input", blocks };
}

function optionsSection(run: Run): ReportSection {
  const rows = optionRows(run);
  return {
    id: "options",
    title: "Options",
    blocks: rows.length ? [{ kind: "facts", rows }] : [{ kind: "paragraph", text: "Defaults only.", tone: "muted" }],
  };
}

function batchItemsTable(run: Run, items: RunItem[], summary: BatchSummary | null): ReportBlock | null {
  if (items.length === 0) return null;
  const labels: Record<string, { label: string; unit: string }> = {};
  for (const p of batchSweepParameters(run.input_snapshot)) labels[p.key] = { label: p.label || p.key, unit: p.unit ?? "" };
  const keys =
    summary?.swept_keys?.length
      ? summary.swept_keys
      : [...new Set(items.flatMap((item) => Object.keys(item.params ?? {})))];
  const value = (v: unknown) =>
    typeof v === "number" ? (Number.isFinite(v) ? fmtNum(v, 5) : "—") : v === null || v === undefined || v === "" ? "—" : String(v);
  const status: Record<string, string> = { done: "Done", error: "Failed", cancelled: "Cancelled", pending: "Pending", running: "Running" };
  const sorted = [...items].sort((a, b) => (a.run_number ?? 0) - (b.run_number ?? 0));
  return {
    kind: "table",
    title: "Runs",
    columns: [
      { label: "Run", numeric: true },
      ...keys.map((k) => ({ label: sentenceCase(labels[k]?.label ?? k), unit: labels[k]?.unit || undefined, numeric: true })),
      { label: "Peak |B|", unit: "µT", numeric: true },
      { label: "Peak |E|", unit: "V/m", numeric: true },
      { label: "Status" },
    ],
    rows: sorted.map((item) => [
      item.run_number == null ? "—" : String(item.run_number),
      ...keys.map((k) => {
        const raw = item.params?.[k];
        const n = Number(raw);
        return raw !== undefined && raw !== null && raw !== "" && Number.isFinite(n) ? value(n) : value(raw);
      }),
      value(item.peak_b),
      value(item.peak_e),
      item.error_message ? `${status[item.status] ?? item.status}: ${item.error_message}` : (status[item.status] ?? item.status),
    ]),
  };
}

function resultsSection(run: Run, items: RunItem[]): ReportSection {
  const blocks: ReportBlock[] = [];
  if (run.input_kind === "batch") {
    const summary = (run.results ?? null) as BatchSummary | null;
    const rows = batchSummaryRows(summary);
    if (rows.length) blocks.push({ kind: "facts", rows });
    const table = batchItemsTable(run, items, summary);
    if (table) blocks.push(table);
    if (blocks.length === 0) blocks.push({ kind: "paragraph", text: "This batch stored no results.", tone: "muted" });
    return { id: "results", title: "Results", blocks };
  }
  const results = (run.results ?? null) as SingleRunResults | null;
  const layout = resultLayout(results);
  if (earthFieldLeftOut(results as Record<string, unknown> | null)) {
    blocks.push({ kind: "paragraph", text: EARTH_FIELD_NOT_INCLUDED, tone: "muted" });
  }
  if (layout.headline) {
    blocks.push({
      kind: "headline",
      label: layout.headline.label,
      value: layout.headline.value,
      unit: layout.headline.unit,
      note: layout.definition ?? undefined,
    });
  } else if (layout.definition) {
    blocks.push({ kind: "paragraph", text: layout.definition, tone: "muted" });
  }
  for (const group of layout.groups) {
    blocks.push({ kind: "facts", title: group.title, rows: group.rows, note: group.note });
  }
  const table = routeSummaryTable(results);
  if (table) {
    blocks.push({
      kind: "table",
      title: table.title,
      columns: table.columns.map((c) => ({ label: c.label, unit: c.unit || undefined, numeric: c.numeric })),
      rows: table.rows,
      note: table.note,
    });
  }
  if (blocks.length === 0) blocks.push({ kind: "paragraph", text: "This run stored no headline numbers.", tone: "muted" });
  return { id: "results", title: "Results", blocks };
}

function figuresSection(inputs: ReportInputs, startAt: number): { section: ReportSection; next: number } {
  const blocks: ReportBlock[] = [];
  let number = startAt;
  for (const figure of inputs.figures) {
    if (figure.images.length === 0) continue;
    blocks.push({ kind: "figure", number: number++, images: figure.images, title: figure.title, detail: figure.subtitle });
  }
  const problems = inputs.figureProblems ?? [];
  if (problems.length) {
    blocks.push({
      kind: "list",
      title: "Plots that could not be drawn",
      items: problems.map((p) => `${p.title}: ${p.reason}`),
      tone: "caution",
    });
  }
  if (blocks.length === 0) {
    blocks.push({
      kind: "paragraph",
      text:
        inputs.run.input_kind === "batch"
          ? "A batch stores no plots of its own. Each member run can be opened and reported on by itself."
          : "This run stored no plots.",
      tone: "muted",
    });
  }
  return { section: { id: "figures", title: "Figures", blocks }, next: number };
}

function viewsSection(views: ReportViewInput[], startAt: number): ReportSection {
  const blocks: ReportBlock[] = [];
  let number = startAt;
  if (views.length === 0) {
    blocks.push({ kind: "paragraph", text: "This run has no derived views.", tone: "muted" });
  }
  for (const view of views) {
    const title = `${view.kind}: ${view.title}`;
    if (view.error || view.images.length === 0) {
      const reason = (view.error ?? "nothing to show").replace(/\.+$/, "");
      blocks.push({ kind: "paragraph", text: `${title}. Not drawn: ${reason}.`, tone: "caution" });
      continue;
    }
    blocks.push({
      kind: "figure",
      number: number++,
      images: view.images,
      title,
      detail: [`From ${view.sourceTitle}.`, view.detail ? `${view.detail}.` : ""].filter(Boolean).join(" "),
      facts: view.facts,
    });
  }
  return { id: "derived-views", title: "Derived views", blocks };
}

function modelSection(run: Run): ReportSection | null {
  const def = getAnalysis(run.analysis);
  if (!def) return null;
  const blocks: ReportBlock[] = [];
  if (def.method) blocks.push({ kind: "paragraph", text: def.method });
  if (def.assumptions?.length) blocks.push({ kind: "list", title: "Assumptions", items: def.assumptions });
  if (def.references?.length) {
    blocks.push({ kind: "list", title: "References", items: def.references.map((r) => (r.url ? `${r.text} ${r.url}` : r.text)) });
  }
  return blocks.length ? { id: "model", title: "About the model", blocks } : null;
}

function provenanceSection(run: Run): ReportSection {
  const facts = provenanceFacts(run);
  if (!facts) {
    return {
      id: "provenance",
      title: "Provenance",
      blocks: [{ kind: "paragraph", text: "Not recorded for this run: it predates provenance tracking.", tone: "muted" }],
    };
  }
  const blocks: ReportBlock[] = [];
  const recorded = reportDate(facts.recordedAt);
  if (recorded) blocks.push({ kind: "paragraph", text: `Recorded ${recorded}, when the run started.`, tone: "muted" });
  if (facts.warnings.length) blocks.push({ kind: "list", title: "Geometry warnings", items: facts.warnings, tone: "caution" });
  for (const group of facts.groups) blocks.push({ kind: "facts", title: group.title, rows: group.rows, note: group.note });
  return { id: "provenance", title: "Provenance", blocks };
}

function citeSection(run: Run, version: string): ReportSection {
  const year = citationYear([run.provenance?.recorded_at, run.finished_at, run.created_at]);
  const facts = { version, year };
  const blocks: ReportBlock[] = [
    { kind: "paragraph", text: "If these results are used in published work, please cite the software as follows." },
    { kind: "code", title: "Text", text: citationText(facts) },
    { kind: "code", title: "BibTeX", text: citationBibtex(facts) },
  ];
  if (!hasAuthors()) {
    blocks.push({
      kind: "paragraph",
      text: `The authors have not been filled in yet: replace ${AUTHORS_PLACEHOLDER} before citing.`,
      tone: "caution",
    });
  }
  return { id: "cite", title: "How to cite", blocks };
}

/* ── The document ── */

export function buildReport(inputs: ReportInputs): ReportDocument {
  const { run } = inputs;
  const def = getAnalysis(run.analysis);
  const version = reportVersion(run, inputs.appVersion);
  const ran = reportDate(run.finished_at ?? run.started_at ?? run.created_at);
  const duration = durationText(run.duration_ms);
  const status = STATUS_WORDS[run.status] ?? run.status;

  const sections: ReportSection[] = [];
  const notes = run.notes?.trim();
  if (notes) sections.push({ id: "notes", title: "Notes", blocks: notes.split(/\n{2,}/).map((text) => ({ kind: "paragraph", text })) });
  sections.push(inputSection(run), optionsSection(run), resultsSection(run, inputs.items ?? []));
  const { section: figures, next } = figuresSection(inputs, 1);
  sections.push(figures);
  if (inputs.views) sections.push(viewsSection(inputs.views, next));
  sections.push({ id: "methods", title: "Methods", blocks: [{ kind: "paragraph", text: methodsParagraph(run, inputs.appVersion) }] });
  const model = modelSection(run);
  if (model) sections.push(model);
  sections.push(provenanceSection(run), citeSection(run, version));

  return {
    title: run.name,
    subtitle: def?.label ?? run.analysis,
    description: def?.description ?? "",
    meta: [
      ...(ran ? [{ label: "Run", value: ran }] : []),
      { label: "Status", value: duration && run.status === "done" ? `${status} in ${duration}` : status },
      { label: "App version", value: version },
      { label: "Report made", value: reportDate(inputs.generatedAt) ?? "" },
    ],
    sections,
    footer: `Report made with ${SOFTWARE_CITATION.title} ${version}, ${reportDate(inputs.generatedAt, false) ?? ""}.`,
  };
}
