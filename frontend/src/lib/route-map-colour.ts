/**
 * The colour scale of the route map: its palette and its range.
 *
 * The palette is the viewer's choice and is remembered. The range belongs to
 * the value being shown, so it starts at that value's extent each time.
 */

import { TWO_SIDED, interpolatorFor } from "@/components/plot/theme";

export const DEFAULT_ROUTE_PALETTE = "viridis";
const STORAGE_KEY = "em_route_map_palette";

/**
 * The colour for a position `t` (0 to 1) on a palette. One-sided palettes lose
 * their darkest fifth, which would vanish into the dark basemap, so the lowest
 * values still read as dots on the route.
 */
export function routeRamp(palette: string, t: number): string {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(t) ? t : 0));
  const interpolate = interpolatorFor(palette);
  return TWO_SIDED.has(palette) ? interpolate(clamped) : interpolate(0.2 + 0.8 * clamped);
}

/** Where a value sits on the scale from `lo` to `hi`. Values beyond an end take that end. */
export function scalePosition(value: number, lo: number, hi: number): number {
  const span = hi - lo;
  if (!(span > 0)) return 0.5;
  return Math.max(0, Math.min(1, (value - lo) / span));
}

/**
 * A typed range end as a number, or null when it is blank or not a number
 * (the automatic end is used then).
 */
export function parseRangeEnd(text: string): number | null {
  const trimmed = text.trim().replace("−", "-");
  if (trimmed === "") return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/** The range in use: each typed end, else the data's. Null when max is not above min. */
export function chosenRange(
  extent: readonly [number, number],
  min: number | null,
  max: number | null,
): [number, number] | null {
  const lo = min ?? extent[0];
  const hi = max ?? extent[1];
  if (min === null && max === null) return [lo, hi];
  return hi > lo ? [lo, hi] : null;
}

export function loadRoutePalette(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) || DEFAULT_ROUTE_PALETTE;
  } catch {
    return DEFAULT_ROUTE_PALETTE;
  }
}

export function saveRoutePalette(palette: string): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, palette);
  } catch {
    /* The choice then lasts for this window only. */
  }
}
