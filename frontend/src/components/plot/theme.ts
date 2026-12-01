/**
 * Plot palette, fonts and colormap interpolators.
 *
 * The colours are the app's design tokens from `tailwind.config.js`, repeated
 * here as hex because the canvas and the SVG layers cannot read Tailwind
 * classes. Keep them in step with `tailwind.config.js`.
 *
 * Margins are not a constant: they depend on the plot type and on the
 * measured tick labels, and live in `layout.ts`.
 */

import * as d3 from "d3";

/* ── Tokens (mirror tailwind.config.js) ─────────────────────────────────── */

export const TOKENS = {
  abyss: "#0A0E10",
  panel: "#10161A",
  raised: "#172026",
  sunken: "#0C1114",
  rule: "#1F2A31",
  ruleStrong: "#2C3A43",
  ink: "#E6ECEF",
  ink2: "#A2B1BA",
  ink3: "#7A8B95",
  signal: "#CCFF00",
  alert: "#FF6B5E",
  caution: "#F2B23C",
  good: "#3DDC97",
  info: "#4FC3F7",
} as const;

/** Canvas background, margins included. */
export const BG = TOKENS.panel;
/** The plot area itself (shows through holes in a heatmap). */
export const PLOT_BG = TOKENS.panel;
export const GRID_COL = TOKENS.rule;
/** Faint grid drawn over a heatmap — the rule colour would read as dark bars. */
export const HEAT_GRID_COL = "rgba(230,236,239,0.07)";
export const AXIS_COL = TOKENS.ruleStrong;
export const TICK_COL = TOKENS.ink2;
export const LABEL_COL = TOKENS.ink2;
export const ACCENT = TOKENS.signal;

/** Overlay marks (crosshair, guides, pins, box zoom). */
export const HAIR_COL = "rgba(204,255,0,0.55)";
export const BADGE_BG = TOKENS.sunken;

/* ── Type ───────────────────────────────────────────────────────────────── */

export const FONT_MONO = '"IBM Plex Mono", ui-monospace, Consolas, monospace';
export const FONT_SANS = '"IBM Plex Sans", system-ui, "Segoe UI", sans-serif';

/** Tick labels: 11 px Plex Mono. */
export const TICK_FONT_PX = 11;
/** Axis titles: 12 px Plex Sans. */
export const LABEL_FONT_PX = 12;
/**
 * Advance of one Plex Mono glyph, in em. Every glyph in a monospace face has
 * the same advance, so tick-label widths are a character count — no DOM
 * measurement, and the layout stays a pure (testable) function.
 */
export const MONO_ADVANCE_EM = 0.6;

/** Rendered width of `text` in the tick font. */
export function monoWidth(text: string, px = TICK_FONT_PX): number {
  return Array.from(text).length * px * MONO_ADVANCE_EM;
}

/** A finite number that can be drawn. */
export const isNum = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

/* ── D3 colorscale interpolators ────────────────────────────────────────── */

/*
 * Relief: the seabed in blues from deep to shallow, then the land from low
 * greens through tan to pale stone, with a step at sea level (t = 0.5) so the
 * coastline reads at a glance. Each half runs from dark to light, so depth and
 * height read the same way, and the shallow blues change fastest, where
 * cables lie.
 */
const RELIEF_SEA = d3
  .scaleLinear<string>()
  .domain([0, 0.45, 0.75, 0.92, 1])
  .range(["#0B1630", "#15376A", "#1F5F98", "#3D90C4", "#9BD3E8"])
  .interpolate(d3.interpolateLab);
const RELIEF_LAND = d3
  .scaleLinear<string>()
  .domain([0, 0.25, 0.55, 0.8, 1])
  .range(["#2E5B37", "#5E8146", "#A59B5E", "#C4AE87", "#ECE8E1"])
  .interpolate(d3.interpolateLab);

/*
 * Plain sea and land: one flat colour each side of sea level, for a clean
 * location map where the depth itself does not matter.
 */
export const PLAIN_SEA = "#BCD7E8";
export const PLAIN_LAND = "#E4DDCB";
/** The palette name of the plain two-tone map. */
export const PLAIN_PALETTE = "seaLand";

export const INTERP: Record<string, (t: number) => string> = {
  viridis: d3.interpolateViridis,
  inferno: d3.interpolateInferno,
  magma: d3.interpolateMagma,
  plasma: d3.interpolatePlasma,
  cividis: d3.interpolateCividis,
  turbo: d3.interpolateTurbo,
  RdBu_r: (t) => d3.interpolateRdBu(1 - t),
  RdYlBu_r: (t) => d3.interpolateRdYlBu(1 - t),
  relief: (t) => (t < 0.5 ? RELIEF_SEA(t / 0.5) : RELIEF_LAND((t - 0.5) / 0.5)),
  [PLAIN_PALETTE]: (t) => (t < 0.5 ? PLAIN_SEA : PLAIN_LAND),
};

/**
 * Palettes with a meaningful middle: the two halves stand for the two sides of
 * a value (below and above sea level, a decrease and an increase), so a map
 * pins that value to the middle of the palette (see `colorSettings`).
 */
export const TWO_SIDED = new Set(["relief", "RdBu_r", "RdYlBu_r", PLAIN_PALETTE]);

/** Palettes that change colour abruptly at a point, as the colour bar must show: relief at sea level. */
export const PALETTE_STEP: Record<string, number> = { relief: 0.5, [PLAIN_PALETTE]: 0.5 };

export function interpolatorFor(name: string | undefined | null): (t: number) => string {
  return INTERP[name ?? "viridis"] ?? d3.interpolateViridis;
}

/* ── Map annotations: routes, areas and markers ─────────────────────────── */

/** The colours a route, an area outline and the markers on a map are drawn in. */
export interface MapOverlayLook {
  /** The route line. */
  route: string;
  /** Drawn wider under the route, so it reads on sea and land colours alike. */
  casing: string;
  /** A study area's dashed outline. */
  area: string;
  marker: string;
  /** The ring round a marker. */
  ring: string;
  label: string;
  /** Under label text, so it reads on any colour. */
  halo: string;
}

/** On screen, over the app's dark panels. */
export const MAP_OVERLAY: MapOverlayLook = {
  route: TOKENS.signal,
  casing: TOKENS.abyss,
  area: TOKENS.ink,
  marker: TOKENS.signal,
  ring: TOKENS.abyss,
  label: TOKENS.ink,
  halo: "rgba(10,14,16,0.85)",
};

/** On a white printed page (and on an online basemap): vermilion over a dark casing. */
export const MAP_OVERLAY_PRINT: MapOverlayLook = {
  route: "#E0531A",
  casing: "#1A1A1A",
  area: "#111111",
  marker: "#E0531A",
  ring: "#1A1A1A",
  label: "#111111",
  halo: "rgba(255,255,255,0.9)",
};

/** Map annotation sizes on screen, in px. */
export const MAP_MARK = {
  routeWidth: 2.5,
  casingWidth: 5,
  areaWidth: 1.5,
  dotRadius: 4,
  cableRadius: 5.5,
  ringWidth: 1.5,
  headingHalf: 14,
  labelPx: 11,
} as const;
