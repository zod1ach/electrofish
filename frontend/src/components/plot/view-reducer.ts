/**
 * The pure view reducer — the single source of truth for what a plot shows.
 *
 * No DOM, no d3, no data: every action is expressed in **data units**, so the
 * `d3.zoom` transforms produced by wheel/drag/pinch are translated into
 * `ZOOM` / `PAN` before they get here (see `interaction.ts`), and the toolbar
 * buttons dispatch the very same actions. That keeps one code path for the
 * zoom limits and makes the whole thing unit-checkable.
 *
 * Limits:
 *  - zoom between 1x and 200x of the data extent, per axis;
 *  - the view may never sit more than one full data width outside the extent.
 */

import { cleanContourLevels } from "./contour-levels";
import type { BoxRect, DataExtents, PlotAction, ViewState } from "./types";

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 200;
/** Programmatic zoom step for the toolbar +/- buttons. */
export const ZOOM_STEP = 1.5;
/** Most probe pins a plot holds at once. */
export const MAX_PINS = 12;

type Domain = [number, number];

const finite = (v: number) => Number.isFinite(v);

/**
 * Keep a domain inside the pan bound: no more than one full base width outside
 * the data extent at either end.
 */
function clampPan(d: Domain, base: Domain): Domain {
  const span = d[1] - d[0];
  const baseSpan = base[1] - base[0];
  if (!finite(span) || !finite(baseSpan) || baseSpan <= 0 || span <= 0) return d;

  const loLimit = base[0] - baseSpan;
  const hiLimit = base[1] + baseSpan;
  if (span >= hiLimit - loLimit) {
    const c = (loLimit + hiLimit) / 2;
    return [c - span / 2, c + span / 2];
  }
  let [lo, hi] = d;
  if (lo < loLimit) {
    hi += loLimit - lo;
    lo = loLimit;
  }
  if (hi > hiLimit) {
    lo -= hi - hiLimit;
    hi = hiLimit;
  }
  return [lo, hi];
}

/** Scale one domain about a data-unit centre, honouring the zoom limits. */
function zoomAxis(d: Domain, base: Domain, factor: number, centre: number): Domain {
  const span = d[1] - d[0];
  const baseSpan = base[1] - base[0];
  if (!finite(span) || span <= 0 || !finite(factor) || factor <= 0) return d;
  if (!finite(baseSpan) || baseSpan <= 0) return d;

  const minSpan = baseSpan / MAX_ZOOM;
  const maxSpan = baseSpan / MIN_ZOOM;
  let newSpan = span / factor;
  if (newSpan < minSpan) newSpan = minSpan;
  if (newSpan > maxSpan) newSpan = maxSpan;
  if (newSpan === span) return d;

  const c = finite(centre) ? centre : (d[0] + d[1]) / 2;
  const t = (c - d[0]) / span; // where the anchor sits in the old domain
  const lo = c - t * newSpan;
  return clampPan([lo, lo + newSpan], base);
}

function panAxis(d: Domain, base: Domain, delta: number): Domain {
  if (!finite(delta) || delta === 0) return d;
  return clampPan([d[0] + delta, d[1] + delta], base);
}

/** Order a dragged rectangle and reject degenerate drags. */
function normaliseBox(rect: BoxRect): { x: Domain; y: Domain } | null {
  const x: Domain = [Math.min(rect.x0, rect.x1), Math.max(rect.x0, rect.x1)];
  const y: Domain = [Math.min(rect.y0, rect.y1), Math.max(rect.y0, rect.y1)];
  if (!x.every(finite) || !y.every(finite)) return null;
  if (x[1] - x[0] <= 0 || y[1] - y[0] <= 0) return null;
  return { x, y };
}

/** Widen a domain about its centre so it never goes past the 200x limit. */
function enforceMinSpan(d: Domain, base: Domain): Domain {
  const baseSpan = base[1] - base[0];
  if (!finite(baseSpan) || baseSpan <= 0) return d;
  const minSpan = baseSpan / MAX_ZOOM;
  const span = d[1] - d[0];
  if (span >= minSpan) return clampPan(d, base);
  const c = (d[0] + d[1]) / 2;
  return clampPan([c - minSpan / 2, c + minSpan / 2], base);
}

/* ── Initial state ──────────────────────────────────────────────────────── */

/** A fresh view over `extents`, optionally seeded by the `initialView` prop. */
export function makeInitialView(
  extents: DataExtents,
  seed?: Partial<ViewState>,
): ViewState {
  const base: ViewState = {
    xDomain: [...extents.x] as Domain,
    yDomain: [...extents.y] as Domain,
    rDomain: [...extents.r] as Domain,
    baseX: [...extents.x] as Domain,
    baseY: [...extents.y] as Domain,
    baseR: [...extents.r] as Domain,
    mode: "probe",
    logX: false,
    logY: false,
    logR: false,
    logColor: false,
    contours: true,
    markers: false,
    colorscale: null,
    colorRange: null,
    contourLevels: null,
    contourLabels: false,
    hiddenSeries: [],
    pins: [],
    measure: null,
    box: null,
  };
  if (!seed) return base;
  // The base domains always come from the data, never from the caller.
  const { baseX: _bx, baseY: _by, baseR: _br, ...rest } = seed;
  return { ...base, ...rest };
}

/* ── Reducer ────────────────────────────────────────────────────────────── */

export function viewReducer(state: ViewState, action: PlotAction): ViewState {
  switch (action.type) {
    /* ── Navigation ── */

    case "INIT": {
      // New data: a new extent and a clean view, but the user's mode and the
      // scale/colour settings survive (reset only restores domains).
      return makeInitialView(action.extents, {
        mode: state.mode,
        logX: state.logX,
        logY: action.logY ?? state.logY,
        logR: state.logR,
        logColor: action.logColor ?? state.logColor,
        contours: state.contours,
        markers: state.markers,
        colorscale: state.colorscale,
        colorRange: state.colorRange,
        contourLevels: state.contourLevels,
        contourLabels: state.contourLabels,
      });
    }

    case "SET_EXTENTS": {
      // Hiding a series changes the auto domain. An axis the user
      // has not zoomed follows the new extent; a zoomed one keeps its window
      // and is only re-clamped against the new pan bound.
      const { x, y, r } = action.extents;
      const at = (d: Domain, base: Domain) =>
        Math.abs(d[0] - base[0]) < 1e-12 && Math.abs(d[1] - base[1]) < 1e-12;
      const nx: Domain = [x[0], x[1]];
      const ny: Domain = [y[0], y[1]];
      const nr: Domain = [r[0], r[1]];
      if (at(state.xDomain, state.baseX) && at(state.yDomain, state.baseY) && at(state.rDomain, state.baseR)) {
        if (at(nx, state.baseX) && at(ny, state.baseY) && at(nr, state.baseR)) return state;
      }
      return {
        ...state,
        baseX: nx,
        baseY: ny,
        baseR: nr,
        xDomain: at(state.xDomain, state.baseX) ? ([...nx] as Domain) : clampPan(state.xDomain, nx),
        yDomain: at(state.yDomain, state.baseY) ? ([...ny] as Domain) : clampPan(state.yDomain, ny),
        rDomain: at(state.rDomain, state.baseR) ? ([...nr] as Domain) : clampPan(state.rDomain, nr),
      };
    }

    case "ZOOM": {
      const { factor, cx, cy, axes } = action;
      if (!finite(factor) || factor <= 0 || factor === 1) return state;
      if (axes === "r") {
        const rDomain = zoomAxis(state.rDomain, state.baseR, factor, state.rDomain[0]);
        return rDomain === state.rDomain ? state : { ...state, rDomain };
      }
      const xDomain =
        axes === "y" ? state.xDomain : zoomAxis(state.xDomain, state.baseX, factor, cx);
      const yDomain =
        axes === "x" ? state.yDomain : zoomAxis(state.yDomain, state.baseY, factor, cy);
      if (xDomain === state.xDomain && yDomain === state.yDomain) return state;
      return { ...state, xDomain, yDomain };
    }

    case "PAN": {
      const xDomain = panAxis(state.xDomain, state.baseX, action.dx);
      const yDomain = panAxis(state.yDomain, state.baseY, action.dy);
      if (xDomain === state.xDomain && yDomain === state.yDomain) return state;
      return { ...state, xDomain, yDomain };
    }

    case "BOX_ZOOM": {
      const box = normaliseBox(action.rect);
      if (!box) return { ...state, box: null };
      return {
        ...state,
        xDomain: enforceMinSpan(box.x, state.baseX),
        yDomain: enforceMinSpan(box.y, state.baseY),
        box: null,
      };
    }

    case "RESET":
      return {
        ...state,
        xDomain: [...state.baseX] as Domain,
        yDomain: [...state.baseY] as Domain,
        rDomain: [...state.baseR] as Domain,
        box: null,
      };

    case "SET_MODE":
      return state.mode === action.mode ? state : { ...state, mode: action.mode, box: null };

    case "SET_BOX":
      return { ...state, box: action.box };

    case "LOCK_ASPECT": {
      // Equal-aspect plots: the frame has the base
      // extent's aspect, so the view keeps it exactly when both axes share one
      // zoom factor. A free box drag is widened on its short side ("contain").
      const bx = state.baseX[1] - state.baseX[0];
      const by = state.baseY[1] - state.baseY[0];
      const sx = state.xDomain[1] - state.xDomain[0];
      const sy = state.yDomain[1] - state.yDomain[0];
      if (!(bx > 0 && by > 0 && sx > 0 && sy > 0)) return state;
      const kx = bx / sx;
      const ky = by / sy;
      const k = Math.min(kx, ky);
      if (Math.abs(kx - ky) <= k * 1e-9) return state;
      const cx = (state.xDomain[0] + state.xDomain[1]) / 2;
      const cy = (state.yDomain[0] + state.yDomain[1]) / 2;
      const hx = bx / k / 2;
      const hy = by / k / 2;
      return {
        ...state,
        xDomain: clampPan([cx - hx, cx + hx], state.baseX),
        yDomain: clampPan([cy - hy, cy + hy], state.baseY),
      };
    }

    /* ── Pins, measurement, layers, scales, colour and legend ── */

    case "ADD_PIN": {
      if (state.pins.length >= MAX_PINS) return state;
      const id = state.pins.reduce((max, p) => Math.max(max, p.id), 0) + 1;
      return { ...state, pins: [...state.pins, { id, x: action.x, y: action.y, label: action.label }] };
    }

    case "REMOVE_PIN":
      return { ...state, pins: state.pins.filter((p) => p.id !== action.id) };

    case "MEASURE_POINT": {
      const point = { x: action.x, y: action.y };
      if (!state.measure || state.measure.b) return { ...state, measure: { a: point, b: null } };
      return { ...state, measure: { a: state.measure.a, b: point } };
    }

    case "CLEAR":
      return { ...state, pins: [], measure: null, box: null };

    case "TOGGLE_CONTOURS":
      return { ...state, contours: !state.contours };

    case "SET_CONTOUR_LEVELS": {
      if (action.levels === null) {
        return state.contourLevels === null ? state : { ...state, contourLevels: null };
      }
      return { ...state, contourLevels: cleanContourLevels(action.levels), contours: true };
    }

    case "SET_CONTOUR_LABELS":
      return action.on
        ? { ...state, contourLabels: true, contours: true }
        : state.contourLabels
          ? { ...state, contourLabels: false }
          : state;

    case "TOGGLE_MARKERS":
      return { ...state, markers: !state.markers };

    case "TOGGLE_LOG":
      switch (action.axis) {
        case "x":
          return { ...state, logX: !state.logX };
        case "y":
          return { ...state, logY: !state.logY };
        case "r":
          return { ...state, logR: !state.logR };
        case "color":
          return { ...state, logColor: !state.logColor };
      }
      return state;

    case "SET_COLOR":
      return {
        ...state,
        colorscale: action.colorscale ?? state.colorscale,
        colorRange: action.colorRange === undefined ? state.colorRange : action.colorRange,
      };

    case "TOGGLE_SERIES": {
      const hidden = state.hiddenSeries.includes(action.index)
        ? state.hiddenSeries.filter((i) => i !== action.index)
        : [...state.hiddenSeries, action.index];
      return { ...state, hiddenSeries: hidden };
    }

    case "ISOLATE_SERIES": {
      // Shift+click shows *only* this series; clicking the isolated
      // one again is the natural way back, so that case restores everything.
      const others = Array.from({ length: Math.max(0, action.count) }, (_, i) => i).filter(
        (i) => i !== action.index,
      );
      const already =
        others.length === state.hiddenSeries.length &&
        others.every((i) => state.hiddenSeries.includes(i));
      return { ...state, hiddenSeries: already ? [] : others };
    }

    case "SHOW_ALL_SERIES":
      return { ...state, hiddenSeries: [] };
  }
  return state;
}

/** Current zoom level (1 = full extent) — used by the toolbar's Reset state. */
export function zoomLevel(state: ViewState, axis: "x" | "y" | "r" = "x"): number {
  const [d, base] =
    axis === "y"
      ? [state.yDomain, state.baseY]
      : axis === "r"
        ? [state.rDomain, state.baseR]
        : [state.xDomain, state.baseX];
  const span = d[1] - d[0];
  const baseSpan = base[1] - base[0];
  if (!finite(span) || span <= 0 || !finite(baseSpan) || baseSpan <= 0) return 1;
  return baseSpan / span;
}

/** True when the view is at the data extent (Reset is a no-op). */
export function isDefaultView(state: ViewState): boolean {
  const same = (a: Domain, b: Domain) =>
    Math.abs(a[0] - b[0]) < 1e-12 && Math.abs(a[1] - b[1]) < 1e-12;
  return (
    same(state.xDomain, state.baseX) &&
    same(state.yDomain, state.baseY) &&
    same(state.rDomain, state.baseR)
  );
}
