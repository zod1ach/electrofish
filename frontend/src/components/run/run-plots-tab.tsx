/**
 * Plots tab.
 *
 * Single runs: an optional route map, then a gallery of the stored plots with
 * the run's colour scale applied, the plot tools on every card, and a
 * "Derived views" section for what those tools produce. A DC route profile
 * opens with the route explorer instead, which shows every one of its plots
 * with the same tools, so the gallery leaves those out.
 *
 * The gallery is one column below 1100 px of *available* width and two
 * columns from there — measured on the container, since the sidebar is
 * resizable — and a run with a single plot gives it the whole row. Every card
 * can pop out into its own window.
 *
 * Batch runs: the summary charts first (batches store no plots), then a run
 * picker that recomputes one member file on demand through the ordinary
 * single-run endpoints. The same tools are available there, but their views
 * are session-only — there is no stored plot for a recipe to be recomputed
 * from after a reload.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Info, Loader2, RotateCcw, SlidersHorizontal } from "lucide-react";
import { type PlotData } from "@/components/D3Plot";
import { Select, toGroup } from "@/components/ui/select";
import { COLORSCALES, isBasicAnalysis } from "@/lib/analyses";
import { basicPlot, basicPlotKeys } from "@/lib/basic-plots";
import { ProjectModeContext, useProjectMode, type ProjectMode } from "@/lib/project-mode";
import { api } from "@/lib/api";
import { newViewId, slug } from "@/lib/plot-ops";
import { resolvePlotRefs } from "@/lib/plot-refs";
import { normalisePlotsText } from "@/lib/text-case";
import { isBatchSnapshot } from "@/lib/run-snapshot";
import { useRunViews } from "@/hooks/use-run-views";
import { RunBatchSummary } from "@/components/run/run-batch-summary";
import { RunErrorBoundary } from "@/components/run/run-error-boundary";
import { RunPlotCard, type RunPlotCardProps } from "@/components/run/run-plot-card";
import { SEGMENT_SAMPLES } from "@/components/plot/readout";
import { TWO_SIDED } from "@/components/plot/theme";
import { galleryCardHeight, plotGridColumns, useElementWidth } from "@/components/plot/use-element-width";
import { AnalyseDialog, type AnalyseRequest } from "@/components/run/analyse-dialog";
import { RunDerivedViews } from "@/components/run/run-derived-views";
import { toolOf } from "@/lib/derived-views";
import { RunRouteMapCard } from "@/components/run/route-map";
import { RouteExplorer } from "@/components/run/route-explorer";
import { FieldCompass } from "@/components/ui/field-compass";
import { fieldGeometryFromResults } from "@/lib/field-geometry";
import { routeExplorerPlan } from "@/lib/route-explorer-plan";
import { type BatchSummary, type Run, type RunItem, type RunPlots } from "@/types/runs";
import type { ViewRecipe } from "@/types/views";

/* ── Colour scale application ── */

function applyScale(plots: RunPlots, colorscale: string | undefined): [string, PlotData][] {
  return Object.entries(plots).map(([key, plot]) => {
    if (!colorscale || plot.type !== "heatmap") return [key, plot];
    // Two-sided palettes carry meaning (perturbation, declination, sea level) — leave them.
    if (plot.colorscale && TWO_SIDED.has(plot.colorscale)) return [key, plot];
    return [key, { ...plot, colorscale }];
  });
}

/* ── Gallery + tools + derived views ── */

/** What a card needs to offer the plot tools on one of the run's plots. */
export type PlotCardToolProps = Pick<
  RunPlotCardProps,
  "plotKey" | "plot" | "runName" | "tools" | "onAnalyse" | "onSegmentProfile" | "exactLine" | "figure"
>;

/**
 * The run's plots (its colour scale applied) and the tool wiring for any card
 * that shows one of them: Analyse panels, a measured line turned into a
 * profile, exact line values. What the tools make lands in this run's derived
 * views, wherever the card is drawn.
 */
export interface PlotToolKit {
  plots: RunPlots;
  /** `analyse: false` for a plot that is not stored under `key` (no recipe can refer to it). */
  toolProps: (key: string, plot: PlotData, options?: { analyse?: boolean }) => PlotCardToolProps;
}

interface PlotsSurfaceProps {
  projectId: string;
  run: Run;
  plots: RunPlots;
  colorscale?: string;
  /** Name used for the download filenames. */
  runName: string;
  /** False for a batch member gallery: its plots are not stored. */
  persist: boolean;
  /** Extra identity for session-only galleries (the batch member id). */
  resetKey?: string | null;
  /** Drawn first, with the tool wiring (the route explorer). */
  lead?: (kit: PlotToolKit) => ReactNode;
  /** Plots the lead already shows: left out of the gallery while the lead draws. */
  hidden?: ReadonlySet<string>;
}

function PlotsSurface({
  projectId,
  run,
  plots,
  colorscale,
  runName,
  persist,
  resetKey = null,
  lead,
  hidden,
}: PlotsSurfaceProps) {
  const entries = useMemo(() => applyScale(plots, colorscale), [plots, colorscale]);
  const scaled = useMemo(() => Object.fromEntries(entries) as RunPlots, [entries]);
  const views = useRunViews({ projectId, run, persist, resetKey });
  /* If the lead fails to draw, its plots come back to the gallery. */
  const [leadFailedFor, setLeadFailedFor] = useState<string | null>(null);
  const leadFailed = leadFailedFor === run.id;
  /* Basic mode shows the standard plots only; derived views and the Analyse dialog are advanced. */
  const advanced = useProjectMode().advanced;
  const basicKeys = useMemo(() => {
    if (advanced) return null;
    const keys = basicPlotKeys(run.analysis, plots);
    return keys ? new Set(keys) : null;
  }, [advanced, run.analysis, plots]);
  const shown = useMemo(() => {
    const kept = basicKeys ? entries.filter(([key]) => basicKeys.has(key)) : entries;
    /* Basic mode draws each plot's main curves only. */
    const visible = advanced ? kept : kept.map(([key, plot]) => [key, basicPlot(plot)] as [string, PlotData]);
    return lead && hidden && !leadFailed ? visible.filter(([key]) => !hidden.has(key)) : visible;
  }, [entries, basicKeys, advanced, lead, hidden, leadFailed]);
  const hiddenByMode = basicKeys ? entries.length - basicKeys.size : 0;
  const [gridRef, gridWidth] = useElementWidth();
  const columns = shown.length === 1 ? 1 : plotGridColumns(gridWidth);
  const cardHeight = galleryCardHeight(gridWidth, columns);
  // Cards mount only once the grid has been measured, so every plot is
  // first drawn at its real column width rather than resized a frame later.
  const laidOut = gridWidth > 0 ? shown : [];
  /* DC cross-sections report how the Earth's field lines up with the cable;
     drawn as a compass above the plots. */
  const geometry = useMemo(
    () => fieldGeometryFromResults(run.results as Record<string, unknown> | null | undefined),
    [run.results],
  );
  /* A line drawn on a stored HVAC/DC map exports the model's exact values
     (backend POST /runs/{id}/line), not the map interpolated. */
  const exactLines =
    persist && (run.analysis === "hvac-cross-section" || run.analysis === "dc-cross-section");
  /* A stored plot of a single-file run can be drawn again, as a figure, with
     a changed model (backend POST /runs/{id}/replot). */
  const figure = useMemo(
    () => (persist && run.input_kind === "file" ? { projectId, run } : null),
    [persist, run, projectId],
  );

  /* The Analyse dialog (a plot's Analyse menu, or a derived view's Edit), and
     the view just made, which the Derived views section brings into sight. */
  const [analyse, setAnalyse] = useState<AnalyseRequest | null>(null);
  const [highlight, setHighlight] = useState<{ id: string; at: number } | null>(null);
  const addView = useCallback(
    (recipe: ViewRecipe) => {
      views.add(recipe);
      setHighlight({ id: recipe.id, at: Date.now() });
    },
    [views],
  );
  const submitView = useCallback(
    (recipe: ViewRecipe, replaces: string | null) => {
      if (replaces) views.update(replaces, recipe);
      else views.add(recipe);
      setHighlight({ id: replaces ?? recipe.id, at: Date.now() });
    },
    [views],
  );

  const toolProps = useCallback(
    (key: string, plot: PlotData, { analyse = true }: { analyse?: boolean } = {}): PlotCardToolProps => {
      const heat = plot.type === "heatmap";
      if (!analyse) {
        return { plotKey: key, plot, runName, exactLine: exactLines && heat ? { projectId, runId: run.id } : null };
      }
      return {
        plotKey: key,
        plot,
        runName,
        tools: { slice: heat, threshold: heat, compare: true },
        exactLine: exactLines && heat ? { projectId, runId: run.id } : null,
        figure,
        onSegmentProfile: heat
          ? (segment) =>
              addView({
                id: newViewId(),
                kind: "slice",
                source: key,
                mode: "segment",
                ...segment,
                samples: SEGMENT_SAMPLES,
              })
          : undefined,
        onAnalyse: (tool) => setAnalyse({ tool, sourceKey: key }),
      };
    },
    [runName, exactLines, projectId, run, figure, addView],
  );
  const kit = useMemo<PlotToolKit>(() => ({ plots: scaled, toolProps }), [scaled, toolProps]);

  if (entries.length === 0) {
    const message =
      run.status === "error"
        ? "This run failed before producing any plots."
        : run.status === "cancelled"
          ? "This run was cancelled before producing any plots."
          : "This run produced no plots.";
    return <p className="ui-card px-4 py-6 text-center text-body text-ink-3">{message}</p>;
  }

  return (
    <div className="min-w-0 space-y-6">
      {lead && (
        <RunErrorBoundary
          label="Route explorer"
          runId={run.id}
          resetKey={`${run.id}/lead`}
          onError={() => setLeadFailedFor(run.id)}
        >
          {lead(kit)}
        </RunErrorBoundary>
      )}
      {geometry && (
        <section className="ui-card min-w-0 px-4 py-3" aria-labelledby="field-compass-heading">
          <div className="mb-2 flex min-w-0 items-baseline justify-between gap-3">
            <h3 id="field-compass-heading" className="ui-heading" title="Field and cable directions">
              Field and cable directions
            </h3>
            <span
              className="ui-meta shrink-0"
              data-tip="Seen from above. Angles are compass bearings, measured clockwise from true north."
            >
              Plan view, bearings from true north
            </span>
          </div>
          <FieldCompass geometry={geometry} />
        </section>
      )}
      {shown.length > 0 && (
        <div
          ref={gridRef}
          className="grid items-start gap-4"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {laidOut.map(([key, plot]) => (
            <RunErrorBoundary
              key={key}
              label={plot.title || key}
              runId={run.id}
              resetKey={`${run.id}/${resetKey ?? ""}/${key}`}
              compact
            >
              <RunPlotCard {...toolProps(key, plot)} cardHeight={cardHeight} />
            </RunErrorBoundary>
          ))}
        </div>
      )}

      {hiddenByMode > 0 && <p className="ui-help">More plots in Advanced: {hiddenByMode}</p>}

      {advanced && views.atLimit && (
        <p className="ui-help text-caution">
          Derived-view limit reached (50). Remove one before adding another.
        </p>
      )}

      {advanced && (
        <RunErrorBoundary
          label="Derived views"
          runId={run.id}
          resetKey={`${run.id}/${resetKey ?? ""}/views`}
        >
          <RunDerivedViews
            views={views.views}
            plots={scaled}
            plotOrder={entries.map(([key]) => key)}
            runName={runName}
            otherRuns={views.otherRuns}
            onRemove={views.remove}
            onEdit={(recipe) => setAnalyse({ tool: toolOf(recipe.kind), sourceKey: recipe.source, editing: recipe })}
            onAnalyse={(sourceKey, tool) => setAnalyse({ tool, sourceKey })}
            highlight={highlight}
            sessionOnly={!persist}
            saveError={views.saveError}
          />
        </RunErrorBoundary>
      )}

      {advanced && analyse && (
        <AnalyseDialog
          request={analyse}
          onClose={() => setAnalyse(null)}
          projectId={projectId}
          run={run}
          plots={scaled}
          runName={runName}
          sessionOnly={!persist}
          onSubmit={submitView}
        />
      )}
    </div>
  );
}

/* ── Per-item recompute (batch) ── */

const NUMERIC_SKIP = new Set(["mode", "coordinates", "waypoints", "name", "tag", "magnetic"]);

/**
 * Params that are not numbers but change the calculation: the DC
 * cable configuration and the burial toggle. Sent as stored ("monopole",
 * "true"); dropping them would recompute every member as a surface bipole.
 */
const TEXT_PARAMS = new Set(["cable_config", "buried"]);

function memberParams(data: Record<string, unknown> | null | undefined): Record<string, number | string> {
  const params = (data?.params ?? {}) as Record<string, unknown>;
  const out: Record<string, number | string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (NUMERIC_SKIP.has(key)) continue;
    if (TEXT_PARAMS.has(key)) {
      if (typeof value === "string" && value.trim()) out[key] = value.trim();
      continue;
    }
    const n = Number(value);
    if (value !== "" && value !== null && Number.isFinite(n)) out[key] = n;
  }
  return out;
}

interface CalcResponse {
  status?: string;
  message?: string;
  plots?: RunPlots;
}

/* ── Batch member plot cache ──
 *
 * Batches store no plots, so looking at a member recomputes it through the
 * live endpoint, which takes seconds. `run-output.tsx` unmounts the whole Plots
 * tab on every tab switch, so without a cache, glancing at Results and back
 * would pay that again, as would flipping between two members to compare them.
 *
 * A module-level LRU (the same shape as `runCache` in `lib/runs.ts`) survives
 * both the unmount and the run being reopened. The key carries the mesh preset
 * because that is the one run option that changes the returned plots' shape;
 * the run id keeps two runs over the same batch apart.
 */

/** How many member galleries to keep. A 3×3 sweep fits comfortably. */
const MEMBER_CACHE_MAX = 12;

const memberPlotCache = new Map<string, RunPlots>();

function memberKey(runId: string, fileId: string, mesh: string): string {
  return `${runId}/${fileId}/${mesh}`;
}

/** Cache hit, promoted to most-recently-used, or null. */
function readMemberCache(key: string): RunPlots | null {
  const hit = memberPlotCache.get(key);
  if (!hit) return null;
  memberPlotCache.delete(key);
  memberPlotCache.set(key, hit);
  return hit;
}

function writeMemberCache(key: string, plots: RunPlots): void {
  if (memberPlotCache.size >= MEMBER_CACHE_MAX && !memberPlotCache.has(key)) {
    const oldest = memberPlotCache.keys().next().value;
    if (oldest !== undefined) memberPlotCache.delete(oldest);
  }
  memberPlotCache.set(key, plots);
}

/** Which member was last open per run, so a tab switch reopens it from cache. */
const lastMemberByRun = new Map<string, string>();

/* ── In progress ── */

/** Calm placeholder while a run is queued or computing (polling refreshes it). */
function RunInProgress({ run }: { run: Run }) {
  const queued = run.status === "queued";
  const total = run.progress_total ?? 0;
  const done = Math.min(run.progress_done ?? 0, total);
  const showItems = run.input_kind === "batch" && total > 0;
  const pct = total > 0 ? Math.round((100 * done) / total) : 0;
  return (
    <div
      role="status"
      aria-live="polite"
      className="ui-card flex flex-col items-center gap-3 px-6 py-12 text-center"
    >
      <Loader2 className="h-5 w-5 animate-spin text-ink-3" />
      <p className="text-heading text-ink">{queued ? "Waiting to start…" : "Computing…"}</p>
      {showItems && (
        <div className="flex w-full max-w-xs flex-col items-center gap-2">
          <p className="ui-num text-label text-ink-2">
            {done} of {total} items
          </p>
          <div className="h-1 w-full overflow-hidden rounded-full bg-rule">
            <div
              className="h-full rounded-full bg-ink-2 transition-[width] duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      )}
      <p className="ui-help">The plots appear here as soon as the run finishes.</p>
    </div>
  );
}

/* ── Maps stored before the graded mesh ── */

/**
 * True when a stored cross-section run's maps are on the uniform grid the
 * analyses used before the graded polar mesh: its cable and conductor edges
 * are stepped, however far the map is zoomed.
 */
export function hasUniformGridMaps(run: Run): boolean {
  if (run.analysis !== "hvac-cross-section" && run.analysis !== "dc-cross-section") return false;
  return Object.values(run.plots ?? {}).some((plot) => plot.type === "heatmap" && plot.mesh !== "polar");
}

function UniformGridNotice({ onRerun, rerunDisabled }: { onRerun?: () => void; rerunDisabled?: boolean }) {
  return (
    <div role="note" className="ui-card flex min-w-0 items-center gap-3 px-4 py-3">
      <Info className="h-4 w-4 shrink-0 text-info" aria-hidden />
      <p className="min-w-0 flex-1 text-body text-ink-2">
        These maps were computed on the uniform grid used before the graded mesh, so the cable and
        conductor edges are stepped. Re-run to recompute them on the graded mesh, finest at the
        cable surface.
      </p>
      {onRerun && (
        <button
          type="button"
          onClick={onRerun}
          disabled={rerunDisabled}
          className="ui-btn ui-btn-secondary shrink-0"
          data-tip="Run this setup again as a new run on the graded mesh. This run is kept."
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Re-run
        </button>
      )}
    </div>
  );
}

/* ── Tab ── */

export interface RunPlotsTabProps {
  run: Run | null;
  projectId: string;
  getFileData: (projectId: string, fileId: string) => Promise<Record<string, unknown> | null>;
  items: RunItem[];
  /** Opens a run created from this one (the route explorer's cross-sections). */
  onOpenRun?: (run: Run) => void;
  /** Runs the shown setup again as a new run (review mode only). */
  onRerun?: () => void;
  rerunDisabled?: boolean;
}

/**
 * In basic mode, a run of an analysis basic mode does not offer (a route
 * profile, an area map, a batch) is shown as in advanced mode, under a notice.
 */
export function RunPlotsTab(props: RunPlotsTabProps) {
  const mode = useProjectMode();
  const advancedRun = !mode.advanced && !!props.run && !isBasicAnalysis(props.run.analysis);
  const asAdvanced = useMemo<ProjectMode>(() => ({ ...mode, mode: "advanced", advanced: true }), [mode]);
  if (!advancedRun) return <RunPlotsTabBody {...props} />;
  return (
    <div className="min-w-0 space-y-6">
      <AdvancedRunNotice onSwitch={mode.setMode ? () => mode.setMode?.("advanced") : undefined} />
      <ProjectModeContext.Provider value={asAdvanced}>
        <RunPlotsTabBody {...props} />
      </ProjectModeContext.Provider>
    </div>
  );
}

function AdvancedRunNotice({ onSwitch }: { onSwitch?: () => void }) {
  return (
    <div role="note" className="ui-card flex min-w-0 items-center gap-3 px-4 py-3">
      <SlidersHorizontal className="h-4 w-4 shrink-0 text-info" aria-hidden />
      <p className="min-w-0 flex-1 text-body text-ink-2">This run uses Advanced features.</p>
      {onSwitch && (
        <button
          type="button"
          onClick={onSwitch}
          className="ui-btn ui-btn-secondary shrink-0"
          data-tip="Switch this project to Advanced mode. Nothing in the project changes."
        >
          Switch to Advanced
        </button>
      )}
    </div>
  );
}

function RunPlotsTabBody({
  run,
  projectId,
  getFileData,
  items,
  onOpenRun,
  onRerun,
  rerunDisabled,
}: RunPlotsTabProps) {
  const isBatch = run?.input_kind === "batch";
  const colorscale = typeof run?.options?.colorscale === "string" ? run.options.colorscale : undefined;

  /* Per-run viewer state (batch only) */
  const [itemId, setItemId] = useState<string | null>(null);
  const [itemPlots, setItemPlots] = useState<RunPlots | null>(null);
  const [itemScale, setItemScale] = useState("viridis");
  const [itemLoading, setItemLoading] = useState(false);
  const [itemError, setItemError] = useState<string | null>(null);
  /** True when the gallery below came back from the LRU instead of the backend. */
  const [itemCached, setItemCached] = useState(false);

  /** The one run option that changes a member's plots, so part of the cache key.
      Batch items default to the standard mesh (backend `run_engine`). */
  const meshPreset = useMemo(() => {
    const value = run?.options?.mesh;
    return typeof value === "string" && value ? value : "standard";
  }, [run?.options]);

  const runId = run?.id ?? null;

  /* A route profile opens with the explorer, which shows all of its plots. */
  const plan = useMemo(
    () => (run && !isBatch ? routeExplorerPlan(run.results, run.plots) : null),
    [run, isBatch],
  );

  useEffect(() => {
    // A different run invalidates the per-run viewer — but a remount of the
    // *same* run (a tab switch) restores the member that was open, from cache,
    // with no recompute.
    const remembered = (runId ? lastMemberByRun.get(runId) : null) ?? null;
    const cached =
      remembered && runId ? readMemberCache(memberKey(runId, remembered, meshPreset)) : null;
    setItemId(cached ? remembered : null);
    setItemPlots(cached);
    setItemCached(cached !== null);
    setItemError(null);
  }, [runId, meshPreset]);

  const loadItem = useCallback(
    async (fileId: string) => {
      const key = runId ? memberKey(runId, fileId, meshPreset) : null;
      setItemId(fileId);
      if (runId) lastMemberByRun.set(runId, fileId);
      setItemError(null);

      const cached = key ? readMemberCache(key) : null;
      if (cached) {
        setItemPlots(cached);
        setItemCached(true);
        setItemLoading(false);
        return;
      }

      setItemPlots(null);
      setItemCached(false);
      setItemLoading(true);
      try {
        const data = await getFileData(projectId, fileId);
        const params = memberParams(data);
        params.mesh = meshPreset;
        for (const optionKey of ["x_min", "x_max", "y_min", "y_max", "r_max"]) {
          const value = Number(run?.options?.[optionKey]);
          if (Number.isFinite(value)) params[optionKey] = value;
        }

        const snapshot = run?.input_snapshot;
        const cableType = snapshot && isBatchSnapshot(snapshot) ? snapshot.cable_model_type : "hvac";
        const magnetic = data?.magnetic === true;

        const response = (await (cableType === "dc_bipole"
          ? api.dcBipole(params)
          : magnetic
            ? api.hvacMag(params)
            : api.hvacNonmag(params))) as CalcResponse;

        if (response?.status === "error") throw new Error(response.message ?? "Calculation failed");
        const plots = normalisePlotsText(resolvePlotRefs(response?.plots ?? {}));
        if (key) writeMemberCache(key, plots);
        setItemPlots(plots);
      } catch (e) {
        setItemError(e instanceof Error ? e.message : String(e));
      } finally {
        setItemLoading(false);
      }
    },
    [getFileData, projectId, run, runId, meshPreset],
  );

  if (!run) return null;

  /* ── Still computing: no plots yet, and that is not "no plots" ── */
  if (run.status === "queued" || run.status === "running") {
    return <RunInProgress run={run} />;
  }

  /* ── Batch ── */
  if (isBatch) {
    const summary = (run.results ?? null) as BatchSummary | null;
    const pickerItems = items.map((item) => ({
      value: item.file_id,
      label: `Run ${item.run_number ?? "?"}${
        Object.keys(item.params ?? {}).length
          ? ` · ${Object.entries(item.params)
              .map(([k, v]) => `${k}=${v}`)
              .join(", ")}`
          : ""
      }`,
      description: item.status === "error" ? (item.error_message ?? "Failed") : undefined,
      disabled: item.status === "error",
    }));

    return (
      <div className="min-w-0 space-y-6">
        <RunRouteMapCard run={run} items={items} />

        {summary && (summary.series || summary.location_summary) ? (
          <RunBatchSummary
            summary={summary}
            snapshot={run.input_snapshot}
            colorscale={colorscale}
            runName={run.name}
          />
        ) : (
          <p className="ui-card px-4 py-6 text-center text-body text-ink-3">
            No batch summary yet.
          </p>
        )}

        <section className="min-w-0 space-y-4" aria-label="Individual runs">
          <div className="ui-card space-y-4 p-4">
            <h3 className="ui-heading" title="Individual runs">
              Individual runs
            </h3>
            <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-4">
              <Select
                id="run-item-picker"
                label="Run"
                tip="Choose one run of the batch to compute and show its full set of plots."
                placeholder={items.length ? "Pick a run…" : "No runs to show"}
                value={itemId ?? undefined}
                onValueChange={(v) => void loadItem(v)}
                groups={toGroup(pickerItems)}
                disabled={items.length === 0 || itemLoading}
                hint="Plots for a single batch member are computed on demand, not stored."
              />
              <Select
                id="run-item-colorscale"
                label="Colour scale"
                tip="Choose the colours the maps of this batch member are drawn in."
                value={itemScale}
                onValueChange={setItemScale}
                groups={toGroup(COLORSCALES)}
                disabled={!itemPlots}
              />
            </div>

            {itemLoading && (
              <div className="flex items-center gap-2 text-body text-ink-2">
                <Loader2 className="h-4 w-4 animate-spin text-ink-3" />
                Computing this run…
              </div>
            )}
            {itemCached && itemPlots && !itemLoading && (
              <div className="flex items-center gap-2">
                <span className="ui-chip">Cached</span>
                <p className="ui-help">
                  Reused from earlier on this page — choose a different mesh or reopen the run
                  to recompute.
                </p>
              </div>
            )}
            {itemError && (
              <p className="rounded-md border border-alert/40 bg-alert/5 px-3 py-2 text-body text-alert">
                {itemError}
              </p>
            )}
          </div>
          {itemPlots && !itemLoading && (
            <PlotsSurface
              projectId={projectId}
              run={run}
              plots={itemPlots}
              colorscale={itemScale}
              runName={`${run.name} run ${slug(itemId ?? "")}`}
              persist={false}
              resetKey={itemId}
            />
          )}
        </section>
      </div>
    );
  }

  /* ── Single run ── */
  return (
    <div className="min-w-0 space-y-6">
      {!plan && <RunRouteMapCard run={run} items={items} />}
      {hasUniformGridMaps(run) && <UniformGridNotice onRerun={onRerun} rerunDisabled={rerunDisabled} />}
      <PlotsSurface
        projectId={projectId}
        run={run}
        plots={run.plots ?? {}}
        colorscale={colorscale}
        runName={run.name}
        persist
        hidden={plan?.keys}
        lead={
          plan
            ? (kit) => <RouteExplorer run={run} projectId={projectId} onOpenRun={onOpenRun} kit={kit} />
            : undefined
        }
      />
    </div>
  );
}
