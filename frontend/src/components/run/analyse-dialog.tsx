/**
 * The Analyse dialog: slice, threshold or compare one of a run's plots.
 *
 *   ┌ Analyse ────────────────────────────────────────────────────────── ✕ ┐
 *   │ ┌ Source ─────────────────────────┐   Slice  Threshold  Compare      │
 *   │ │ the plot, with the slice drawn  │   ───────────────────────        │
 *   │ │ on it; a click places it        │   Slice along                    │
 *   │ └─────────────────────────────────┘     ○ Horizontal line            │
 *   │ ┌ Result ─────────────────────────┐     ○ Vertical line …            │
 *   │ │ what the view will show, live   │   Position   [ 0.25 ] m  ──●──   │
 *   │ └─────────────────────────────────┘                                  │
 *   ├──────────────────────────────────────────────────────────────────────┤
 *   │ Saved with the run                      Cancel   Add to derived views │
 *   └──────────────────────────────────────────────────────────────────────┘
 *
 * The result pane is the view itself (`computeDerivedView` on the draft), so
 * what is added is exactly what was seen. Opened from a card's Analyse menu,
 * or from a derived view's Edit, which saves over that view in its place.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { D3Plot } from "@/components/D3Plot";
import { ModalShell } from "@/components/ui/modal-shell";
import { computeDerivedView } from "@/components/run/run-derived-views";
import {
  CUSTOM_PRESET,
  CompareSettings,
  SliceSettings,
  ThresholdSettings,
  type CompareDraft,
  type CompareMode,
  type SliceDraft,
  type ThresholdDraft,
} from "@/components/run/analyse-settings";
import { describeView, slicePick, sliceGuide, type AnalyseTool } from "@/lib/derived-views";
import {
  circleRadiusBounds,
  heatmapExtent,
  heatmapZ,
  mapQuantile,
  newViewId,
  sameGrid,
  SAMPLES_DEFAULT,
  SAMPLES_MAX,
  SAMPLES_MIN,
  SERIES_COLORS,
  splitLabel,
} from "@/lib/plot-ops";
import { getAnalysis } from "@/lib/analyses";
import { getRunCached, listRuns } from "@/lib/runs";
import { phraseCase } from "@/lib/text-case";
import { cn } from "@/lib/utils";
import type { SelectGroupDef } from "@/components/ui/select";
import type { AnalysisId, Run, RunPlots, RunSummary } from "@/types/runs";
import type { SliceRecipe, ThresholdRecipe, ViewRecipe } from "@/types/views";

export interface AnalyseRequest {
  tool: AnalyseTool;
  sourceKey: string;
  /** The view being edited: the dialog opens on it and saves over it. */
  editing?: ViewRecipe | null;
}

export interface AnalyseDialogProps {
  request: AnalyseRequest;
  onClose: () => void;
  projectId: string;
  run: Run;
  /** The gallery's plots (the run's, or a batch member's). */
  plots: RunPlots;
  runName: string;
  /** The views are kept for this session only (a batch member). */
  sessionOnly: boolean;
  /** Called with the finished recipe, and the id of the view it replaces when editing. */
  onSubmit: (recipe: ViewRecipe, replaces: string | null) => void;
}

const TOOLS: { id: AnalyseTool; label: string; needsMap: boolean; tip: string }[] = [
  {
    id: "slice",
    label: "Slice",
    needsMap: true,
    tip: "Read the map's values along a line, a ray from the centre or a circle, drawn as a profile.",
  },
  {
    id: "threshold",
    label: "Threshold",
    needsMap: true,
    tip: "Mark where the map passes a level and report the share and area of the map that does.",
  },
  {
    id: "compare",
    label: "Compare",
    needsMap: false,
    tip: "Set this plot against the same plot from other runs: overlaid, as a difference or side by side.",
  },
];

/** Overlay series cap: this run and five others. */
const MAX_OTHERS = SERIES_COLORS.length - 1;

/** A value two significant figures round, for a threshold that starts somewhere useful. */
function roundLevel(v: number): number {
  if (!Number.isFinite(v) || v === 0) return 0;
  return Number(v.toPrecision(2));
}

function shortDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString();
}

export function AnalyseDialog({ request, onClose, projectId, run, plots, runName, sessionOnly, onSubmit }: AnalyseDialogProps) {
  const editing = request.editing ?? null;
  const source = plots[request.sourceKey] ?? null;
  const isMap = source?.type === "heatmap";
  const [tool, setTool] = useState<AnalyseTool>(isMap || request.tool === "compare" ? request.tool : "compare");

  /* ── Slice ── */
  const bounds = useMemo(() => (source ? heatmapExtent(source) : null), [source]);
  const radius = useMemo(() => circleRadiusBounds(source), [source]);
  const xUnit = splitLabel(source?.xlabel).unit;
  const yUnit = splitLabel(source?.ylabel).unit;
  const [slice, setSlice] = useState<SliceDraft>(() => {
    const e = editing?.kind === "slice" ? editing : null;
    const inside = (v: number, d: [number, number] | undefined) => (d && (v < d[0] || v > d[1]) ? (d[0] + d[1]) / 2 : v);
    return {
      mode: e?.mode ?? "h",
      y: e?.mode === "h" ? (e.c ?? 0) : inside(0, bounds?.y),
      x: e?.mode === "v" ? (e.c ?? 0) : inside(0, bounds?.x),
      theta: e?.theta ?? 0,
      r: e?.r ?? radius?.default ?? 1,
      samples: e?.samples ?? SAMPLES_DEFAULT,
      x0: e?.x0 ?? 0,
      y0: e?.y0 ?? 0,
      x1: e?.x1 ?? 1,
      y1: e?.y1 ?? 0,
    };
  });

  /* ── Threshold ── */
  const zUnit = splitLabel(source?.zlabel).unit;
  const [threshold, setThreshold] = useState<ThresholdDraft>(() => {
    const e = editing?.kind === "threshold" ? editing : null;
    return {
      op: e?.op ?? ">",
      // A level a quarter of the map passes, so the first picture shows an area.
      value: e?.value ?? roundLevel(mapQuantile(source, 0.75) ?? 1),
      upper: e?.upper ?? roundLevel(mapQuantile(source, 0.95) ?? 1),
      preset: CUSTOM_PRESET,
    };
  });

  /* ── Compare ── */
  const [compare, setCompare] = useState<CompareDraft>(() => {
    const e = editing && editing.kind !== "slice" && editing.kind !== "threshold" ? editing : null;
    if (e?.kind === "compare-lines") return { otherId: e.others[0] ?? "", extra: e.others.slice(1), plotKey: e.source, mode: "overlay" };
    if (e) return { otherId: e.other, extra: [], plotKey: e.source, mode: e.kind === "compare-diff" ? "diff" : "side" };
    return { otherId: "", extra: [], plotKey: request.sourceKey, mode: source?.type === "heatmap" ? "diff" : "overlay" };
  });
  const [candidates, setCandidates] = useState<RunSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Record<string, Run | null>>({});
  const picked = useMemo(() => (compare.otherId ? [compare.otherId, ...compare.extra] : []), [compare.otherId, compare.extra]);
  const pickedKey = picked.join(",");
  const loadingRuns = picked.some((id) => !(id in loaded));

  useEffect(() => {
    if (tool !== "compare" || candidates !== null) return;
    let cancelled = false;
    listRuns(projectId)
      .then((rows) => {
        if (cancelled) return;
        const usable = rows.filter((row) => row.status === "done" && row.id !== run.id && row.input_kind !== "batch");
        setCandidates(usable);
      })
      .catch((e: unknown) => !cancelled && setListError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [tool, candidates, projectId, run.id, run.analysis]);

  useEffect(() => {
    const missing = picked.filter((id) => !(id in loaded));
    if (!missing.length) return;
    let cancelled = false;
    void Promise.all(
      missing.map(async (id) => {
        try {
          return [id, await getRunCached(projectId, id)] as const;
        } catch {
          return [id, null] as const;
        }
      }),
    ).then((pairs) => {
      if (cancelled) return;
      setLoaded((prev) => ({ ...prev, ...Object.fromEntries(pairs) }));
    });
    return () => {
      cancelled = true;
    };
    // Keyed on the ids: `loaded` grows as each fetch lands, and tracking it
    // would cancel the fetches still in flight.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedKey, projectId]);

  /* Plots this run shares with every picked run. */
  const commonKeys = useMemo(() => {
    const mine = Object.keys(plots);
    if (!picked.length) return mine;
    return mine.filter((key) => picked.every((id) => !!loaded[id]?.plots && key in (loaded[id]?.plots ?? {})));
  }, [plots, picked, loaded]);
  useEffect(() => {
    if (commonKeys.length && !commonKeys.includes(compare.plotKey)) setCompare((c) => ({ ...c, plotKey: commonKeys[0] }));
  }, [commonKeys, compare.plotKey]);
  const comparePlot = plots[compare.plotKey] ?? null;
  const compareIsMap = comparePlot?.type === "heatmap";
  const otherPlot = compare.otherId ? (loaded[compare.otherId]?.plots?.[compare.plotKey] ?? null) : null;
  const gridsMatch = compareIsMap && comparePlot && otherPlot ? sameGrid(comparePlot, otherPlot) : false;
  /* The mode follows what the pair allows. */
  const modeTouched = useRef(!!editing);
  useEffect(() => {
    const allowed: CompareMode[] = compareIsMap ? (gridsMatch || !otherPlot ? ["diff", "side"] : ["side"]) : ["overlay"];
    setCompare((c) => {
      if (allowed.includes(c.mode) && (modeTouched.current || c.mode === allowed[0])) return c;
      return { ...c, mode: allowed[0] };
    });
  }, [compareIsMap, gridsMatch, otherPlot]);

  const nameOf = (id: string) => loaded[id]?.name ?? candidates?.find((r) => r.id === id)?.name ?? "Another run";

  /* ── The draft recipe and what it makes ── */
  const draft = useMemo<ViewRecipe | null>(() => {
    const id = editing?.id ?? "draft";
    if (tool === "slice") {
      const r: SliceRecipe = { id, kind: "slice", source: request.sourceKey, mode: slice.mode, samples: slice.samples };
      if (slice.mode === "h") r.c = slice.y;
      if (slice.mode === "v") r.c = slice.x;
      if (slice.mode === "ray") r.theta = slice.theta;
      if (slice.mode === "circle") r.r = slice.r;
      if (slice.mode === "segment") Object.assign(r, { x0: slice.x0, y0: slice.y0, x1: slice.x1, y1: slice.y1 });
      return r;
    }
    if (tool === "threshold") {
      const r: ThresholdRecipe = { id, kind: "threshold", source: request.sourceKey, op: threshold.op, value: threshold.value };
      if (threshold.op === "between") r.upper = threshold.upper;
      return r;
    }
    if (!compare.otherId) return null;
    if (compare.mode === "overlay") return { id, kind: "compare-lines", source: compare.plotKey, others: picked };
    return { id, kind: compare.mode === "diff" ? "compare-diff" : "compare-side", source: compare.plotKey, other: compare.otherId };
  }, [tool, slice, threshold, compare, picked, editing, request.sourceKey]);

  const preview = useMemo(() => (draft ? computeDerivedView(draft, plots, runName, loaded) : null), [draft, plots, runName, loaded]);
  const description = draft ? describeView(draft, plots, runName, loaded) : null;
  const stats = tool === "threshold" ? (preview?.stats ?? null) : null;

  /* Why the view cannot be added yet, if it cannot. */
  const problem = (() => {
    if (tool !== "compare" && !isMap) return "Slices and thresholds need a map.";
    if (tool === "slice") {
      if (slice.samples < SAMPLES_MIN || slice.samples > SAMPLES_MAX) return `Samples must be between ${SAMPLES_MIN} and ${SAMPLES_MAX}.`;
      if (slice.mode === "circle" && !(slice.r > 0)) return "The radius must be more than 0.";
      if (slice.mode === "segment" && slice.x0 === slice.x1 && slice.y0 === slice.y1) return "The line's ends must differ.";
    }
    if (tool === "threshold" && stats && stats.cells === 0) return "No part of the map passes this test. Change the level.";
    if (tool === "compare") {
      if (listError) return `The other runs could not be listed: ${listError}`;
      if (!compare.otherId) return "Choose a run to compare with.";
      if (loadingRuns) return "Loading the other run…";
      if (preview?.error) return preview.error;
    }
    return null;
  })();

  const submit = () => {
    if (!draft || problem) return;
    onSubmit({ ...draft, id: editing?.id ?? newViewId() }, editing?.id ?? null);
    onClose();
  };

  /* ── The source pane's plot ── */
  const sourcePane = (() => {
    if (tool === "compare") return comparePlot;
    if (!source) return null;
    if (tool === "threshold" && isMap) {
      // The threshold's edge, drawn over the map.
      const z = heatmapZ(source);
      if (!z) return source;
      const levels = threshold.op === "between" ? [threshold.value, threshold.upper] : [threshold.value];
      return { ...source, isolines: [...(source.isolines ?? []), ...levels.map((level) => ({ z, level }))] };
    }
    return source;
  })();
  const guide = tool === "slice" && source && draft?.kind === "slice" ? sliceGuide(source, draft) : null;

  /* The other runs: the same analysis first, as its plots line up with this one's. */
  const runGroups = useMemo<SelectGroupDef[] | null>(() => {
    if (!candidates) return null;
    const item = (row: RunSummary, named: boolean) => ({
      value: row.id,
      label: row.name,
      description: [
        named ? (getAnalysis(row.analysis as AnalysisId)?.label ?? phraseCase(row.analysis.replace(/-/g, " "))) : "",
        shortDate(row.finished_at ?? row.created_at),
      ]
        .filter(Boolean)
        .join(", "),
    });
    const same = candidates.filter((row) => row.analysis === run.analysis).map((row) => item(row, false));
    const other = candidates.filter((row) => row.analysis !== run.analysis).map((row) => item(row, true));
    return [
      ...(same.length ? [{ label: "Same analysis", items: same }] : []),
      ...(other.length ? [{ label: "Other analyses", items: other }] : []),
    ];
  }, [candidates, run.analysis]);
  const keyItems = commonKeys.map((key) => ({ value: key, label: phraseCase(plots[key]?.title || key) }));

  const tools = editing ? TOOLS.filter((t) => t.id === tool) : TOOLS;
  const sourceTitle = phraseCase((tool === "compare" ? comparePlot?.title : source?.title) || request.sourceKey);

  return (
    <ModalShell
      open
      onClose={onClose}
      title={editing ? "Edit derived view" : "Analyse a plot"}
      description={
        editing
          ? "Change the view and save it in its place."
          : "Slice a map along a line, keep the area past a level, or compare the plot with another run. The result is added to Derived views, under the plots."
      }
      size="lg"
      className="h-[92vh] max-h-[92vh] max-w-[min(1360px,96vw)]"
      footer={
        <>
          <p className={cn("mr-auto min-w-0 truncate text-meta", problem ? "text-caution" : "text-ink-3")} title={problem ?? undefined}>
            {problem ?? (sessionOnly ? "Kept for this session: a batch member's plots are not stored" : "Saved with the run")}
          </p>
          <button
            type="button"
            className="ui-btn ui-btn-ghost"
            onClick={onClose}
            data-tip="Close the dialog without adding or changing a view."
          >
            Cancel
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-primary"
            onClick={submit}
            disabled={!!problem || !draft}
            data-tip={
              editing
                ? "Replace the derived view with the result shown here."
                : "Add the result shown here to the run's derived views, below its plots."
            }
          >
            {editing ? "Save changes" : "Add to derived views"}
          </button>
        </>
      }
    >
      <div className="grid h-full min-h-0 grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(300px,360px)]">
        <div className="grid min-h-0 grid-rows-[minmax(0,1fr)_minmax(0,1fr)] gap-4">
          <Pane title="Source" subtitle={sourceTitle}>
            {sourcePane ? (
              <D3Plot
                data={sourcePane}
                height="fill"
                className="min-h-0 flex-1"
                toolbar={false}
                preserveView
                guide={guide}
                onPick={
                  tool === "slice" && source
                    ? (x, y) => {
                        const p = slicePick(slice.mode, x, y, source);
                        setSlice((s) => ({
                          ...s,
                          ...(slice.mode === "h" && p.c !== undefined ? { y: p.c } : {}),
                          ...(slice.mode === "v" && p.c !== undefined ? { x: p.c } : {}),
                          ...(p.theta !== undefined ? { theta: p.theta } : {}),
                          ...(p.r !== undefined ? { r: p.r } : {}),
                        }));
                      }
                    : undefined
                }
              />
            ) : (
              <PaneMessage>This plot is not in the run any more.</PaneMessage>
            )}
          </Pane>
          <Pane
            title="Result"
            subtitle={description?.title ?? "Choose what to make"}
            detail={preview?.plot ? description?.detail : undefined}
            note={preview?.zeroDiff ? "These runs give the same values here: the difference is zero everywhere." : null}
          >
            {!preview ? (
              <PaneMessage>{tool === "compare" ? "Choose a run to compare with." : "Set the view up on the right."}</PaneMessage>
            ) : preview.loading ? (
              <PaneMessage>
                <Loader2 className="mr-2 inline h-4 w-4 animate-spin" aria-hidden />
                Loading the other run…
              </PaneMessage>
            ) : !preview.plot ? (
              <PaneMessage tone="caution">{preview.error ?? "This view cannot be made."}</PaneMessage>
            ) : preview.secondary ? (
              <div className="grid min-h-0 flex-1 grid-cols-2 divide-x divide-rule">
                {(
                  [
                    [preview.plot, runName],
                    [preview.secondary, nameOf(compare.otherId)],
                  ] as const
                ).map(([data, name], i) => (
                  <div key={i} className="flex min-h-0 min-w-0 flex-col">
                    <p className="shrink-0 truncate px-4 pt-2 text-label text-ink-2" title={name}>
                      {name}
                    </p>
                    <D3Plot data={data} height="fill" className="min-h-0 flex-1" toolbar={false} />
                  </div>
                ))}
              </div>
            ) : (
              <D3Plot data={preview.plot} height="fill" className="min-h-0 flex-1" toolbar={false} />
            )}
          </Pane>
        </div>

        <div className="min-h-0 overflow-y-auto pr-2">
          <div role="tablist" aria-label="Tool" className="ui-tabs">
            {tools.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tool === t.id}
                disabled={t.needsMap && !isMap}
                title={t.label}
                data-tip={t.needsMap && !isMap ? "This tool needs a map. The chosen plot is a line plot." : t.tip}
                className="ui-tab disabled:cursor-default disabled:opacity-50"
                onClick={() => setTool(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
          {tool === "slice" && bounds && (
            <SliceSettings
              draft={slice}
              onChange={(patch) => setSlice((s) => ({ ...s, ...patch }))}
              bounds={bounds}
              radiusMax={radius?.max ?? null}
              xUnit={xUnit}
              yUnit={yUnit}
            />
          )}
          {tool === "threshold" && (
            <ThresholdSettings draft={threshold} onChange={(patch) => setThreshold((t) => ({ ...t, ...patch }))} unit={zUnit} stats={stats} />
          )}
          {tool === "compare" && (
            <CompareSettings
              draft={compare}
              onChange={(patch) => {
                if (patch.mode) modeTouched.current = true;
                setCompare((c) => ({ ...c, ...patch }));
              }}
              runGroups={runGroups}
              keyItems={keyItems}
              isHeatmap={compareIsMap}
              gridsMatch={gridsMatch || !otherPlot}
              runName={runName}
              nameOf={nameOf}
              loadingRuns={loadingRuns}
              maxOthers={MAX_OTHERS}
            />
          )}
        </div>
      </div>
    </ModalShell>
  );
}

function Pane({
  title,
  subtitle,
  detail,
  note = null,
  children,
}: {
  title: string;
  subtitle: string;
  /** A line of detail after the subtitle, quieter. */
  detail?: string;
  /** Something to know about what the pane shows, under it. */
  note?: string | null;
  children: React.ReactNode;
}) {
  return (
    <section className="ui-card flex min-h-0 flex-col overflow-hidden" aria-label={title}>
      <div className="flex h-11 shrink-0 items-baseline gap-2 border-b border-rule px-4 pt-3">
        <h3 className="ui-label shrink-0 text-ink-3">{title}</h3>
        <p className="min-w-0 shrink truncate text-body text-ink" title={subtitle}>
          {subtitle}
        </p>
        {detail && (
          <p className="ml-auto min-w-0 shrink-[2] truncate pl-3 text-meta text-ink-3" title={detail}>
            {detail}
          </p>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      {note && <p className="shrink-0 border-t border-rule px-4 py-2 text-label text-ink-2">{note}</p>}
    </section>
  );
}

function PaneMessage({ children, tone = "quiet" }: { children: React.ReactNode; tone?: "quiet" | "caution" }) {
  return (
    <div className="flex flex-1 items-center justify-center p-6 text-center">
      <p className={cn("max-w-[48ch] text-body", tone === "caution" ? "text-caution" : "text-ink-3")}>{children}</p>
    </div>
  );
}
