/**
 * Unit tests for `components/plot/view-reducer.ts`.
 *
 * The reducer is the only thing standing between a wheel gesture and a plot
 * that has wandered off into empty space, so its invariants are
 * checked here directly rather than through a rendered chart:
 *
 *   - ZOOM keeps the anchor point pinned under the cursor;
 *   - PAN translates without changing the span;
 *   - the zoom level is clamped to [1x, 200x];
 *   - the view may never sit more than one full data width outside the extent.
 *
 * The base extent is x,y ∈ [-1, 1] (span 2) throughout, so a 200x zoom is a
 * span of 0.01 and the pan bound runs from -3 to 3.
 */

import { describe, expect, it } from "vitest";

import {
  MAX_ZOOM,
  MIN_ZOOM,
  isDefaultView,
  makeInitialView,
  viewReducer,
  zoomLevel,
} from "@/components/plot/view-reducer";
import type { DataExtents, ViewState } from "@/components/plot/types";

const EXTENTS: DataExtents = { x: [-1, 1], y: [-1, 1], r: [0, 10] };

const base = (): ViewState => makeInitialView(EXTENTS);

const span = (d: [number, number]) => d[1] - d[0];

/** Where `value` sits inside `domain`, as a fraction. Zoom must preserve it. */
const fractionOf = (domain: [number, number], value: number) =>
  (value - domain[0]) / span(domain);

/* ── Initial state ────────────────────────────────────────────────────── */

describe("makeInitialView", () => {
  it("starts at the full data extent", () => {
    const state = base();
    expect(state.xDomain).toEqual([-1, 1]);
    expect(state.yDomain).toEqual([-1, 1]);
    expect(state.rDomain).toEqual([0, 10]);
    expect(state.baseX).toEqual([-1, 1]);
    expect(isDefaultView(state)).toBe(true);
    expect(zoomLevel(state)).toBe(1);
  });

  it("copies the extent arrays rather than aliasing them", () => {
    const state = base();
    expect(state.xDomain).not.toBe(state.baseX);
    state.xDomain[0] = 99;
    expect(state.baseX[0]).toBe(-1);
  });

  it("lets a seed override the view but never the base domains", () => {
    const seeded = makeInitialView(EXTENTS, {
      mode: "pan",
      logY: true,
      baseX: [-99, 99],
    });
    expect(seeded.mode).toBe("pan");
    expect(seeded.logY).toBe(true);
    // The base always comes from the data.
    expect(seeded.baseX).toEqual([-1, 1]);
  });
});

/* ── ZOOM ─────────────────────────────────────────────────────────────── */

describe("ZOOM", () => {
  it("keeps the anchor point fixed under the cursor", () => {
    const state = base();
    const anchor = 0.5;
    const before = fractionOf(state.xDomain, anchor);

    const zoomed = viewReducer(state, { type: "ZOOM", factor: 4, cx: anchor, cy: anchor, axes: "xy" });

    expect(span(zoomed.xDomain)).toBeCloseTo(0.5, 12);
    expect(fractionOf(zoomed.xDomain, anchor)).toBeCloseTo(before, 12);
    expect(fractionOf(zoomed.yDomain, anchor)).toBeCloseTo(before, 12);
    // Anchored at x = 0.5 in a domain of width 0.5, three quarters of the way
    // along: the window runs from 0.125 to 0.625.
    expect(zoomed.xDomain[0]).toBeCloseTo(0.125, 12);
    expect(zoomed.xDomain[1]).toBeCloseTo(0.625, 12);
  });

  it("keeps the anchor fixed when zooming back out too", () => {
    const anchor = -0.25;
    let state = viewReducer(base(), { type: "ZOOM", factor: 8, cx: anchor, cy: 0, axes: "xy" });
    const fraction = fractionOf(state.xDomain, anchor);
    state = viewReducer(state, { type: "ZOOM", factor: 0.5, cx: anchor, cy: 0, axes: "xy" });
    expect(fractionOf(state.xDomain, anchor)).toBeCloseTo(fraction, 12);
    expect(span(state.xDomain)).toBeCloseTo(0.5, 12);
  });

  it("zooms only the named axis", () => {
    const state = base();
    const xOnly = viewReducer(state, { type: "ZOOM", factor: 2, cx: 0, cy: 0, axes: "x" });
    expect(span(xOnly.xDomain)).toBeCloseTo(1, 12);
    expect(xOnly.yDomain).toEqual(state.yDomain);

    const yOnly = viewReducer(state, { type: "ZOOM", factor: 2, cx: 0, cy: 0, axes: "y" });
    expect(yOnly.xDomain).toEqual(state.xDomain);
    expect(span(yOnly.yDomain)).toBeCloseTo(1, 12);
  });

  it("zooms the radial domain about its origin", () => {
    const zoomed = viewReducer(base(), { type: "ZOOM", factor: 2, cx: 0, cy: 0, axes: "r" });
    // r zooms about r = 0, so the inner edge stays put.
    expect(zoomed.rDomain[0]).toBeCloseTo(0, 12);
    expect(span(zoomed.rDomain)).toBeCloseTo(5, 12);
    expect(zoomed.xDomain).toEqual([-1, 1]);
  });

  it("clamps at 1x — zooming out past the data extent does nothing", () => {
    const state = base();
    const out = viewReducer(state, { type: "ZOOM", factor: 0.25, cx: 0, cy: 0, axes: "xy" });
    // Already at 1x, so the span cannot grow: the reducer returns the state.
    expect(out).toBe(state);
    expect(zoomLevel(out)).toBe(MIN_ZOOM);
  });

  it("clamps at 200x — zooming in further does nothing", () => {
    let state = base();
    for (let i = 0; i < 40; i++) {
      state = viewReducer(state, { type: "ZOOM", factor: 2, cx: 0, cy: 0, axes: "xy" });
    }
    expect(zoomLevel(state)).toBeCloseTo(MAX_ZOOM, 9);
    expect(span(state.xDomain)).toBeCloseTo(2 / MAX_ZOOM, 12);

    const further = viewReducer(state, { type: "ZOOM", factor: 2, cx: 0, cy: 0, axes: "xy" });
    expect(further).toBe(state);
  });

  it("ignores a degenerate factor", () => {
    const state = base();
    expect(viewReducer(state, { type: "ZOOM", factor: 1, cx: 0, cy: 0, axes: "xy" })).toBe(state);
    expect(viewReducer(state, { type: "ZOOM", factor: 0, cx: 0, cy: 0, axes: "xy" })).toBe(state);
    expect(viewReducer(state, { type: "ZOOM", factor: Number.NaN, cx: 0, cy: 0, axes: "xy" })).toBe(state);
  });

  it("falls back to the domain centre when the anchor is not finite", () => {
    const zoomed = viewReducer(base(), {
      type: "ZOOM",
      factor: 2,
      cx: Number.NaN,
      cy: Number.NaN,
      axes: "xy",
    });
    expect(zoomed.xDomain[0]).toBeCloseTo(-0.5, 12);
    expect(zoomed.xDomain[1]).toBeCloseTo(0.5, 12);
  });
});

/* ── PAN ──────────────────────────────────────────────────────────────── */

describe("PAN", () => {
  it("shifts both domains without changing their span", () => {
    const state = viewReducer(base(), { type: "ZOOM", factor: 4, cx: 0, cy: 0, axes: "xy" });
    const before = { x: span(state.xDomain), y: span(state.yDomain) };

    const panned = viewReducer(state, { type: "PAN", dx: 0.1, dy: -0.2 });
    expect(span(panned.xDomain)).toBeCloseTo(before.x, 12);
    expect(span(panned.yDomain)).toBeCloseTo(before.y, 12);
    expect(panned.xDomain[0]).toBeCloseTo(state.xDomain[0] + 0.1, 12);
    expect(panned.yDomain[0]).toBeCloseTo(state.yDomain[0] - 0.2, 12);
  });

  it("saturates at the pan bound of one full data width", () => {
    // Zoomed 4x, span 0.5. The bound is base ± one base span: [-3, 3].
    let state = viewReducer(base(), { type: "ZOOM", factor: 4, cx: 0, cy: 0, axes: "xy" });
    state = viewReducer(state, { type: "PAN", dx: 1000, dy: 0 });
    expect(state.xDomain[1]).toBeCloseTo(3, 12);
    expect(span(state.xDomain)).toBeCloseTo(0.5, 12);

    state = viewReducer(state, { type: "PAN", dx: -1000, dy: 0 });
    expect(state.xDomain[0]).toBeCloseTo(-3, 12);
    expect(span(state.xDomain)).toBeCloseTo(0.5, 12);

    // Panning further in the same direction is now a no-op.
    const stuck = viewReducer(state, { type: "PAN", dx: -1000, dy: 0 });
    expect(stuck.xDomain).toEqual(state.xDomain);
  });

  it("ignores a zero or non-finite delta", () => {
    const state = base();
    expect(viewReducer(state, { type: "PAN", dx: 0, dy: 0 })).toBe(state);
    expect(viewReducer(state, { type: "PAN", dx: Number.NaN, dy: Number.NaN })).toBe(state);
  });
});

/* ── BOX_ZOOM ─────────────────────────────────────────────────────────── */

describe("BOX_ZOOM", () => {
  it("sets the domains to exactly the dragged rectangle", () => {
    const zoomed = viewReducer(base(), {
      type: "BOX_ZOOM",
      rect: { x0: -0.4, y0: 0.1, x1: 0.2, y1: 0.7 },
    });
    expect(zoomed.xDomain[0]).toBeCloseTo(-0.4, 12);
    expect(zoomed.xDomain[1]).toBeCloseTo(0.2, 12);
    expect(zoomed.yDomain[0]).toBeCloseTo(0.1, 12);
    expect(zoomed.yDomain[1]).toBeCloseTo(0.7, 12);
    expect(zoomed.box).toBeNull();
  });

  it("orders the corners, so dragging up-left works the same", () => {
    const forward = viewReducer(base(), {
      type: "BOX_ZOOM",
      rect: { x0: -0.4, y0: 0.1, x1: 0.2, y1: 0.7 },
    });
    const backward = viewReducer(base(), {
      type: "BOX_ZOOM",
      rect: { x0: 0.2, y0: 0.7, x1: -0.4, y1: 0.1 },
    });
    expect(backward.xDomain).toEqual(forward.xDomain);
    expect(backward.yDomain).toEqual(forward.yDomain);
  });

  it("widens a box that would exceed the 200x limit", () => {
    const tiny = viewReducer(base(), {
      type: "BOX_ZOOM",
      rect: { x0: 0, y0: 0, x1: 1e-6, y1: 1e-6 },
    });
    expect(span(tiny.xDomain)).toBeCloseTo(2 / MAX_ZOOM, 12);
    expect(zoomLevel(tiny)).toBeCloseTo(MAX_ZOOM, 9);
    // Widened about the box's own centre.
    expect((tiny.xDomain[0] + tiny.xDomain[1]) / 2).toBeCloseTo(5e-7, 12);
  });

  it("rejects a degenerate drag and just clears the box", () => {
    const state = { ...base(), box: { x0: 0, y0: 0, x1: 0, y1: 0 } };
    const out = viewReducer(state, { type: "BOX_ZOOM", rect: { x0: 0.5, y0: 0.5, x1: 0.5, y1: 0.9 } });
    expect(out.box).toBeNull();
    expect(out.xDomain).toEqual([-1, 1]);
  });
});

/* ── RESET ────────────────────────────────────────────────────────────── */

describe("RESET", () => {
  it("restores every domain to the base extent", () => {
    let state = viewReducer(base(), { type: "ZOOM", factor: 10, cx: 0.5, cy: 0.5, axes: "xy" });
    state = viewReducer(state, { type: "PAN", dx: 0.3, dy: 0.3 });
    state = viewReducer(state, { type: "ZOOM", factor: 3, cx: 0, cy: 0, axes: "r" });
    expect(isDefaultView(state)).toBe(false);

    const reset = viewReducer(state, { type: "RESET" });
    expect(reset.xDomain).toEqual([-1, 1]);
    expect(reset.yDomain).toEqual([-1, 1]);
    expect(reset.rDomain).toEqual([0, 10]);
    expect(isDefaultView(reset)).toBe(true);
    expect(zoomLevel(reset)).toBe(1);
  });

  it("leaves the user's mode and scale settings alone", () => {
    let state = viewReducer(base(), { type: "SET_MODE", mode: "box" });
    state = viewReducer(state, { type: "TOGGLE_LOG", axis: "y" });
    state = viewReducer(state, { type: "ZOOM", factor: 4, cx: 0, cy: 0, axes: "xy" });

    const reset = viewReducer(state, { type: "RESET" });
    expect(reset.mode).toBe("box");
    expect(reset.logY).toBe(true);
  });
});

/* ── INIT / SET_EXTENTS ───────────────────────────────────────────────── */

describe("INIT and SET_EXTENTS", () => {
  it("INIT takes the new extent but keeps mode and scale flags", () => {
    let state = viewReducer(base(), { type: "SET_MODE", mode: "pan" });
    state = viewReducer(state, { type: "TOGGLE_CONTOURS" });
    state = viewReducer(state, { type: "ZOOM", factor: 4, cx: 0, cy: 0, axes: "xy" });

    const next = viewReducer(state, {
      type: "INIT",
      extents: { x: [0, 100], y: [0, 50], r: [0, 1] },
    });
    expect(next.xDomain).toEqual([0, 100]);
    expect(next.baseX).toEqual([0, 100]);
    expect(next.mode).toBe("pan");
    expect(next.contours).toBe(false);
    expect(isDefaultView(next)).toBe(true);
  });

  it("SET_EXTENTS follows the new extent on an axis the user has not zoomed", () => {
    const next = viewReducer(base(), {
      type: "SET_EXTENTS",
      extents: { x: [-1, 1], y: [0, 4], r: [0, 10] },
    });
    expect(next.yDomain).toEqual([0, 4]);
    expect(next.baseY).toEqual([0, 4]);
  });

  it("SET_EXTENTS keeps a zoomed window and only re-clamps it", () => {
    const zoomed = viewReducer(base(), { type: "ZOOM", factor: 4, cx: 0, cy: 0, axes: "xy" });
    const next = viewReducer(zoomed, {
      type: "SET_EXTENTS",
      extents: { x: [-1, 1], y: [0, 4], r: [0, 10] },
    });
    expect(span(next.yDomain)).toBeCloseTo(span(zoomed.yDomain), 12);
    expect(next.baseY).toEqual([0, 4]);
  });
});

/* ── Mode, series and pins ────────────────────────────────────────────── */

describe("mode and series actions", () => {
  it("SET_MODE clears any in-flight box and is a no-op for the same mode", () => {
    const state = { ...base(), box: { x0: 0, y0: 0, x1: 1, y1: 1 } };
    const changed = viewReducer(state, { type: "SET_MODE", mode: "box" });
    expect(changed.mode).toBe("box");
    expect(changed.box).toBeNull();
    expect(viewReducer(changed, { type: "SET_MODE", mode: "box" })).toBe(changed);
  });

  it("TOGGLE_SERIES adds and removes one index", () => {
    let state = viewReducer(base(), { type: "TOGGLE_SERIES", index: 2 });
    expect(state.hiddenSeries).toEqual([2]);
    state = viewReducer(state, { type: "TOGGLE_SERIES", index: 0 });
    expect(state.hiddenSeries).toEqual([2, 0]);
    state = viewReducer(state, { type: "TOGGLE_SERIES", index: 2 });
    expect(state.hiddenSeries).toEqual([0]);
  });

  it("ISOLATE_SERIES hides the others, then restores on a second isolate", () => {
    const isolated = viewReducer(base(), { type: "ISOLATE_SERIES", index: 1, count: 4 });
    expect(isolated.hiddenSeries.sort()).toEqual([0, 2, 3]);
    const restored = viewReducer(isolated, { type: "ISOLATE_SERIES", index: 1, count: 4 });
    expect(restored.hiddenSeries).toEqual([]);
  });

  it("SHOW_ALL_SERIES clears the hidden set", () => {
    const hidden = viewReducer(base(), { type: "TOGGLE_SERIES", index: 1 });
    expect(viewReducer(hidden, { type: "SHOW_ALL_SERIES" }).hiddenSeries).toEqual([]);
  });
});
