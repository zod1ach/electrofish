/**
 * Colours of the 3D route view.
 *
 * WebGL materials cannot read Tailwind classes, so the tokens they use are
 * repeated here as numbers, next to the palette for the seabed and the land.
 * The token values mirror `tailwind.config.js` (as `components/plot/theme.ts`
 * does for the plots).
 */

import { TOKENS } from "@/components/plot/theme";
import { srgbToLinear } from "@/lib/route-3d-geometry";

const hex = (value: string): number => parseInt(value.replace("#", ""), 16);

export const SCENE = {
  background: hex(TOKENS.panel),
  cable: hex(TOKENS.ink),
  marker: hex(TOKENS.signal),
  sea: hex(TOKENS.ink2),
  /** Corridor samples with no value (over land at the sea surface). */
  noValue: [0.32, 0.38, 0.42] as [number, number, number],
} as const;

/**
 * Light intensities. three.js divides a lit surface's colour by π, so these are
 * multiples of π: together they show a level seabed in its palette colour.
 */
export const LIGHTS = { ambient: 0.7 * Math.PI, sun: 0.35 * Math.PI } as const;

/** An sRGB colour (0–1 channels) in linear light, for vertex colours. */
export function linearColor([r, g, b]: [number, number, number]): [number, number, number] {
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
}

/** The seabed from deep to shallow, and the land from low to high, as RGB 0–1. */
const DEEP: [number, number, number] = [0.05, 0.12, 0.2];
const SHALLOW: [number, number, number] = [0.2, 0.42, 0.5];
const LOW_LAND: [number, number, number] = [0.27, 0.32, 0.27];
const HIGH_LAND: [number, number, number] = [0.6, 0.62, 0.58];

function mix(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  const u = Math.max(0, Math.min(1, t));
  return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, a[2] + (b[2] - a[2]) * u];
}

/** Colour for an elevation (m), scaled by the deepest and highest values shown. */
export function reliefColor(elevationM: number, deepestM: number, highestM: number): [number, number, number] {
  if (elevationM < 0) {
    // Square root, so the shelf (where cables lie) gets most of the shades.
    return mix(SHALLOW, DEEP, Math.sqrt(elevationM / Math.min(deepestM, -1)));
  }
  return mix(LOW_LAND, HIGH_LAND, Math.sqrt(elevationM / Math.max(highestM, 1)));
}
