/**
 * Pointer, wheel and touch binding for the plot overlay.
 *
 * Everything that changes the view is funnelled through the reducer in data
 * units — nothing here keeps view state of its own:
 *
 *  - **drag / pinch** use `d3.zoom` on the overlay SVG. Each event's transform
 *    is decomposed against the previous one into "scale about a screen point"
 *    or "translate", converted to data units and dispatched as `ZOOM` / `PAN`.
 *    On gesture end the behaviour is re-anchored to `d3.zoomIdentity`, so the
 *    d3 transform never drifts away from the reducer's view.
 *  - **wheel** is handled directly rather than through `d3.zoom`, because the
 *    axes it may touch depend on the plot type (heatmap both axes, line x
 *    with Shift for y, polar the radial extent) and `d3.zoom` has no
 *    per-axis scaling. The anchor is still the cursor.
 *  - **box zoom** is a plain pointer drag writing `SET_BOX` then `BOX_ZOOM`;
 *    on an equal-aspect heatmap it is followed by `LOCK_ASPECT`, so the
 *    zoomed window still shows a circle as a circle.
 *  - **double-click** resets.
 *  - **measure** clicks on a map snap to a cable, conductor or core centre
 *    within `SNAP_PX`, so "from the cable centre outwards" starts exactly on
 *    the axis.
 *
 * The legend is an HTML chip row (`legend.tsx`), so it handles its own clicks
 * and needs no hit test here.
 *
 * The 1x–200x clamp and the pan bound live in the reducer, not here.
 */

import * as d3 from "d3";
import { PIN_HIT_PX, pinPixels, probePoint } from "./overlay";
import type { CartesianScales, LogFloors, PlotGeom } from "./scales";
import { MAX_ZOOM } from "./view-reducer";
import type { BoxRect, HoverState, PlotAction, PlotData, ViewState } from "./types";

export interface InteractionContext {
  data: PlotData;
  view: ViewState;
  geom: PlotGeom;
  scales: CartesianScales;
  isPolar: boolean;
  floors: LogFloors;
  /** Equal-aspect heatmap: box zoom keeps both axes at one zoom factor. */
  aspectLocked: boolean;
}

export interface InteractionDeps {
  svgEl: SVGSVGElement;
  /** Read live context — the listeners are attached once, the view changes. */
  getContext: () => InteractionContext | null;
  dispatch: (action: PlotAction) => void;
  onHover: (hover: HoverState | null) => void;
  computeHover: (ctx: InteractionContext, px: number, py: number) => HoverState | null;
  /** Spoken feedback when a pin is placed. */
  announce?: (text: string) => void;
  /**
   * The plot's live pick handler, if any. When there is one, a probe-mode
   * click hands it the clicked data point instead of dropping a pin.
   */
  getPick?: () => ((x: number, y: number) => void) | null | undefined;
}

const EPS = 1e-9;

/** A measure click this close (px) to a shape centre lands on the centre. */
export const SNAP_PX = 10;

/** Centres a measured line snaps to on a map: cables, conductors and cores. */
export function snapTargets(data: PlotData): { x: number; y: number }[] {
  if (data.type !== "heatmap") return [];
  const out: { x: number; y: number }[] = [];
  for (const s of data.shapes ?? []) {
    if ((s.type === "circle" || s.type === "core") && Number.isFinite(s.cx) && Number.isFinite(s.cy)) {
      out.push({ x: s.cx, y: s.cy });
    }
  }
  return out;
}

/** `p`, or the nearest snap target within `SNAP_PX` of pixel (px, py). */
export function snapPoint(
  ctx: Pick<InteractionContext, "data" | "geom" | "scales">,
  p: { x: number; y: number },
  px: number,
  py: number,
): { x: number; y: number } {
  let best = p;
  let bestD = SNAP_PX;
  for (const t of snapTargets(ctx.data)) {
    const d = Math.hypot(ctx.geom.left + ctx.scales.x(t.x) - px, ctx.geom.top + ctx.scales.y(t.y) - py);
    if (d <= bestD) {
      best = t;
      bestD = d;
    }
  }
  return best;
}

function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Attach every input handler; returns the detach function. */
export function attachInteraction(deps: InteractionDeps): () => void {
  const { svgEl, getContext, dispatch, onHover, computeHover, announce, getPick } = deps;
  const sel = d3.select(svgEl);

  /** Cursor position in the plot's own data units (θ/value when polar). */
  const dataPointAt = (
    ctx: InteractionContext,
    px: number,
    py: number,
  ): { x: number; y: number } | null => {
    if (ctx.isPolar) {
      const h = computeHover(ctx, px, py);
      return h && h.x !== null && h.y !== null ? { x: h.x, y: h.y } : null;
    }
    if (!inPlot(ctx.geom, px, py)) return null;
    const x = ctx.scales.x.invert(px - ctx.geom.left);
    const y = ctx.scales.y.invert(py - ctx.geom.top);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  };

  /* ── Drag / pinch via d3.zoom ──────────────────────────────────────── */

  let last = d3.zoomIdentity;

  const zoom = d3
    .zoom<SVGSVGElement, unknown>()
    // Per-gesture bound only; the absolute 1x–200x limit is the reducer's.
    .scaleExtent([1 / MAX_ZOOM, MAX_ZOOM])
    .filter((event: Event & { button?: number }) => {
      const ctx = getContext();
      if (!ctx || ctx.isPolar) return false;
      if (event.type === "wheel" || event.type === "dblclick") return false;
      if (ctx.view.mode === "box" || ctx.view.mode === "measure") return false;
      return !event.button;
    })
    .on("zoom", (event: d3.D3ZoomEvent<SVGSVGElement, unknown>) => {
      const ctx = getContext();
      if (!ctx) return;
      const t = event.transform as d3.ZoomTransform;

      // Incremental transform T with t = T ∘ last.
      const dk = t.k / last.k;
      const tx = t.x - dk * last.x;
      const ty = t.y - dk * last.y;
      last = t;

      if (Math.abs(dk - 1) > EPS) {
        // A similarity with k ≠ 1 is exactly "scale about its fixed point".
        const fx = tx / (1 - dk);
        const fy = ty / (1 - dk);
        dispatch({
          type: "ZOOM",
          factor: dk,
          cx: ctx.scales.x.invert(fx - ctx.geom.left),
          cy: ctx.scales.y.invert(fy - ctx.geom.top),
          axes: "xy",
        });
        return;
      }
      if (tx === 0 && ty === 0) return;
      const xSpan = ctx.view.xDomain[1] - ctx.view.xDomain[0];
      const ySpan = ctx.view.yDomain[1] - ctx.view.yDomain[0];
      dispatch({
        type: "PAN",
        dx: (-tx * xSpan) / ctx.geom.plotW,
        dy: (ty * ySpan) / ctx.geom.plotH,
      });
    })
    .on("end", () => {
      // Re-anchor so the reducer stays the single source of truth.
      // (`__zoom` is where d3-zoom keeps an element's current transform.)
      (svgEl as unknown as { __zoom: d3.ZoomTransform }).__zoom = d3.zoomIdentity;
      last = d3.zoomIdentity;
    });

  sel.call(zoom);
  // Wheel and double-click are ours (per-axis zoom / reset).
  sel.on("wheel.zoom", null).on("dblclick.zoom", null);

  /* ── Wheel ─────────────────────────────────────────────────────────── */

  const onWheel = (event: WheelEvent) => {
    const ctx = getContext();
    if (!ctx) return;
    const { px, py } = localPoint(svgEl, event);

    if (ctx.isPolar) {
      event.preventDefault();
      dispatch({ type: "ZOOM", factor: wheelFactor(event), cx: 0, cy: 0, axes: "r" });
      return;
    }
    if (!inPlot(ctx.geom, px, py)) return;
    event.preventDefault();

    const axes =
      ctx.data.type === "heatmap" ? "xy" : event.shiftKey ? "y" : "x";
    dispatch({
      type: "ZOOM",
      factor: wheelFactor(event),
      cx: ctx.scales.x.invert(px - ctx.geom.left),
      cy: ctx.scales.y.invert(py - ctx.geom.top),
      axes,
    });
  };
  svgEl.addEventListener("wheel", onWheel, { passive: false });

  /* ── Double-click = reset ──────────────────────────────────────────── */

  const onDblClick = (event: MouseEvent) => {
    event.preventDefault();
    dispatch({ type: "RESET" });
  };
  svgEl.addEventListener("dblclick", onDblClick);

  /* ── Click: probe pins, measurement ──────────────────────────────── */

  // A click is only a click if the pointer barely moved, otherwise it is the
  // tail of a pan drag and must not drop a pin.
  let downAt: { px: number; py: number } | null = null;
  const onClickDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    downAt = localPoint(svgEl, event);
  };

  const onClick = (event: MouseEvent) => {
    const ctx = getContext();
    if (!ctx) return;
    const { px, py } = localPoint(svgEl, event);
    const moved = downAt ? Math.hypot(px - downAt.px, py - downAt.py) : 0;
    downAt = null;
    if (moved > 4) return;

    if (ctx.view.mode === "measure") {
      const p = dataPointAt(ctx, px, py);
      if (p) {
        const s = snapPoint(ctx, p, px, py);
        dispatch({ type: "MEASURE_POINT", x: s.x, y: s.y });
      }
      return;
    }

    if (ctx.view.mode !== "probe") return;
    const p = dataPointAt(ctx, px, py);
    if (!p) return;
    const pick = getPick?.();
    if (pick) {
      pick(p.x, p.y);
      return;
    }
    const probe = probePoint(ctx.data, ctx.view, p.x, p.y);
    if (!probe) return;
    dispatch({ type: "ADD_PIN", x: probe.x, y: probe.y, label: probe.label });
    announce?.(`Pin ${Math.min(ctx.view.pins.length + 1, 12)}: ${probe.label}`);
  };
  svgEl.addEventListener("pointerdown", onClickDown);
  svgEl.addEventListener("click", onClick);

  /* ── Right-click a pin to remove it ────────────────────────────────── */

  const onContextMenu = (event: MouseEvent) => {
    const ctx = getContext();
    if (!ctx) return;
    const { px, py } = localPoint(svgEl, event);
    let best: { id: number; d: number } | null = null;
    for (const p of pinPixels(ctx.data, ctx.view, ctx.geom, ctx.scales, ctx.floors)) {
      const d = Math.hypot(px - p.px, py - p.py);
      if (d <= PIN_HIT_PX && (!best || d < best.d)) best = { id: p.pin.id, d };
    }
    if (!best) return;
    event.preventDefault();
    dispatch({ type: "REMOVE_PIN", id: best.id });
  };
  svgEl.addEventListener("contextmenu", onContextMenu);

  /* ── Hover ─────────────────────────────────────────────────────────── */

  const onPointerMove = (event: PointerEvent) => {
    const ctx = getContext();
    if (!ctx) return;
    const { px, py } = localPoint(svgEl, event);
    onHover(computeHover(ctx, px, py));
  };
  const onPointerLeave = () => onHover(null);
  svgEl.addEventListener("pointermove", onPointerMove);
  svgEl.addEventListener("pointerleave", onPointerLeave);

  /* ── Box zoom ──────────────────────────────────────────────────────── */

  let boxStart: { x: number; y: number } | null = null;

  const boxPoint = (ctx: InteractionContext, event: PointerEvent) => {
    const { px, py } = localPoint(svgEl, event);
    const cx = clamp(px, ctx.geom.left, ctx.geom.left + ctx.geom.plotW);
    const cy = clamp(py, ctx.geom.top, ctx.geom.top + ctx.geom.plotH);
    return {
      x: ctx.scales.x.invert(cx - ctx.geom.left),
      y: ctx.scales.y.invert(cy - ctx.geom.top),
    };
  };

  const onBoxMove = (event: PointerEvent) => {
    const ctx = getContext();
    if (!ctx || !boxStart) return;
    const p = boxPoint(ctx, event);
    dispatch({ type: "SET_BOX", box: { x0: boxStart.x, y0: boxStart.y, x1: p.x, y1: p.y } });
  };

  const onBoxUp = (event: PointerEvent) => {
    const ctx = getContext();
    const start = boxStart;
    boxStart = null;
    window.removeEventListener("pointermove", onBoxMove);
    window.removeEventListener("pointerup", onBoxUp);
    if (!ctx || !start) return;
    const p = boxPoint(ctx, event);
    const rect: BoxRect = { x0: start.x, y0: start.y, x1: p.x, y1: p.y };
    // A click rather than a drag just clears the rubber band.
    const tiny =
      Math.abs(ctx.scales.x(rect.x1) - ctx.scales.x(rect.x0)) < 4 ||
      Math.abs(ctx.scales.y(rect.y1) - ctx.scales.y(rect.y0)) < 4;
    if (tiny) {
      dispatch({ type: "SET_BOX", box: null });
      return;
    }
    dispatch({ type: "BOX_ZOOM", rect });
    if (ctx.aspectLocked) dispatch({ type: "LOCK_ASPECT" });
  };

  const onPointerDown = (event: PointerEvent) => {
    const ctx = getContext();
    if (!ctx || ctx.isPolar || ctx.view.mode !== "box" || event.button !== 0) return;
    const at = localPoint(svgEl, event);
    if (!inPlot(ctx.geom, at.px, at.py)) return;
    event.preventDefault();
    boxStart = boxPoint(ctx, event);
    dispatch({
      type: "SET_BOX",
      box: { x0: boxStart.x, y0: boxStart.y, x1: boxStart.x, y1: boxStart.y },
    });
    window.addEventListener("pointermove", onBoxMove);
    window.addEventListener("pointerup", onBoxUp);
  };
  svgEl.addEventListener("pointerdown", onPointerDown);

  /* ── Detach ────────────────────────────────────────────────────────── */

  return () => {
    sel.on(".zoom", null);
    svgEl.removeEventListener("wheel", onWheel);
    svgEl.removeEventListener("dblclick", onDblClick);
    svgEl.removeEventListener("pointermove", onPointerMove);
    svgEl.removeEventListener("pointerleave", onPointerLeave);
    svgEl.removeEventListener("pointerdown", onPointerDown);
    svgEl.removeEventListener("pointerdown", onClickDown);
    svgEl.removeEventListener("click", onClick);
    svgEl.removeEventListener("contextmenu", onContextMenu);
    window.removeEventListener("pointermove", onBoxMove);
    window.removeEventListener("pointerup", onBoxUp);
  };
}

/* ── Keyboard ───────────────────────────────────────────────────────────── */

/** The shortcut table, shared by the handler and the `?` help overlay. */
/** Each entry's keys are alternatives: any one of them does it. */
export const SHORTCUTS: { keys: string[]; what: string }[] = [
  { keys: ["+", "="], what: "Zoom in" },
  { keys: ["−"], what: "Zoom out" },
  { keys: ["0"], what: "Reset view" },
  { keys: ["←", "↑", "→", "↓"], what: "Pan by 10 %" },
  { keys: ["P"], what: "Probe mode" },
  { keys: ["H"], what: "Pan mode" },
  { keys: ["B"], what: "Box zoom" },
  { keys: ["M"], what: "Measure" },
  { keys: ["C"], what: "Contours" },
  { keys: ["L"], what: "Log scale (y on lines, colour on heatmaps)" },
  { keys: ["Esc"], what: "Clear pins and measurement" },
  { keys: ["?"], what: "This help" },
];

/**
 * Which tools the view bar offers. `basic` keeps reading and zooming (Probe,
 * zoom, reset, contours, log colour, log y) and drops Pan, Box zoom, Measure,
 * the colour panel, log x, log r and markers. Dragging and scrolling on the
 * plot still pan and zoom.
 */
export type PlotTools = "full" | "basic";

/** Keys of the tools the basic view bar leaves out (Pan, Box zoom, Measure). */
const BASIC_HIDDEN_KEYS = new Set(["H", "B", "M"]);

/** The shortcuts to list for a set of tools: none for a tool that is not shown. */
export function shortcutsFor(tools: PlotTools): { keys: string[]; what: string }[] {
  if (tools === "full") return SHORTCUTS;
  return SHORTCUTS.filter((s) => !s.keys.some((k) => BASIC_HIDDEN_KEYS.has(k)));
}

/**
 * False for a key whose tool the view bar does not show: Pan, Box zoom and
 * Measure in `basic`, and L on a polar plot there (log r is not offered).
 */
export function keyAllowed(key: string, tools: PlotTools, isPolar: boolean): boolean {
  if (tools === "full") return true;
  const upper = key.toUpperCase();
  if (BASIC_HIDDEN_KEYS.has(upper)) return false;
  return !(isPolar && upper === "L");
}

/**
 * Translate a key press on the focused container into reducer actions.
 *
 * Returns `true` when the key was handled, so the caller can call
 * `preventDefault` and stop the page from scrolling under an arrow key.
 */
export function handleKey(
  event: { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean },
  ctx: InteractionContext,
  dispatch: (action: PlotAction) => void,
  toggleHelp: () => void,
): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  const { view, data, isPolar } = ctx;
  const axes = isPolar ? ("r" as const) : ("xy" as const);
  const cx = (view.xDomain[0] + view.xDomain[1]) / 2;
  const cy = (view.yDomain[0] + view.yDomain[1]) / 2;
  const xStep = (view.xDomain[1] - view.xDomain[0]) * 0.1;
  const yStep = (view.yDomain[1] - view.yDomain[0]) * 0.1;

  switch (event.key) {
    case "+":
    case "=":
      dispatch({ type: "ZOOM", factor: 1.5, cx, cy, axes });
      return true;
    case "-":
    case "_":
    case "−":
      dispatch({ type: "ZOOM", factor: 1 / 1.5, cx, cy, axes });
      return true;
    case "0":
      dispatch({ type: "RESET" });
      return true;
    case "ArrowLeft":
      if (isPolar) return false;
      dispatch({ type: "PAN", dx: -xStep, dy: 0 });
      return true;
    case "ArrowRight":
      if (isPolar) return false;
      dispatch({ type: "PAN", dx: xStep, dy: 0 });
      return true;
    case "ArrowUp":
      if (isPolar) return false;
      dispatch({ type: "PAN", dx: 0, dy: yStep });
      return true;
    case "ArrowDown":
      if (isPolar) return false;
      dispatch({ type: "PAN", dx: 0, dy: -yStep });
      return true;
    case "p":
    case "P":
      dispatch({ type: "SET_MODE", mode: "probe" });
      return true;
    case "h":
    case "H":
      if (isPolar) return false;
      dispatch({ type: "SET_MODE", mode: "pan" });
      return true;
    case "b":
    case "B":
      if (isPolar) return false;
      dispatch({ type: "SET_MODE", mode: "box" });
      return true;
    case "m":
    case "M":
      dispatch({ type: "SET_MODE", mode: "measure" });
      return true;
    case "c":
    case "C":
      if (data.type !== "heatmap") return false;
      dispatch({ type: "TOGGLE_CONTOURS" });
      return true;
    case "l":
    case "L":
      dispatch({
        type: "TOGGLE_LOG",
        axis: data.type === "heatmap" ? "color" : isPolar ? "r" : "y",
      });
      return true;
    case "Escape":
      dispatch({ type: "CLEAR" });
      return true;
    case "?":
      toggleHelp();
      return true;
    default:
      return false;
  }
}

/* ── Helpers ────────────────────────────────────────────────────────────── */

function localPoint(svgEl: SVGSVGElement, event: MouseEvent): { px: number; py: number } {
  const rect = svgEl.getBoundingClientRect();
  return { px: event.clientX - rect.left, py: event.clientY - rect.top };
}

function inPlot(geom: PlotGeom, px: number, py: number): boolean {
  return (
    px >= geom.left &&
    px <= geom.left + geom.plotW &&
    py >= geom.top &&
    py <= geom.top + geom.plotH
  );
}

/** Same feel as `d3.zoom`'s wheel handling. */
function wheelFactor(event: WheelEvent): number {
  const unit = event.deltaMode === 1 ? 0.05 : event.deltaMode ? 1 : 0.002;
  return Math.pow(2, -event.deltaY * unit);
}
