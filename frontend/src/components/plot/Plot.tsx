/**
 * `D3Plot` — the interactive plot component.
 *
 * The component is a column:
 *
 *   view bar   (`toolbar.tsx`)  normal flow, above the plot — never over it
 *   legend     (`legend.tsx`)   HTML chips, multi-series plots only
 *   surface                      the plot itself, three stacked layers:
 *       `<canvas>`        raster: background, heatmap image
 *       `<svg>`           grid, axes, contours, shapes, curves, colour bar
 *       `<svg>` overlay   crosshair, pins, measurement, box-zoom rectangle
 *   readout    (`readout.tsx`)  live values, zoom, pins, measurement
 *
 * The title is not drawn here: the card header owns it.
 *
 * The view lives in a pure reducer (`view-reducer.ts`); every input path —
 * wheel, drag, pinch, box drag, double-click, toolbar — dispatches actions in
 * data units, and the renderers are a pure function of `(data, view, layout)`.
 * `layout.ts` turns the container size into margins, the frame and the tick
 * sets (equal aspect for spatial heatmaps). Canvas/SVG redraws are coalesced
 * into one `requestAnimationFrame`; hover only touches the overlay SVG and the
 * readout, never the canvas. A polar-mesh map redraws a transformed preview
 * while the view moves and an exact screen-resolution raster once it has been
 * still for `SETTLE_MS` (see `render-heatmap.ts`).
 */

import { useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import * as d3 from "d3";
import { cn } from "@/lib/utils";
import { normalisePlotText } from "@/lib/text-case";
import { convertPlotUnits, plotValueFactor } from "@/lib/unit-prefs";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";
import { levelsFromStored, levelsToStored, loadPlotContours, savePlotContours } from "@/lib/plot-contours";
import { computeHover, drawOverlay } from "./overlay";
import { renderHeatmap, settlePolarRaster } from "./render-heatmap";
import { renderLine } from "./render-line";
import { renderPolar } from "./render-polar";
import { layoutPlot } from "./layout";
import { dataExtents, lineSeriesOf, logFloors, polarSeriesOf, prefersLogY } from "./scales";
import { prefersLogColor } from "./color";
import { ACCENT, BG, PLOT_BG } from "./theme";
import { ColorPanel, HelpPopover, PlotViewBar, cursorFor, type PlotPopover } from "./toolbar";
import { PlotReadout, type DrawnSegment } from "./readout";
import { PlotLegend, type LegendEntry } from "./legend";
import { attachInteraction, handleKey, keyAllowed, type PlotTools } from "./interaction";
import type { InteractionContext } from "./interaction";
import { isDefaultView, makeInitialView, viewReducer } from "./view-reducer";
import type { HoverState, PlotData, PlotGuide, ViewState } from "./types";

/** How long the view must be still before a polar map is re-rasterised exactly. */
const SETTLE_MS = 140;

export interface D3PlotProps {
  data: PlotData;
  /**
   * Height of the plot surface in px. `"fill"` takes the parent's height (the
   * pop-out window); omitted, the height follows the width — equal aspect for
   * spatial heatmaps, ≈0.55 × width for line plots.
   */
  height?: number | "fill";
  /** The view bar above the plot (default true). */
  toolbar?: boolean;
  /**
   * The tools the view bar offers (default "full"). "basic" keeps Probe, zoom,
   * reset, contours, log colour and log y; their keys only.
   */
  tools?: PlotTools;
  /** The readout strip under the plot (default true). */
  readout?: boolean;
  /** Seed for the initial view (domains excepted — those come from the data). */
  initialView?: Partial<ViewState>;
  /** Notified on every view change. The view itself is not persisted. */
  onViewChange?: (view: ViewState) => void;
  className?: string;
  /**
   * Offered on a heatmap once a line has been drawn with the Measure tool:
   * turn it into a profile card. The CSV of the line is always
   * offered.
   */
  onSegmentProfile?: (segment: DrawnSegment) => void;
  /**
   * Exact values along a drawn line (a run's maps): see `PlotReadout`. Without
   * it the line's CSV is interpolated from the map.
   */
  onSegmentCsv?: (segment: DrawnSegment) => Promise<void>;
  /** Stem for downloads made from the plot itself (e.g. the drawn-line CSV). */
  exportName?: string;
  /** A position chosen elsewhere (data x), drawn as a vertical line. */
  cursorX?: number | null;
  /** A second, pinned position (data x) drawn as a dashed line with a short label, e.g. "A". */
  markX?: { x: number; label: string } | null;
  /** A click in the plot chooses a position (data x, y) instead of pinning. */
  onPick?: (x: number, y: number) => void;
  /** Where a slice being set up will sample, drawn in lime over the data. */
  guide?: PlotGuide | null;
  /**
   * Keep the zoom and pan when new data arrives with the same extent — a map
   * whose values change while its window stays put (the route explorer's
   * cross-section as the position moves). Off, new data resets the view.
   */
  preserveView?: boolean;
  /**
   * Identifies a stored plot (`"<runId>:<plotKey>"`): its contour choice —
   * custom levels and labels — is remembered under this key. Without it the
   * choice lasts as long as the plot is shown.
   */
  viewKey?: string;
}

export function D3Plot({
  data: rawData,
  height,
  toolbar = true,
  tools = "full",
  readout = true,
  initialView,
  onViewChange,
  className,
  onSegmentProfile,
  onSegmentCsv,
  exportName,
  cursorX = null,
  markX = null,
  onPick,
  guide = null,
  preserveView = false,
  viewKey,
}: D3PlotProps) {
  /* Every label phrase-cased and every value in the viewer's units, once per
   * plot object and unit choice (the caches key on it). */
  const unitPrefs = useUnitPrefs();
  const data = useMemo(() => convertPlotUnits(normalisePlotText(rawData), unitPrefs), [rawData, unitPrefs]);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const overlayRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<HoverState | null>(null);
  const [dragging, setDragging] = useState(false);
  const [popover, setPopover] = useState<PlotPopover>(null);
  /** Visually hidden announcement for screen readers. */
  const [announcement, setAnnouncement] = useState("");
  /** Grow-only left margin while zoomed, so the frame does not jitter. */
  const [leftFloor, setLeftFloor] = useState(0);
  /** Bumped when an exact polar raster is ready, to redraw with it. */
  const [rasterTick, setRasterTick] = useState(0);

  const fill = height === "fill";
  const rawClipId = useId();
  const clipId = useMemo(() => `plot-clip-${rawClipId.replace(/[^a-zA-Z0-9_-]/g, "")}`, [rawClipId]);

  const [view, dispatch] = useReducer(viewReducer, undefined, () => {
    const saved = viewKey ? loadPlotContours(viewKey) : null;
    return makeInitialView(dataExtents(data), {
      logColor: prefersLogColor(data),
      logY: prefersLogY(data),
      ...(saved
        ? {
            contourLevels: levelsFromStored(saved.levels, plotValueFactor(rawData, unitPrefs)),
            contourLabels: saved.labels,
          }
        : {}),
      ...initialView,
    });
  });
  /* The scales new data opens with, unless the user has chosen otherwise. */
  const autoScale = useRef({ logColor: view.logColor, logY: view.logY });

  /* A change of units rescales a colour range and contour levels the user
   * chose, so they still mark the same field values. */
  const seenUnits = useRef(unitPrefs);
  useEffect(() => {
    if (seenUnits.current === unitPrefs) return;
    const ratio = plotValueFactor(rawData, unitPrefs) / plotValueFactor(rawData, seenUnits.current);
    seenUnits.current = unitPrefs;
    if (!Number.isFinite(ratio) || ratio === 1) return;
    if (view.colorRange) {
      dispatch({ type: "SET_COLOR", colorRange: [view.colorRange[0] * ratio, view.colorRange[1] * ratio] });
    }
    if (view.contourLevels) {
      dispatch({ type: "SET_CONTOUR_LEVELS", levels: view.contourLevels.map((v) => v * ratio) });
    }
  }, [unitPrefs, rawData, view.colorRange, view.contourLevels]);

  /* The contour choice of a stored plot: loaded when the key changes,
   * saved (in stored units) whenever it changes. */
  const valueFactor = useRef(1);
  useEffect(() => {
    valueFactor.current = plotValueFactor(rawData, unitPrefs);
  });
  const seenViewKey = useRef(viewKey);
  /** Set while a newly loaded choice is on its way: the view still shows the old plot's. */
  const loading = useRef(false);
  useEffect(() => {
    if (seenViewKey.current === viewKey) return;
    seenViewKey.current = viewKey;
    loading.current = true;
    const saved = viewKey ? loadPlotContours(viewKey) : null;
    dispatch({ type: "SET_CONTOUR_LEVELS", levels: levelsFromStored(saved?.levels ?? null, valueFactor.current) });
    dispatch({ type: "SET_CONTOUR_LABELS", on: saved?.labels ?? false });
  }, [viewKey]);
  useEffect(() => {
    if (loading.current) {
      loading.current = false;
      return;
    }
    if (!viewKey) return;
    savePlotContours(viewKey, {
      levels: levelsToStored(view.contourLevels, valueFactor.current),
      labels: view.contourLabels,
    });
  }, [viewKey, view.contourLevels, view.contourLabels]);

  /* The basic tools have no Pan, Box zoom or Measure mode to stay in, nor a colour panel. */
  useEffect(() => {
    if (tools !== "basic") return;
    if (view.mode !== "probe") dispatch({ type: "SET_MODE", mode: "probe" });
    if (popover === "color") setPopover(null);
  }, [tools, view.mode, popover]);

  const isPolar = data.type === "polar";
  const floors = useMemo(() => logFloors(data, view.hiddenSeries), [data, view.hiddenSeries]);

  const fixedHeight = fill ? Math.max(0, Math.floor(size.h)) : typeof height === "number" ? height : null;
  const layout = useMemo(
    () =>
      layoutPlot({
        data,
        view,
        floors,
        width: Math.floor(size.w),
        height: fixedHeight,
        minLeft: leftFloor,
      }),
    [data, view, floors, size.w, fixedHeight, leftFloor],
  );
  const { geom, scales } = layout;
  const ready = size.w >= 120 && geom.plotW >= 50 && geom.plotH >= 50;

  const legend: LegendEntry[] = useMemo(() => {
    if (data.type === "multi_line") return lineSeriesOf(data).map((s) => ({ label: s.label, color: s.color }));
    if (data.type === "polar") {
      return polarSeriesOf(data).map((s) => ({ label: s.label, color: s.color || ACCENT }));
    }
    return [];
  }, [data]);

  /* ── New data: a fresh extent and a clean view ───────────────────────── */
  const seenData = useRef(data);
  const seenExtents = useRef(dataExtents(data));
  useEffect(() => {
    if (seenData.current === data) return;
    seenData.current = data;
    const extents = dataExtents(data);
    const same =
      preserveView &&
      (["x", "y", "r"] as const).every(
        (k) => extents[k][0] === seenExtents.current[k][0] && extents[k][1] === seenExtents.current[k][1],
      );
    seenExtents.current = extents;
    // Follow the new data's defaults for any scale the user has not switched.
    const follow = {
      logColor: view.logColor === autoScale.current.logColor,
      logY: view.logY === autoScale.current.logY,
    };
    const next = { logColor: prefersLogColor(data), logY: prefersLogY(data) };
    autoScale.current = next;
    if (same) {
      if (follow.logColor && view.logColor !== next.logColor) dispatch({ type: "TOGGLE_LOG", axis: "color" });
      if (follow.logY && view.logY !== next.logY) dispatch({ type: "TOGGLE_LOG", axis: "y" });
      return;
    }
    setHover(null);
    dispatch({
      type: "INIT",
      extents,
      logColor: follow.logColor ? next.logColor : undefined,
      logY: follow.logY ? next.logY : undefined,
    });
  }, [data, preserveView, view.logColor, view.logY]);

  /* ── Hidden series change the auto domain ────────────────────────────── */
  // Keyed on the array's identity rather than its contents: the reducer only
  // replaces it when the legend selection actually changes, and comparing
  // references keeps this effect from re-running (and re-fitting) on every
  // pan frame. The first render needs no fit — `INIT` already did it.
  const appliedHidden = useRef(view.hiddenSeries);
  useEffect(() => {
    if (appliedHidden.current === view.hiddenSeries) return;
    appliedHidden.current = view.hiddenSeries;
    dispatch({ type: "SET_EXTENTS", extents: dataExtents(data, view.hiddenSeries) });
  }, [data, view.hiddenSeries]);

  /* ── Left margin: follows the labels at the default view, grows only while
     zoomed (a narrower label must not shift the frame mid-gesture). ─────── */
  useEffect(() => {
    const target = isDefaultView(view) ? layout.leftNeeded : Math.max(leftFloor, layout.leftNeeded);
    if (target !== leftFloor) setLeftFloor(target);
  }, [view, layout.leftNeeded, leftFloor]);

  /* ── Surface size ────────────────────────────────────────────────────── */
  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      for (const e of entries) {
        const { width: w, height: h } = e.contentRect;
        setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
      }
    });
    obs.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => obs.disconnect();
  }, []);

  /* ── Live context for the (once-attached) input handlers ─────────────── */
  const ctxRef = useRef<InteractionContext | null>(null);
  useEffect(() => {
    ctxRef.current = ready
      ? { data, view, geom, scales, isPolar, floors, aspectLocked: layout.aspectLocked }
      : null;
  });

  /* ── The pick handler, read by the once-attached click listener ─────── */
  const onPickRef = useRef(onPick);
  useEffect(() => {
    onPickRef.current = onPick;
  }, [onPick]);

  /* ── Report view changes ─────────────────────────────────────────────── */
  const onViewChangeRef = useRef(onViewChange);
  useEffect(() => {
    onViewChangeRef.current = onViewChange;
  }, [onViewChange]);
  useEffect(() => {
    onViewChangeRef.current?.(view);
  }, [view]);

  /* ── Main render (canvas + base SVG), coalesced to one frame ─────────── */
  const frameRef = useRef<number | null>(null);
  const settleRef = useRef<number | null>(null);
  const drawnRef = useRef(false);
  useEffect(() => {
    const canvas = canvasRef.current;
    const svgEl = svgRef.current;
    if (!canvas || !svgEl || !ready) return;

    const draw = () => {
      const { width, height: h, plotW, plotH } = geom;

      /* ── Canvas: device pixels, drawn in CSS pixels ────────────────── */
      const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${h}px`;
      const ctx = canvas.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, width, h);
      ctx.fillStyle = PLOT_BG;
      ctx.fillRect(geom.left, geom.top, plotW, plotH);

      /* ── SVG setup ─────────────────────────────────────────────────── */
      const svg = d3.select(svgEl).attr("width", width).attr("height", h);
      svg.selectAll("*").remove();
      svg
        .append("defs")
        .append("clipPath")
        .attr("id", clipId)
        .append("rect")
        .attr("x", geom.left)
        .attr("y", geom.top)
        .attr("width", plotW)
        .attr("height", plotH);

      /* ── Dispatch by type ──────────────────────────────────────────── */
      if (data.type === "heatmap" && data.x && data.y && data.z) {
        const { pendingExact } = renderHeatmap(ctx, svg, layout, data, view, clipId);
        if (pendingExact) {
          // Superseded by every later draw (the effect cleanup clears it), so
          // this only fires once the view has stopped moving.
          settleRef.current = window.setTimeout(() => {
            settleRef.current = null;
            settlePolarRaster(data, view, layout, dpr);
            setRasterTick((n) => n + 1);
          }, SETTLE_MS);
        }
      } else if (data.type === "polar") {
        renderPolar(ctx, svg, geom, data, view, floors);
      } else if (data.type === "line" || data.type === "multi_line") {
        renderLine(svg, layout, data, view, clipId);
      }
    };

    const cleanup = () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
      if (settleRef.current !== null) {
        window.clearTimeout(settleRef.current);
        settleRef.current = null;
      }
    };

    // The very first paint is synchronous: a plot must never hand a blank
    // canvas to the PNG exporter, and a hidden tab's `requestAnimationFrame`
    // may not run for a long time. Every later update is coalesced.
    if (!drawnRef.current) {
      drawnRef.current = true;
      draw();
      return cleanup;
    }

    cleanup();
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = null;
      draw();
    });

    return cleanup;
  }, [data, geom, layout, view, ready, clipId, floors, rasterTick]);

  /* ── Overlay (hover marks, pins, measurement) — never touches the canvas ─ */
  useEffect(() => {
    const el = overlayRef.current;
    if (!el || !ready) return;
    drawOverlay(el, { data, geom, scales, view, hover, isPolar, floors, cursorX, markX, guide });
  }, [data, geom, scales, view, hover, isPolar, ready, floors, cursorX, markX, guide]);

  /* ── Input binding (attached once) ───────────────────────────────────── */
  useEffect(() => {
    const el = overlayRef.current;
    if (!el) return;
    return attachInteraction({
      svgEl: el,
      getContext: () => ctxRef.current,
      dispatch,
      onHover: setHover,
      computeHover: (ctx, px, py) =>
        computeHover(ctx.data, ctx.view, ctx.geom, ctx.scales, px, py, ctx.floors),
      announce: setAnnouncement,
      getPick: () => onPickRef.current,
    });
  }, []);

  /* ── Drag cursor feedback ────────────────────────────────────────────── */
  useEffect(() => {
    if (!dragging) return;
    const up = () => setDragging(false);
    window.addEventListener("pointerup", up);
    return () => window.removeEventListener("pointerup", up);
  }, [dragging]);

  return (
    <div
      data-plot-root=""
      onKeyDown={(event) => {
        // Never swallow typing in the colour panel's inputs, or keys meant
        // for a focused button / menu.
        const target = event.target as HTMLElement;
        if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return;
        if (target?.closest("[role=dialog],[role=listbox],[role=menu]")) return;
        const ctx = ctxRef.current;
        if (!ctx) return;
        if (!keyAllowed(event.key, tools, isPolar)) return;
        if (handleKey(event, ctx, dispatch, () => setPopover(popover === "help" ? null : "help"))) {
          event.preventDefault();
        }
      }}
      className={cn("relative flex min-w-0 flex-col bg-panel", fill && "h-full", className)}
    >
      {toolbar && (
        <PlotViewBar
          data={data}
          view={view}
          dispatch={dispatch}
          isPolar={isPolar}
          popover={popover}
          setPopover={setPopover}
          tools={tools}
        />
      )}

      <PlotLegend entries={legend} hidden={view.hiddenSeries} dispatch={dispatch} />

      <div
        ref={surfaceRef}
        data-plot-surface=""
        tabIndex={0}
        role="img"
        aria-label={data.title || "Plot"}
        className={cn(
          "relative w-full min-w-0 overflow-hidden outline-none",
          "focus-visible:[box-shadow:inset_0_0_0_1px_rgba(204,255,0,0.6)]",
          fill && "min-h-0 flex-1",
        )}
        style={fill ? undefined : { height: `${geom.height}px` }}
      >
        <canvas ref={canvasRef} style={{ position: "absolute", top: 0, left: 0 }} />
        <svg ref={svgRef} style={{ position: "absolute", top: 0, left: 0, overflow: "hidden" }} />
        <svg
          ref={overlayRef}
          className="plot-overlay"
          onPointerDown={() => view.mode === "pan" && setDragging(true)}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            overflow: "hidden",
            pointerEvents: "none",
            cursor: cursorFor(view.mode, dragging),
            touchAction: "none",
          }}
        />
        <span
          data-export-hide=""
          aria-live="polite"
          className="sr-only absolute h-px w-px overflow-hidden"
          style={{ clip: "rect(0 0 0 0)", clipPath: "inset(50%)", whiteSpace: "nowrap" }}
        >
          {announcement}
        </span>
      </div>

      {readout && (
        <PlotReadout
          data={data}
          view={view}
          hover={hover}
          isPolar={isPolar}
          dispatch={dispatch}
          onSegmentProfile={onSegmentProfile}
          onSegmentCsv={onSegmentCsv}
          exportName={exportName}
          picks={!!onPick}
        />
      )}

      {popover === "color" && data.type === "heatmap" && (
        <ColorPanel data={data} view={view} dispatch={dispatch} onClose={() => setPopover(null)} />
      )}
      {popover === "help" && <HelpPopover tools={tools} onClose={() => setPopover(null)} />}
    </div>
  );
}
