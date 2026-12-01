/**
 * What the pointer and the keyboard do, written the way the app shows it: a
 * key cap for the gesture and a short action beside it.
 *
 *   [Scroll] Zoom    [Drag] Pan    [Click] Pin a value    [Double-click] Reset view
 *
 * Hints are listed in reading order and carry a priority: when a strip is too
 * narrow for all of them, the least important go first, never half of one.
 */

export interface GestureHint {
  /** The key or mouse gesture, as on its key cap: "Scroll", "Right-drag", "Esc". */
  gesture: string;
  /** What it does, in sentence case: "Zoom", "Pin a value". */
  action: string;
  /** Lower stays longer when space runs out. */
  priority: number;
}

/** A line of hints, optionally led by a sentence (a tool waiting for a click, say). */
export interface HintLine {
  note?: string;
  hints: GestureHint[];
}

const hint = (gesture: string, action: string, priority: number): GestureHint => ({ gesture, action, priority });

/* Widths at the strip's 12 px sans: about 6.6 px a character, a key cap's padding and border. */
const CHAR_PX = 6.6;
const KEY_PAD_PX = 14;
const KEY_GAP_PX = 6;
const HINT_GAP_PX = 16;

/** Width in px a hint takes on screen. */
export function hintWidth(h: GestureHint): number {
  return h.gesture.length * CHAR_PX + KEY_PAD_PX + KEY_GAP_PX + h.action.length * CHAR_PX;
}

/** Width in px of a line of hints and its note. */
export function lineWidth(line: HintLine): number {
  const note = line.note ? line.note.length * CHAR_PX + (line.hints.length ? HINT_GAP_PX : 0) : 0;
  return note + line.hints.reduce((w, h, i) => w + hintWidth(h) + (i > 0 ? HINT_GAP_PX : 0), 0);
}

/**
 * The hints that fit `width` px, in their reading order: the least important
 * are dropped first. A width of 0 (not measured yet) keeps them all.
 */
export function fitHints(line: HintLine, width: number): HintLine {
  if (!(width > 0)) return line;
  let hints = line.hints;
  while (hints.length > 0 && lineWidth({ note: line.note, hints }) > width) {
    const drop = hints.reduce((worst, h) => (h.priority > worst.priority ? h : worst), hints[0]);
    hints = hints.filter((h) => h !== drop);
  }
  return { note: line.note, hints };
}

/* ── The plots ── */

export interface PlotHintContext {
  mode: "probe" | "pan" | "box" | "measure";
  isPolar: boolean;
  isHeatmap: boolean;
  /** A click chooses a position (the route explorer) instead of pinning a value. */
  picks: boolean;
  /** Measure mode with the first point placed. */
  measuring: boolean;
}

/** What to show in a plot's readout strip while the pointer is off the plot. */
export function plotHints(c: PlotHintContext): HintLine {
  const reset = hint("Double-click", "Reset view", 4);
  if (c.mode === "measure") {
    if (c.measuring) return { note: "Click the end of the line", hints: [hint("Esc", "Cancel", 2)] };
    return {
      note: c.isHeatmap ? "Click two points to draw a line across the map" : "Click two points to measure between them",
      hints: [hint("Esc", "Clear", 2)],
    };
  }
  if (c.mode === "box") return { hints: [hint("Drag", "Zoom into a box", 1), reset] };
  if (c.mode === "pan") return { hints: [hint("Drag", "Pan", 1), hint("Scroll", "Zoom", 2), reset] };
  if (c.isPolar) {
    return { hints: [hint("Hover", "Read values", 3), hint("Scroll", "Zoom the radius", 2), hint("Click", "Pin a value", 1)] };
  }
  return {
    hints: [
      hint("Hover", "Read values", 5),
      hint("Scroll", "Zoom", 2),
      hint("Drag", "Pan", 3),
      c.picks ? hint("Click", "Choose a position", 1) : hint("Click", "Pin a value", 1),
      reset,
    ],
  };
}

/* ── The 3D views and maps ── */

/** Orbiting a 3D view; `pickLabel` names what a click on the scene chooses, if anything. */
export function orbitHints(pickLabel?: string): GestureHint[] {
  return [
    hint("Drag", "Orbit", 1),
    hint("Right-drag", "Pan", 3),
    hint("Scroll", "Zoom", 2),
    ...(pickLabel ? [hint("Click", pickLabel, 1)] : []),
  ];
}

export { hint as gestureHint };
