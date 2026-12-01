/**
 * The unit each run option is typed in, remembered in this browser.
 *
 * A JSON map in localStorage `em_option_units`, `"<analysisId>.<key>"` to a
 * unit symbol. Only the presentation changes: option values are always sent
 * in the unit the analysis declares (`lib/input-units.ts`).
 */

const STORAGE_KEY = "em_option_units";
const listeners = new Set<() => void>();
let units: Readonly<Record<string, string>> = load();

function load(): Record<string, string> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    return parseOptionUnits(JSON.parse(raw));
  } catch {
    return {};
  }
}

/** Keeps only string entries of a parsed map. */
export function parseOptionUnits(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, unit] of Object.entries(value as Record<string, unknown>)) {
    if (typeof unit === "string" && unit) out[key] = unit;
  }
  return out;
}

export function optionUnitKey(analysisId: string, key: string): string {
  return `${analysisId}.${key}`;
}

/** Every remembered choice (a stable object until one changes). */
export function getOptionUnits(): Readonly<Record<string, string>> {
  return units;
}

export function setOptionUnit(analysisId: string, key: string, unit: string): void {
  units = { ...units, [optionUnitKey(analysisId, key)]: unit };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(units));
  } catch {
    /* private window: the choice lasts this session */
  }
  listeners.forEach((fn) => fn());
}

/** Called whenever a choice changes. Returns the unsubscribe. */
export function subscribeOptionUnits(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
