/**
 * Hover help: a short explanation that appears when the pointer rests on a
 * control, or when a control gets keyboard focus.
 *
 * A control says what it does with `data-tip` (a sentence or two), and may
 * name keyboard keys with `data-tip-keys` ("Ctrl K"). A plain `title` is
 * shown the same way, so every control that had a native tooltip gets the
 * styled one. The layer that draws it is `components/ui/tooltip-layer.tsx`;
 * this module holds the parts that need no DOM: the on/off preference, what a
 * tip says, and where it goes.
 */

/* ── The preference ─────────────────────────────────────────────────────── */

const STORAGE_KEY = "em_hover_help";
const listeners = new Set<() => void>();
let enabled = load();

function load(): boolean {
  try {
    if (typeof localStorage === "undefined") return true;
    return localStorage.getItem(STORAGE_KEY) !== "off";
  } catch {
    return true;
  }
}

/** Whether hover help is on (it is unless the viewer turned it off). */
export function getHoverHelp(): boolean {
  return enabled;
}

export function setHoverHelp(on: boolean): void {
  enabled = on;
  try {
    if (on) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, "off");
  } catch {
    /* private window: the choice lasts this session */
  }
  listeners.forEach((fn) => fn());
}

/** Called whenever the preference changes. Returns the unsubscribe. */
export function subscribeHoverHelp(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/* ── What a tip says ────────────────────────────────────────────────────── */

export interface TipContent {
  /** A name above the text: the control's own name when it shows only an icon. */
  heading?: string;
  body: string;
  /** Keyboard keys, drawn as key caps. */
  keys?: string[];
}

export interface TipSource {
  /** `data-tip`. */
  tip?: string | null;
  /** `title` (or the title held back while the styled tip shows). */
  title?: string | null;
  /** `aria-label`. */
  ariaLabel?: string | null;
  /** `data-tip-keys`, e.g. "Ctrl K" or "Shift Click". */
  keys?: string | null;
  /** The text the control shows, trimmed. */
  text?: string;
  /** Whether that text is cut off (so a title naming it in full is useful). */
  truncated?: boolean;
}

/**
 * The tip for a control, or null when there is nothing worth showing: a
 * title that only repeats a label the viewer can already read in full.
 */
export function tipContent(source: TipSource): TipContent | null {
  const tip = clean(source.tip);
  const title = clean(source.title);
  const aria = clean(source.ariaLabel);
  const text = clean(source.text);
  const keys = clean(source.keys)?.split(/\s+/).filter(Boolean);
  const withKeys = (content: TipContent): TipContent => (keys && keys.length ? { ...content, keys } : content);

  if (tip) {
    // A name above the explanation when the control has no readable name of
    // its own (an icon) or when its name is cut off.
    const name = title ?? (!text ? aria : source.truncated ? text : undefined);
    return withKeys(name && name !== tip ? { heading: name, body: tip } : { body: tip });
  }
  if (!title) return null;
  if (text && same(title, text) && !source.truncated) return null;
  return withKeys({ body: title });
}

function clean(value: string | null | undefined): string | undefined {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  return text || undefined;
}

function same(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/* ── Where a tip goes ───────────────────────────────────────────────────── */

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Gap between a control and its tip, and between a tip and the window's edge (px). */
export const TIP_GAP = 8;
export const TIP_EDGE = 8;

/**
 * Below the control, centred on it, kept inside the window; above it when
 * there is no room below and more above.
 */
export function tipPosition(
  anchor: Box,
  bubble: { width: number; height: number },
  viewport: { width: number; height: number },
): { left: number; top: number; side: "below" | "above" } {
  const centre = anchor.left + anchor.width / 2;
  const maxLeft = viewport.width - bubble.width - TIP_EDGE;
  const left = Math.max(TIP_EDGE, Math.min(centre - bubble.width / 2, maxLeft));
  const below = anchor.top + anchor.height + TIP_GAP;
  const roomBelow = viewport.height - TIP_EDGE - below;
  const roomAbove = anchor.top - TIP_GAP - TIP_EDGE;
  if (bubble.height <= roomBelow || roomBelow >= roomAbove) {
    return { left, top: Math.max(TIP_EDGE, Math.min(below, viewport.height - TIP_EDGE - bubble.height)), side: "below" };
  }
  return { left, top: Math.max(TIP_EDGE, anchor.top - TIP_GAP - bubble.height), side: "above" };
}
