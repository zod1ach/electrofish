/**
 * Report: a finished run as one self-contained HTML document, to save or to
 * print (and so to save as PDF).
 *
 *   ┌ Report of HVAC cable · Cross-section field map · #3 ─────────── ✕ ┐
 *   │ What the report holds, in one line                               │
 *   │ [✓] Include derived views 4      Figure resolution  150 | 200 dpi │
 *   │ Drawing figure 7 of 19: |B| field magnitude                      │
 *   │ ▓▓▓▓▓▓▓░░░░░░░░░░░░                                              │
 *   ├──────────────────────────────────────────────────────────────────┤
 *   │                          Download HTML   Print or save as PDF    │
 *   └──────────────────────────────────────────────────────────────────┘
 *
 * The document is built as soon as the dialog opens, and again when an option
 * changes: every stored plot drawn by the figure editor's renderer on a white
 * page, the derived views computed from the stored plots as the Plots tab
 * does, the results, inputs, options, methods, model notes, provenance and
 * citation (`lib/report/build.ts`). Large maps take a moment, so the progress
 * is shown figure by figure.
 */

import { useEffect, useRef, useState } from "react";
import { Check, FileText, Loader2, Printer, FileDown } from "lucide-react";
import { ModalShell } from "@/components/ui/modal-shell";
import { computeDerivedView } from "@/components/run/run-derived-views";
import type { PlotData } from "@/components/plot/types";
import { fetchAppVersion } from "@/lib/citation";
import { describeView, thresholdFacts } from "@/lib/derived-views";
import { splitLabel } from "@/lib/plot-ops";
import { buildReport, type ReportFigureInput, type ReportViewInput } from "@/lib/report/build";
import { REPORT_DPI, drawReportFigure, fontsReady, nextFrame, withRunColourScale, type ReportDpi } from "@/lib/report/figures";
import { renderReportHtml, type ReportImage } from "@/lib/report/html";
import { downloadHtml, formatBytes, htmlBytes, printHtml, reportFileName } from "@/lib/report/output";
import { cachedRunViews, getRunCached } from "@/lib/runs";
import { plotPhrase } from "@/lib/text-case";
import { cn } from "@/lib/utils";
import type { Run, RunItem, RunPlots } from "@/types/runs";
import type { ViewRecipe } from "@/types/views";

/* ── Button ── */

export interface RunReportButtonProps {
  run: Run;
  items: RunItem[];
  projectId: string;
}

/** "Report" in the output's tab row; shown for a finished run. */
export function RunReportButton({ run, items, projectId }: RunReportButtonProps) {
  const [open, setOpen] = useState(false);
  if (run.status !== "done") return null;
  return (
    <>
      <button
        type="button"
        className="ui-btn ui-btn-ghost ui-btn-sm"
        onClick={() => setOpen(true)}
        data-tip="Make one document of this run with its inputs, results, figures and methods, to save as HTML or print to PDF."
        data-tour="report"
      >
        <FileText className="h-3.5 w-3.5" aria-hidden />
        Report
      </button>
      {open && <RunReportDialog run={run} items={items} projectId={projectId} onClose={() => setOpen(false)} />}
    </>
  );
}

/* ── Dialog ── */

type Phase =
  | { kind: "building"; done: number; total: number; label: string }
  | { kind: "ready"; html: string; bytes: number; figures: number; problems: number }
  | { kind: "error"; message: string };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function viewRecipes(run: Run): ViewRecipe[] {
  return cachedRunViews(run.id) ?? run.views ?? [];
}

/** The other runs the compare views refer to; null for one that could not be loaded. */
async function loadOtherRuns(projectId: string, recipes: ViewRecipe[]): Promise<Record<string, Run | null>> {
  const ids = new Set<string>();
  for (const r of recipes) {
    if (r.kind === "compare-lines") r.others.forEach((id) => ids.add(id));
    else if (r.kind === "compare-diff" || r.kind === "compare-side") ids.add(r.other);
  }
  const out: Record<string, Run | null> = {};
  for (const id of ids) {
    try {
      out[id] = await getRunCached(projectId, id);
    } catch {
      out[id] = null;
    }
  }
  return out;
}

interface RunReportDialogProps extends RunReportButtonProps {
  onClose: () => void;
}

function RunReportDialog({ run, items, projectId, onClose }: RunReportDialogProps) {
  const recipeCount = viewRecipes(run).length;
  const [includeViews, setIncludeViews] = useState(recipeCount > 0);
  const [dpi, setDpi] = useState<ReportDpi>(150);
  const [phase, setPhase] = useState<Phase>({ kind: "building", done: 0, total: 0, label: "" });
  const [printing, setPrinting] = useState(false);
  const [outputError, setOutputError] = useState<string | null>(null);
  const token = useRef(0);

  useEffect(() => {
    const mine = ++token.current;
    const alive = () => mine === token.current;
    setOutputError(null);
    setPhase({ kind: "building", done: 0, total: 0, label: "" });

    const build = async () => {
      const appVersion = run.provenance?.app_version ? null : await fetchAppVersion();
      await fontsReady();
      const plots: RunPlots = withRunColourScale(run.plots ?? {}, run.options?.colorscale);
      const entries = Object.entries(plots);

      const recipes = includeViews ? viewRecipes(run) : [];
      const otherRuns = recipes.length ? await loadOtherRuns(projectId, recipes) : {};
      const derived = recipes.map((recipe) => ({
        recipe,
        view: computeDerivedView(recipe, plots, run.name, otherRuns),
        words: describeView(recipe, plots, run.name, otherRuns),
      }));
      if (!alive()) return;

      const total = entries.length + derived.reduce((n, d) => n + (d.view.plot ? (d.view.secondary ? 2 : 1) : 0), 0);
      let done = 0;
      const draw = async (plot: PlotData, label: string, pair = false): Promise<ReportImage> => {
        setPhase({ kind: "building", done, total, label });
        await nextFrame();
        try {
          return drawReportFigure(plot, dpi, label, pair);
        } finally {
          done += 1;
        }
      };

      const figures: ReportFigureInput[] = [];
      const figureProblems: { title: string; reason: string }[] = [];
      for (const [key, plot] of entries) {
        if (!alive()) return;
        const title = plotPhrase(plot, plot.title || key);
        try {
          const image = await draw(plot, title);
          figures.push({ key, title, subtitle: plotPhrase(plot, plot.subtitle) || undefined, images: [image] });
        } catch (e) {
          figureProblems.push({ title, reason: message(e) });
        }
      }

      let views: ReportViewInput[] | null = null;
      if (includeViews) {
        views = [];
        for (const { recipe, view, words } of derived) {
          if (!alive()) return;
          const source = plots[recipe.source];
          const entry: ReportViewInput = {
            kind: words.kind,
            title: words.title,
            detail: words.detail,
            sourceTitle: source ? plotPhrase(source, source.title || recipe.source) : recipe.source,
            images: [],
          };
          if (!view.plot) {
            entry.error = view.error ?? "The compared run could not be loaded";
          } else {
            try {
              if (view.secondary) {
                const other = recipe.kind === "compare-side" ? (otherRuns[recipe.other]?.name ?? "Other run") : "";
                entry.images = [
                  { ...(await draw(view.plot, `${words.title}, ${run.name}`, true)), label: run.name },
                  { ...(await draw(view.secondary, `${words.title}, ${other}`, true)), label: other },
                ];
              } else {
                entry.images = [await draw(view.plot, words.title)];
              }
              if (view.stats && source) entry.facts = thresholdFacts(view.stats, splitLabel(source.zlabel).unit);
            } catch (e) {
              entry.images = [];
              entry.error = message(e);
            }
          }
          views.push(entry);
        }
      }
      if (!alive()) return;

      const doc = buildReport({ run, items, figures, figureProblems, views, generatedAt: new Date(), appVersion });
      const html = renderReportHtml(doc);
      if (!alive()) return;
      const drawn = figures.length + (views ?? []).filter((v) => v.images.length > 0).length;
      setPhase({ kind: "ready", html, bytes: htmlBytes(html), figures: drawn, problems: figureProblems.length });
    };

    build().catch((e) => {
      if (alive()) setPhase({ kind: "error", message: message(e) });
    });
    return () => {
      token.current += 1;
    };
  }, [run, items, projectId, includeViews, dpi]);

  const ready = phase.kind === "ready" ? phase : null;

  const download = () => {
    if (!ready) return;
    try {
      downloadHtml(ready.html, reportFileName(run.name));
    } catch (e) {
      setOutputError(message(e));
    }
  };

  const print = async () => {
    if (!ready) return;
    setPrinting(true);
    setOutputError(null);
    try {
      await printHtml(ready.html);
    } catch (e) {
      setOutputError(message(e));
    } finally {
      setPrinting(false);
    }
  };

  return (
    <ModalShell
      open
      onClose={onClose}
      title={`Report of ${run.name}`}
      description="One document with the input, options and results, every plot as a figure, the methods, the model's assumptions and references, the provenance record and how to cite the software. Light pages, sized for A4."
      size="lg"
      className="max-w-[min(640px,94vw)]"
      footer={
        <>
          <button
            type="button"
            className="ui-btn ui-btn-ghost mr-auto"
            onClick={onClose}
            data-tip="Close this dialog without saving the report."
          >
            Close
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-secondary"
            onClick={download}
            disabled={!ready}
            title={ready ? `Save ${reportFileName(run.name)}` : undefined}
            data-tip={
              ready
                ? "Save the report as one HTML file with the figures inside. It opens in any web browser."
                : "The report is still being made."
            }
          >
            <FileDown className="h-4 w-4" aria-hidden />
            Download HTML
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-primary"
            onClick={() => void print()}
            disabled={!ready || printing}
            data-tip={
              ready
                ? "Open the print dialog. Choose Save as PDF there for a PDF file."
                : "The report is still being made."
            }
          >
            {printing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Printer className="h-4 w-4" aria-hidden />}
            Print or save as PDF
          </button>
        </>
      }
    >
      <div className="min-w-0 space-y-5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-8 gap-y-3">
          <button
            type="button"
            role="checkbox"
            aria-checked={includeViews}
            disabled={recipeCount === 0}
            onClick={() => setIncludeViews((v) => !v)}
            data-tip={
              recipeCount === 0
                ? "This run has no derived views. Slices, thresholds and comparisons you add appear here."
                : "Add the run's derived views (slices, thresholds and comparisons) to the report as figures."
            }
            className="flex min-w-0 items-center gap-2.5 py-1 text-left disabled:opacity-40"
          >
            <span
              aria-hidden="true"
              className={cn(
                "flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border",
                includeViews ? "border-signal bg-signal text-signal-ink" : "border-ink-3 bg-sunken",
              )}
            >
              {includeViews && <Check className="h-3 w-3" strokeWidth={3} />}
            </span>
            <span className="whitespace-nowrap text-body text-ink">Include derived views</span>
            <span className="ui-num text-meta text-ink-3">{recipeCount}</span>
          </button>

          <div className="flex shrink-0 items-center gap-2">
            <span
              className="ui-label"
              title="Figure resolution"
              data-tip="Dots per inch of the figures in the report. Higher is sharper when printed but makes a larger file."
            >
              Figure resolution
            </span>
            <div className="ui-segmented" role="group" aria-label="Figure resolution">
              {REPORT_DPI.map((value) => (
                <button
                  key={value}
                  type="button"
                  className="ui-segment"
                  aria-pressed={dpi === value}
                  onClick={() => setDpi(value)}
                  data-tip={
                    value === 150
                      ? "Draw the figures at 150 dpi. Fine on screen and keeps the file small."
                      : `Draw the figures at ${value} dpi. Sharper when printed, larger file.`
                  }
                >
                  <span className="ui-num">{value}</span> dpi
                </button>
              ))}
            </div>
          </div>
        </div>

        <ReportStatus phase={phase} />

        {outputError && (
          <p className="rounded-md border border-alert/40 bg-alert/5 px-3 py-2 text-body text-alert">{outputError}</p>
        )}
      </div>
    </ModalShell>
  );
}

function ReportStatus({ phase }: { phase: Phase }) {
  if (phase.kind === "error") {
    return (
      <p role="alert" className="rounded-md border border-alert/40 bg-alert/5 px-3 py-2 text-body text-alert">
        The report could not be made: {phase.message}
      </p>
    );
  }
  if (phase.kind === "ready") {
    return (
      <div role="status" className="ui-well space-y-1 px-3 py-2.5">
        <p className="flex min-w-0 items-center gap-2 text-body text-ink">
          <Check className="h-4 w-4 shrink-0 text-good" aria-hidden />
          <span className="min-w-0 truncate">
            Ready. Figures: <span className="ui-num">{phase.figures}</span>. Size:{" "}
            <span className="ui-num">{formatBytes(phase.bytes)}</span>.
          </span>
        </p>
        {phase.problems > 0 && (
          <p className="ui-help text-caution">
            Some plots could not be drawn. The report lists them under Figures.
          </p>
        )}
      </div>
    );
  }
  const pct = phase.total > 0 ? Math.round((100 * phase.done) / phase.total) : 0;
  const text =
    phase.total > 0 ? `Drawing figure ${Math.min(phase.done + 1, phase.total)} of ${phase.total}` : "Preparing the report…";
  return (
    <div role="status" aria-live="polite" className="ui-well space-y-2 px-3 py-2.5">
      <p className="flex min-w-0 items-center gap-2 text-body text-ink-2">
        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-ink-3" aria-hidden />
        <span className="shrink-0 whitespace-nowrap">{text}</span>
        {phase.label && (
          <span className="ui-truncate text-ink-3" title={phase.label}>
            {phase.label}
          </span>
        )}
      </p>
      <div className="h-1 w-full overflow-hidden rounded-full bg-rule">
        <div className="h-full rounded-full bg-ink-2 transition-[width] duration-200" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
