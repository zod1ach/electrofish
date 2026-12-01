/**
 * The figure editor: one plot made into a figure for a report or a paper.
 *
 *   ┌ Figure ─────────────────────────────────────────────────────── ✕ ┐
 *   │ ┌──────────────────────────────────┐  Size · Look · Text · Axes  │
 *   │ │                                  │  Colour or Lines · Model    │
 *   │ │     the figure, as it will be    │  (scrolls)                  │
 *   │ │     saved, scaled to fit         │                             │
 *   │ └──────────────────────────────────┘                             │
 *   │ 140 × 98 mm · 1654 × 1157 px at 300 dpi                          │
 *   ├──────────────────────────────────────────────────────────────────┤
 *   │ Start over                         Copy image    Save PNG        │
 *   └──────────────────────────────────────────────────────────────────┘
 *
 * The preview is the figure itself drawn at screen resolution — the same
 * layout and drawing as the saved file — so what you see is what you get. The
 * saved PNG states its resolution, so it opens at its physical size.
 *
 * For a stored plot of a single-file run, Model recomputes the plot with
 * changed file parameters or run options through `POST /runs/{id}/replot`;
 * the file and the run are never written.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, ClipboardCopy, ImageDown, Loader2 } from "lucide-react";
import { ModalShell } from "@/components/ui/modal-shell";
import type { PlotData } from "@/components/plot/types";
import { isGeographicHeatmap } from "@/components/plot/layout";
import { plotFileBase } from "@/lib/plot-export";
import { replotRun } from "@/lib/runs";
import { convertPlotUnits } from "@/lib/unit-prefs";
import {
  FONT_FAMILIES,
  defaultFigureSpec,
  drawnToScale,
  fromPt,
  ptToPx,
  seriesFor,
  specProblem,
  type FigureFont,
  type FigureSeed,
  type FigureSpec,
} from "@/lib/figure/spec";
import { layoutFigure } from "@/lib/figure/layout";
import { withDpi } from "@/lib/figure/png";
import { printNumber } from "@/lib/figure/ticks";
import type { Run } from "@/types/runs";
import { canvasMeasure, drawFigure, renderFigure } from "./render-figure";
import {
  AxesControls,
  ColourControls,
  LineControls,
  LookControls,
  MapControls,
  ModelControls,
  NO_CHANGES,
  SizeControls,
  TextControls,
  type ModelChanges,
} from "./figure-controls";

/** A stored plot of a single-file run, whose model the figure may change. */
export interface FigureSource {
  projectId: string;
  run: Run;
}

export interface FigureEditorProps {
  open: boolean;
  onClose: () => void;
  plot: PlotData;
  plotKey: string;
  runName: string;
  /** The plot's view on screen when the editor opened: its zoom, colours and scales. */
  seed?: FigureSeed;
  source?: FigureSource | null;
  /** Applied to a recomputed plot, as the card applied it to the stored one (polar or linear axes). */
  transform?: (plot: PlotData) => PlotData;
  /** Settings to start from in place of the defaults, such as a subtitle shown. */
  initialSpec?: Partial<FigureSpec>;
}

/** Analyses whose map window is a run option, so a figure can widen it. */
const WINDOWED = new Set(["hvac-cross-section", "dc-cross-section"]);

export function FigureEditor(props: FigureEditorProps) {
  if (!props.open) return null;
  return <FigureEditorDialog {...props} />;
}

function FigureEditorDialog({ onClose, plot: givenPlot, plotKey, runName, seed, source = null, transform, initialSpec }: FigureEditorProps) {
  /* The figure shows values in the viewer's units, as the card it came from did. */
  const storedPlot = useMemo(() => convertPlotUnits(givenPlot), [givenPlot]);
  const [plot, setPlot] = useState(storedPlot);
  const [spec, setSpec] = useState<FigureSpec>(() => ({ ...defaultFigureSpec(storedPlot, seed), ...initialSpec }));
  const set = useCallback((patch: Partial<FigureSpec>) => setSpec((s) => ({ ...s, ...patch })), []);
  const problem = specProblem(spec);
  const scaled = plot.type === "heatmap" && drawnToScale(plot);

  /* ── Model ── */
  const [changes, setChanges] = useState<ModelChanges>(NO_CHANGES);
  const [computing, setComputing] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [recomputed, setRecomputed] = useState(false);

  const adopt = useCallback(
    (next: PlotData) => {
      setPlot(next);
      // Keep the lines' own styles; a plot that gained or lost a line takes the new list.
      setSpec((s) => ({
        ...s,
        series: seriesFor(next, s.theme, s.series).map((x, i) => (s.series[i] ? { ...x, color: s.series[i].color } : x)),
      }));
    },
    [],
  );

  const recompute = useCallback(
    async (next: ModelChanges) => {
      if (!source) return;
      setComputing(true);
      setModelError(null);
      try {
        const fresh = await replotRun(source.projectId, source.run.id, plotKey, next);
        adopt(convertPlotUnits(transform ? transform(fresh) : fresh));
        setRecomputed(true);
      } catch (e) {
        setModelError(e instanceof Error ? e.message : String(e));
      } finally {
        setComputing(false);
      }
    },
    [source, plotKey, adopt, transform],
  );

  const backToRun = () => {
    setChanges(NO_CHANGES);
    setModelError(null);
    setRecomputed(false);
    adopt(storedPlot);
  };

  /* ── Limits past the computed map ── */
  const computed = useMemo(() => {
    if (plot.type !== "heatmap" || !plot.x?.length || !plot.y?.length) return null;
    const ys = plot.y as number[];
    return { x0: plot.x[0], x1: plot.x[plot.x.length - 1], y0: ys[0], y1: ys[ys.length - 1] };
  }, [plot]);
  const beyond =
    !!computed &&
    ((spec.xMin !== null && spec.xMin < computed.x0 - 1e-9) ||
      (spec.xMax !== null && spec.xMax > computed.x1 + 1e-9) ||
      (spec.yMin !== null && spec.yMin < computed.y0 - 1e-9) ||
      (spec.yMax !== null && spec.yMax > computed.y1 + 1e-9));
  const canWiden = !!source && WINDOWED.has(source.run.analysis);
  const widen = () => {
    if (!computed) return;
    const next: ModelChanges = {
      ...changes,
      options: {
        ...changes.options,
        x_min: spec.xMin ?? computed.x0,
        x_max: spec.xMax ?? computed.x1,
        y_min: spec.yMin ?? computed.y0,
        y_max: spec.yMax ?? computed.y1,
      },
    };
    setChanges(next);
    void recompute(next);
  };
  const windowNote =
    beyond && computed ? (
      <div className="ui-well space-y-2 p-3">
        <p className="ui-help">
          The map was computed for x {printNumber(computed.x0)} to {printNumber(computed.x1)} and y {printNumber(computed.y0)} to{" "}
          {printNumber(computed.y1)}, so the figure is blank past that.
        </p>
        {canWiden && (
          <button
            type="button"
            className="ui-btn ui-btn-secondary ui-btn-sm"
            data-tip="Compute the map again over the axis limits set here, so the figure is filled to its edges. Nothing is saved."
            onClick={widen}
            disabled={computing}
          >
            Compute the map over these limits
          </button>
        )}
      </div>
    ) : null;

  /* ── Saving ── */
  const [status, setStatus] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  const [busy, setBusy] = useState<"save" | "copy" | null>(null);
  const fileName = `${plotFileBase(runName, plotKey)}-figure`;

  const makeBlob = async (): Promise<Blob> => {
    await fontsReady(spec.font);
    const { canvas } = renderFigure(plot, spec);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("The image could not be encoded.");
    const bytes = withDpi(new Uint8Array(await blob.arrayBuffer()), spec.dpi);
    return new Blob([bytes], { type: "image/png" });
  };

  const save = async () => {
    setBusy("save");
    setStatus(null);
    try {
      const blob = await makeBlob();
      const href = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = href;
      link.download = `${fileName}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
      setStatus({ text: `Saved ${fileName}.png`, tone: "ok" });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : "The figure could not be saved.", tone: "error" });
    } finally {
      setBusy(null);
    }
  };

  const copy = async () => {
    setBusy("copy");
    setStatus(null);
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
        throw new Error("This browser cannot copy images. Save the PNG instead.");
      }
      const blob = await makeBlob();
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setStatus({ text: "Copied. Paste it into your document.", tone: "ok" });
    } catch (e) {
      setStatus({ text: e instanceof Error ? e.message : "The figure could not be copied.", tone: "error" });
    } finally {
      setBusy(null);
    }
  };

  const startOver = () => {
    setSpec({ ...defaultFigureSpec(storedPlot, seed), ...initialSpec });
    backToRun();
    setStatus(null);
  };

  return (
    <ModalShell
      open
      onClose={onClose}
      title={`Figure of ${storedPlot.title || plotKey}`}
      description="Set the size, text, scales and colours, change the model if you need to, and save the figure. The run and its file are not changed."
      size="lg"
      className="h-[94vh] max-h-[94vh] max-w-[min(1440px,96vw)]"
      footer={
        <>
          <button
            type="button"
            className="ui-btn ui-btn-ghost mr-auto"
            data-tip="Put every setting back as it was when the editor opened, and drop any model changes."
            onClick={startOver}
            disabled={computing}
          >
            Start over
          </button>
          {status && (
            <p
              className={status.tone === "error" ? "min-w-0 truncate text-meta text-alert" : "min-w-0 truncate text-meta text-ink-2"}
              title={status.text}
              role="status"
            >
              {status.tone === "ok" && <Check className="mr-1 inline h-3.5 w-3.5 text-good" aria-hidden />}
              {status.text}
            </p>
          )}
          <button
            type="button"
            className="ui-btn ui-btn-secondary"
            data-tip="Copy the figure at the size and resolution set here, ready to paste into a document or slide."
            onClick={copy}
            disabled={!!problem || busy !== null}
          >
            {busy === "copy" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ClipboardCopy className="h-4 w-4" aria-hidden />}
            Copy image
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-primary"
            data-tip="Save the figure as a PNG at the size and resolution set here. The file records its dpi so it prints at that size."
            onClick={save}
            disabled={!!problem || busy !== null}
          >
            {busy === "save" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <ImageDown className="h-4 w-4" aria-hidden />}
            Save PNG
          </button>
        </>
      }
    >
      <div className="grid h-full min-h-0 grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(320px,380px)]">
        <FigurePreview plot={plot} spec={spec} problem={problem} computing={computing} />
        <div className="min-h-0 overflow-y-auto pr-2">
          <SizeControls spec={spec} set={set} drawnToScale={scaled} />
          <LookControls spec={spec} set={set} plot={plot} />
          <TextControls spec={spec} set={set} plot={plot} />
          <AxesControls spec={spec} set={set} plot={plot} drawnToScale={scaled} windowNote={windowNote} />
          {isGeographicHeatmap(plot) && <MapControls spec={spec} set={set} />}
          {plot.type === "heatmap" ? (
            <ColourControls spec={spec} set={set} plot={plot} />
          ) : (
            spec.series.length > 0 && <LineControls spec={spec} set={set} plot={plot} />
          )}
          {source && (
            <ModelControls
              run={source.run}
              changes={changes}
              onChange={setChanges}
              onRecompute={() => void recompute(changes)}
              onReset={backToRun}
              computing={computing}
              error={modelError}
              recomputed={recomputed}
            />
          )}
        </div>
      </div>
    </ModalShell>
  );
}

/** Wait for the figure's font, so text is measured and drawn in it. */
async function fontsReady(font: FigureFont): Promise<void> {
  if (typeof document === "undefined" || !document.fonts) return;
  if (font === "plex") {
    await Promise.all([
      document.fonts.load(`400 12px ${FONT_FAMILIES.plex}`),
      document.fonts.load(`600 12px ${FONT_FAMILIES.plex}`),
    ]).catch(() => undefined);
  }
  await document.fonts.ready;
}

/* ── Preview ── */

/** Pixels the preview canvas may use, so a large figure stays quick to redraw. */
const PREVIEW_MAX_PIXELS = 4e6;

function FigurePreview({
  plot,
  spec,
  problem,
  computing,
}: {
  plot: PlotData;
  spec: FigureSpec;
  problem: string | null;
  computing: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const measureBox = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measureBox();
    const ro = new ResizeObserver(measureBox);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Text widths for the figure's font, measured again once the font has
  // loaded so no width cached from a fallback font survives.
  const [measure, setMeasure] = useState(() => canvasMeasure(FONT_FAMILIES[spec.font]));
  useEffect(() => {
    let live = true;
    setMeasure(() => canvasMeasure(FONT_FAMILIES[spec.font]));
    void fontsReady(spec.font).then(() => {
      if (live) setMeasure(() => canvasMeasure(FONT_FAMILIES[spec.font]));
    });
    return () => {
      live = false;
    };
  }, [spec.font]);
  const layout = useMemo(() => (problem ? null : layoutFigure(plot, spec, measure)), [plot, spec, measure, problem]);

  const margin = 24;
  const scale =
    layout && box.w > 0 && box.h > 0
      ? Math.max(0.05, Math.min((box.w - 2 * margin) / layout.width, (box.h - 2 * margin) / layout.height))
      : 0;

  useEffect(() => {
    if (!layout || !(scale > 0)) return;
    // A short pause while typing, then one redraw (setTimeout, not
    // requestAnimationFrame: a hidden window never runs animation frames).
    // The canvas takes its new on-screen size in the same step as its new
    // pixels, so an old drawing is never shown stretched to a new shape.
    const timer = window.setTimeout(() => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (!canvas || !ctx) return;
      let k = scale * Math.min(2, window.devicePixelRatio || 1);
      const pixels = layout.width * layout.height * k * k;
      if (pixels > PREVIEW_MAX_PIXELS) k *= Math.sqrt(PREVIEW_MAX_PIXELS / pixels);
      canvas.width = Math.max(1, Math.round(layout.width * k));
      canvas.height = Math.max(1, Math.round(layout.height * k));
      canvas.style.width = `${Math.round(layout.width * scale)}px`;
      canvas.style.height = `${Math.round(layout.height * scale)}px`;
      drawFigure(ctx, plot, spec, layout, canvas.width / layout.width, measure);
    }, 80);
    return () => window.clearTimeout(timer);
  }, [layout, scale, plot, spec, measure]);

  const sizeText = layout
    ? `${fmtLength(fromPt(layout.width, spec.unit))} × ${fmtLength(fromPt(layout.height, spec.unit))} ${spec.unit}, ${ptToPx(
        layout.width,
        spec.dpi,
      )} × ${ptToPx(layout.height, spec.dpi)} px at ${spec.dpi} dpi`
    : "";

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div
        ref={hostRef}
        className="relative flex min-h-[320px] flex-1 items-center justify-center overflow-hidden rounded-md border border-rule bg-sunken"
      >
        {problem ? (
          <p className="ui-help max-w-[48ch] px-6 text-center">{problem}</p>
        ) : (
          <canvas
            ref={canvasRef}
            role="img"
            aria-label={`Preview of the figure: ${spec.showTitle ? spec.title : plot.title}`}
            className={computing ? "opacity-40 shadow-pop transition-opacity" : "shadow-pop transition-opacity"}
          />
        )}
      </div>
      {computing ? (
        <p className="ui-meta inline-flex items-center gap-2 text-ink-2" role="status">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          Computing the plot with the changed model…
        </p>
      ) : layout?.warning ? (
        <p className="ui-meta min-w-0 truncate text-caution" title={layout.warning} role="status">
          {layout.warning}
        </p>
      ) : (
        <p
          className="ui-meta ui-num min-w-0 truncate"
          title={sizeText}
          data-tip="The figure's printed size and its size in pixels at the chosen resolution. The preview above is scaled to fit."
        >
          {sizeText}
        </p>
      )}
    </div>
  );
}

function fmtLength(v: number): string {
  return String(Number(v.toFixed(v >= 100 ? 0 : 1)));
}
