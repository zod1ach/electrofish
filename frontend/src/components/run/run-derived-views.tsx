/**
 * Derived views: the slices, thresholds and comparisons made from a run's
 * plots, under the gallery.
 *
 *   Derived views  3   Slices, thresholds and comparisons of this run's plots, saved with the run
 *   From |B| field magnitude                                        Analyse this plot
 *   ┌ Slice  |B| along y = 0.25 m ──── Edit Remove ┐ ┌ Threshold  |B| above 200 µT ── Edit Remove ┐
 *
 * The views are grouped under the plot they came from, in the gallery's
 * order. Each card names what it shows in words (`describeView`), and can be
 * edited in the Analyse dialog or removed. A view just made or edited is
 * scrolled into sight and outlined for a moment, so the result of "Add to
 * derived views" is never out of view.
 *
 * Every card is computed again from the stored plots on each render; only the
 * recipe is kept, a few dozen bytes against a heatmap's megabytes. A view can
 * fail for honest reasons (its plot is gone, the compared run was deleted, two
 * maps no longer match): it then shows the reason, with Edit and Remove.
 */

import { useEffect, useMemo, useState, type ComponentType } from "react";
import { Filter, GitCompare, Loader2, Pencil, ScanSearch, Scissors, Trash2 } from "lucide-react";
import {
  diffHeatmaps,
  isZeroDifference,
  overlayLines,
  sharedRange,
  sliceHeatmap,
  splitLabel,
  thresholdHeatmap,
} from "@/lib/plot-ops";
import { describeView, groupBySource, thresholdFacts, type AnalyseTool, type ViewDescription } from "@/lib/derived-views";
import { phraseCase } from "@/lib/text-case";
import { cn } from "@/lib/utils";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";
import { RunPlotCard } from "@/components/run/run-plot-card";
import { FACT_TIPS } from "@/components/run/analyse-settings";
import { Select, toGroup } from "@/components/ui/select";
import { galleryCardHeight, plotGridColumns, useElementWidth } from "@/components/plot/use-element-width";
import type { PlotData } from "@/components/D3Plot";
import type { Run, RunPlots } from "@/types/runs";
import type { DerivedView, ThresholdStats, ViewRecipe } from "@/types/views";

const MISSING_RUN = "The compared run is no longer available.";
const GRID_MISMATCH =
  "The two maps have different windows or meshes. Re-run one with the same window and mesh to compare them point by point.";

/* ── Computation ── */

/** Marker for "the compare target has not been fetched yet". */
export interface PendingDerivedView extends DerivedView {
  loading?: boolean;
  /**
   * A `compare-diff` whose every value is zero (within the float noise floor).
   * The heatmap still renders — a flat diverging map is the honest picture —
   * but on its own it reads like a bug, so the card says so in words.
   */
  zeroDiff?: boolean;
}

/**
 * Evaluate one recipe against the current plots.
 *
 * `otherRuns` is the resolution map from `use-run-views`: a key that is absent
 * means "still loading", a `null` value means the run is gone.
 *
 * The text of what it makes is final: it comes from the run's plots, already
 * cased, and from run names, which stay as they were typed.
 */
export function computeDerivedView(
  recipe: ViewRecipe,
  plots: RunPlots,
  runName: string,
  otherRuns: Record<string, Run | null>,
): PendingDerivedView {
  const view = evaluate(recipe, plots, runName, otherRuns);
  if (view.plot) view.plot = { ...view.plot, verbatim: true };
  if (view.secondary) view.secondary = { ...view.secondary, verbatim: true };
  return view;
}

function evaluate(
  recipe: ViewRecipe,
  plots: RunPlots,
  runName: string,
  otherRuns: Record<string, Run | null>,
): PendingDerivedView {
  const source = plots[recipe.source] ?? null;
  if (!source) {
    return { recipe, plot: null, error: "This plot is no longer in the run." };
  }

  if (recipe.kind === "slice") {
    if (source.type !== "heatmap") {
      return { recipe, plot: null, error: "Only a map can be sliced." };
    }
    return { recipe, plot: sliceHeatmap(source, recipe) };
  }

  if (recipe.kind === "threshold") {
    if (source.type !== "heatmap") {
      return { recipe, plot: null, error: "Only a map can be thresholded." };
    }
    const { plot, stats } = thresholdHeatmap(source, recipe);
    return { recipe, plot, stats };
  }

  /* ── Compare ── */

  const ids = recipe.kind === "compare-lines" ? recipe.others : [recipe.other];
  if (ids.some((id) => !(id in otherRuns))) return { recipe, plot: null, loading: true };
  if (ids.some((id) => otherRuns[id] === null)) {
    return { recipe, plot: null, error: MISSING_RUN };
  }

  const resolved = ids.map((id) => otherRuns[id] as Run);
  const missingKey = resolved.find((other) => !(other.plots ?? {})[recipe.source]);
  if (missingKey) {
    return { recipe, plot: null, error: `${missingKey.name} no longer has this plot.` };
  }

  if (recipe.kind === "compare-lines") {
    return {
      recipe,
      plot: overlayLines([
        { plot: source, label: runName },
        ...resolved.map((other) => ({
          plot: (other.plots as RunPlots)[recipe.source],
          label: other.name,
        })),
      ]),
    };
  }

  const otherPlot = (resolved[0].plots as RunPlots)[recipe.source];

  if (recipe.kind === "compare-diff") {
    const plot = diffHeatmaps(source, otherPlot, { a: runName, b: resolved[0].name });
    if (!plot) return { recipe, plot: null, error: GRID_MISMATCH };
    return { recipe, plot, zeroDiff: isZeroDifference(plot, source) };
  }

  const [left, right] = sharedRange(source, otherPlot);
  return {
    recipe,
    plot: { ...left, title: `${left.title} · ${runName}` },
    secondary: { ...right, title: `${right.title} · ${resolved[0].name}` },
  };
}

/* ── Pieces ── */

/**
 * Filename stem for a derived card's CSV and PNG. Two slices of one map must
 * not collide, so the position goes in.
 */
export function viewKey(recipe: ViewRecipe): string {
  switch (recipe.kind) {
    case "slice": {
      const at =
        recipe.mode === "ray"
          ? `t${recipe.theta ?? 0}`
          : recipe.mode === "circle"
            ? `r${recipe.r ?? 1}`
            : `${recipe.c ?? 0}`;
      return `slice-${recipe.source}-${recipe.mode}-${at}`;
    }
    case "threshold":
      return `threshold-${recipe.source}-${recipe.op}-${recipe.value}`;
    default:
      return `${recipe.kind}-${recipe.source}`;
  }
}

const KIND_TIPS: Record<ViewDescription["kind"], string> = {
  Slice: "A profile of the values read along a line, a ray or a circle across the source map.",
  Threshold: "The source map with only the area that passes a level coloured.",
  Overlay: "The same plot from several runs drawn on one set of axes.",
  Difference: "This run's map minus another run's, point by point.",
  "Side by side": "This run's map and another run's, drawn next to each other on one colour range.",
};

const KIND_ICONS: Record<ViewDescription["kind"], ComponentType<{ className?: string }>> = {
  Slice: Scissors,
  Threshold: Filter,
  Overlay: GitCompare,
  Difference: GitCompare,
  "Side by side": GitCompare,
};

/** The kind of a view, as a badge on its card. */
function KindBadge({ kind }: { kind: ViewDescription["kind"] }) {
  const Icon = KIND_ICONS[kind];
  return (
    <span className="ui-chip shrink-0 gap-1" data-tip={KIND_TIPS[kind]}>
      <Icon className="h-3 w-3" aria-hidden />
      {kind}
    </span>
  );
}

function StatsFooter({ stats, plot }: { stats: ThresholdStats; plot: PlotData | null }) {
  const items = thresholdFacts(stats, splitLabel(plot?.zlabel).unit);
  return (
    <dl className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
      {items.map(([label, value]) => (
        <div key={label} className="flex items-baseline gap-1.5 whitespace-nowrap">
          <dt className="text-label text-ink-3" data-tip={FACT_TIPS[label]}>
            {label}
          </dt>
          <dd className="ui-num text-label text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const TOOL_TIPS: Record<AnalyseTool, string> = {
  slice: "Open the Analyse dialog to read the chosen map along a line, a ray or a circle.",
  threshold: "Open the Analyse dialog to show where the chosen map passes a level.",
  compare: "Open the Analyse dialog to set the chosen plot against the same plot from another run.",
};

const TOOLS: { tool: AnalyseTool; name: string; detail: string; icon: ComponentType<{ className?: string }> }[] = [
  { tool: "slice", name: "Slice", detail: "The values along a line, a ray or a circle across a map", icon: Scissors },
  { tool: "threshold", name: "Threshold", detail: "The area of a map where the value passes a level", icon: Filter },
  {
    tool: "compare",
    name: "Compare",
    detail: "The same plot from another run, overlaid, side by side or as a difference",
    icon: GitCompare,
  },
];

/** No views yet: what the tools make, and a way to start from any plot. */
function EmptyState({
  plots,
  plotOrder,
  onAnalyse,
}: {
  plots: RunPlots;
  plotOrder: string[];
  onAnalyse: (sourceKey: string, tool: AnalyseTool) => void;
}) {
  const keys = plotOrder.filter((key) => plots[key]);
  const [pick, setPick] = useState(keys.find((key) => plots[key]?.type === "heatmap") ?? keys[0] ?? "");
  const isMap = plots[pick]?.type === "heatmap";
  return (
    <div className="space-y-4 rounded-lg border border-dashed border-rule p-5">
      <ul className="grid gap-4 sm:grid-cols-3">
        {TOOLS.map(({ tool, name, detail, icon: Icon }) => (
          <li key={tool} className="flex min-w-0 gap-3">
            <Icon className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" aria-hidden />
            <div className="min-w-0">
              <p className="text-body text-ink">{name}</p>
              <p className="ui-meta">{detail}</p>
            </div>
          </li>
        ))}
      </ul>
      {keys.length > 0 && (
        <div className="flex flex-wrap items-end gap-2 border-t border-rule pt-4">
          <Select
            label="Start from a plot"
            tip="Choose the plot to analyse, then pick Slice, Threshold or Compare."
            className="w-[min(100%,360px)]"
            value={pick}
            onValueChange={setPick}
            groups={toGroup(keys.map((key) => ({ value: key, label: phraseCase(plots[key]?.title || key) })))}
          />
          {TOOLS.map(({ tool, name, icon: Icon }) => (
            <button
              key={tool}
              type="button"
              className="ui-btn ui-btn-secondary"
              disabled={!pick || (tool !== "compare" && !isMap)}
              data-tip={tool !== "compare" && !isMap ? "This tool needs a map. Choose a map plot first." : TOOL_TIPS[tool]}
              onClick={() => onAnalyse(pick, tool)}
            >
              <Icon className="h-4 w-4" aria-hidden />
              {name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ── Section ── */

export interface RunDerivedViewsProps {
  views: ViewRecipe[];
  plots: RunPlots;
  /** The gallery's plot keys, in order: groups follow it. */
  plotOrder: string[];
  runName: string;
  otherRuns: Record<string, Run | null>;
  onRemove: (id: string) => void;
  onEdit: (recipe: ViewRecipe) => void;
  onAnalyse: (sourceKey: string, tool: AnalyseTool) => void;
  /** The view just made or edited, to bring into sight (`at` tells a repeat apart). */
  highlight?: { id: string; at: number } | null;
  /** The views are kept for this session only (a batch member). */
  sessionOnly?: boolean;
  saveError?: string | null;
}

export function RunDerivedViews({
  views,
  plots,
  plotOrder,
  runName,
  otherRuns,
  onRemove,
  onEdit,
  onAnalyse,
  highlight = null,
  sessionOnly = false,
  saveError = null,
}: RunDerivedViewsProps) {
  // Threshold levels and figures are said in the viewer's units: redraw when they change.
  useUnitPrefs();
  const computed = useMemo(
    () => new Map(views.map((recipe) => [recipe.id, computeDerivedView(recipe, plots, runName, otherRuns)])),
    [views, plots, runName, otherRuns],
  );
  const groups = useMemo(() => groupBySource(views, plotOrder), [views, plotOrder]);
  const [gridRef, gridWidth] = useElementWidth();
  const columns = plotGridColumns(gridWidth);
  const cardHeight = galleryCardHeight(gridWidth, columns);

  /* Bring a new or edited view into sight, and outline it for a moment. */
  const [flash, setFlash] = useState<string | null>(null);
  useEffect(() => {
    if (!highlight) return;
    let tries = 0;
    const timers: number[] = [];
    const later = (fn: () => void, ms: number) => timers.push(window.setTimeout(fn, ms));
    const find = () => {
      const el = document.getElementById(`derived-view-${highlight.id}`);
      if (!el) {
        if (tries++ < 20) later(find, 60);
        return;
      }
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      setFlash(highlight.id);
      // A smooth scroll can stop short (a page in the background runs no
      // animation frames); if the card is still out of sight, jump to it.
      later(() => {
        const r = el.getBoundingClientRect();
        if (r.bottom < 80 || r.top > window.innerHeight - 80) el.scrollIntoView({ block: "center" });
      }, 700);
      later(() => setFlash(null), 2400);
    };
    later(find, 30);
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [highlight]);

  return (
    <section className="min-w-0 space-y-4 border-t border-rule pt-5" aria-label="Derived views">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="ui-heading" title="Derived views">
          Derived views
        </h3>
        <span className="ui-chip ui-num">{views.length}</span>
        <p className="ui-help min-w-0 truncate">
          {sessionOnly
            ? "Slices, thresholds and comparisons of this member's plots, kept for this session only"
            : "Slices, thresholds and comparisons of this run's plots, saved with the run"}
        </p>
        {saveError && (
          <span className="min-w-0 truncate text-meta text-alert" title={`Not saved: ${saveError}`}>
            Not saved: {saveError}
          </span>
        )}
      </div>

      {views.length === 0 ? (
        <EmptyState plots={plots} plotOrder={plotOrder} onAnalyse={onAnalyse} />
      ) : (
        <div ref={gridRef} className="space-y-6">
          {gridWidth > 0 &&
            groups.map((group) => {
              const source = plots[group.source] ?? null;
              const sourceTitle = phraseCase(source?.title || group.source);
              return (
                <div key={group.source} className="min-w-0 space-y-3">
                  <div className="flex min-w-0 items-center justify-between gap-3">
                    <h4 className="min-w-0 truncate text-body text-ink" title={`From ${sourceTitle}`}>
                      <span className="text-ink-3">From </span>
                      {sourceTitle}
                    </h4>
                    {source && (
                      <button
                        type="button"
                        className="ui-btn ui-btn-ghost ui-btn-sm shrink-0"
                        onClick={() => onAnalyse(group.source, source.type === "heatmap" ? "slice" : "compare")}
                        data-tip="Make another derived view from this plot in the Analyse dialog."
                      >
                        <ScanSearch className="h-3.5 w-3.5" aria-hidden />
                        Analyse this plot
                      </button>
                    )}
                  </div>
                  <div
                    className="grid items-start gap-4"
                    style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
                  >
                    {group.views.map((recipe) => {
                      const view = computed.get(recipe.id);
                      const about = describeView(recipe, plots, runName, otherRuns);
                      const frame = cn(
                        "min-w-0 rounded-lg transition-shadow duration-300",
                        flash === recipe.id && "ring-2 ring-signal/70 ring-offset-2 ring-offset-abyss",
                        view?.secondary && "col-span-full",
                      );
                      if (!view || view.loading || !view.plot) {
                        return (
                          <div key={recipe.id} id={`derived-view-${recipe.id}`} className={frame}>
                            <div className="ui-card space-y-2 p-4">
                              <div className="flex min-w-0 items-center gap-2">
                                <KindBadge kind={about.kind} />
                                <p className="min-w-0 flex-1 truncate text-body text-ink" title={about.title}>
                                  {about.title}
                                </p>
                                <button
                                  type="button"
                                  className="ui-icon-btn"
                                  aria-label="Edit view"
                                  title="Edit view"
                                  data-tip="Change this derived view's settings in the Analyse dialog."
                                  onClick={() => onEdit(recipe)}
                                >
                                  <Pencil className="h-4 w-4" />
                                </button>
                                <button
                                  type="button"
                                  className="ui-icon-btn hover:bg-alert/10 hover:text-alert"
                                  aria-label="Remove view"
                                  title="Remove view"
                                  data-tip="Remove this derived view from the run. The run's own plots are not affected."
                                  onClick={() => onRemove(recipe.id)}
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              </div>
                              {view?.loading ? (
                                <p className="flex items-center gap-2 text-body text-ink-2">
                                  <Loader2 className="h-4 w-4 animate-spin text-ink-3" aria-hidden />
                                  Loading the compared run…
                                </p>
                              ) : (
                                <p className="text-body text-caution">{view?.error ?? "This view could not be made."}</p>
                              )}
                            </div>
                          </div>
                        );
                      }
                      // A side-by-side pair keeps its plots' own titles: the card splits them into captions.
                      const plot = view.secondary ? view.plot : { ...view.plot, title: about.title, subtitle: about.detail };
                      return (
                        <div key={recipe.id} id={`derived-view-${recipe.id}`} className={frame}>
                          <RunPlotCard
                            plotKey={viewKey(recipe)}
                            plot={plot}
                            secondary={view.secondary ?? null}
                            runName={runName}
                            cardHeight={cardHeight}
                            chip={<KindBadge kind={about.kind} />}
                            footer={
                              view.stats ? (
                                <StatsFooter stats={view.stats} plot={view.plot} />
                              ) : view.zeroDiff ? (
                                <p className="ui-help">These runs give the same values here.</p>
                              ) : undefined
                            }
                            onEdit={() => onEdit(recipe)}
                            onRemove={() => onRemove(recipe.id)}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
        </div>
      )}
    </section>
  );
}
