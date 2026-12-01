/**
 * The contour choice made on a stored plot, remembered in this browser: its
 * custom levels and whether they are labelled. Nothing else about the view is
 * kept.
 *
 * One localStorage entry, `em_plot_contours`, maps `"<runId>:<plotKey>"` to
 * `{ levels, labels }`, newest last, at most `MAX_SAVED` plots. Levels are
 * kept in the plot's **stored** units: the display converts them with the
 * same factor it applies to the plot's values (`plotValueFactor`), so a change
 * of unit preference never moves the lines.
 */

const STORAGE_KEY = "em_plot_contours";
/** The most plots whose contour choice is remembered. */
export const MAX_SAVED = 200;

export interface SavedContours {
  /** Custom levels in stored units; null = automatic. */
  levels: number[] | null;
  labels: boolean;
}

type Saved = Record<string, SavedContours>;

/** Used when localStorage cannot be read or written (a private window). */
let memory: Saved = {};

function isSaved(v: unknown): v is SavedContours {
  if (!v || typeof v !== "object") return false;
  const { levels, labels } = v as Record<string, unknown>;
  const okLevels = levels === null || (Array.isArray(levels) && levels.every((n) => typeof n === "number" && Number.isFinite(n)));
  return okLevels && typeof labels === "boolean";
}

function read(): Saved {
  try {
    if (typeof localStorage === "undefined") return memory;
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Saved = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) if (isSaved(v)) out[k] = v;
    return out;
  } catch {
    return memory;
  }
}

function write(saved: Saved): void {
  memory = saved;
  try {
    if (typeof localStorage === "undefined") return;
    if (Object.keys(saved).length === 0) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
  } catch {
    /* private window or full storage: the choice lasts this session */
  }
}

/** The key a stored plot is remembered under. */
export function plotContoursKey(runId: string, plotKey: string): string {
  return `${runId}:${plotKey}`;
}

/** The remembered choice for a plot, in stored units, or null. */
export function loadPlotContours(key: string): SavedContours | null {
  return read()[key] ?? null;
}

/**
 * Remember a plot's choice (levels in stored units). The automatic choice
 * without labels is the default, so it forgets the plot instead.
 */
export function savePlotContours(key: string, choice: SavedContours): void {
  const saved = read();
  const isDefault = choice.levels === null && !choice.labels;
  if (isDefault && !(key in saved)) return;
  delete saved[key];
  if (!isDefault) saved[key] = { levels: choice.levels ? [...choice.levels] : null, labels: choice.labels };
  const keys = Object.keys(saved);
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_SAVED))) delete saved[old];
  write(saved);
}

/**
 * Levels between display and stored units. `factor` is what the display
 * multiplies the stored values by; the round trip is tidied to twelve
 * significant figures so `0.1` stays `0.1`.
 */
export function levelsToStored(levels: number[] | null, factor: number): number[] | null {
  if (!levels) return null;
  const k = Number.isFinite(factor) && factor !== 0 ? factor : 1;
  return levels.map((v) => Number((v / k).toPrecision(12)));
}

export function levelsFromStored(levels: number[] | null, factor: number): number[] | null {
  if (!levels) return null;
  const k = Number.isFinite(factor) && factor !== 0 ? factor : 1;
  return levels.map((v) => Number((v * k).toPrecision(12)));
}
