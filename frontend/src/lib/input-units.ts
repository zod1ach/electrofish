/**
 * Units a value may be typed in.
 *
 * Every model parameter and run option is stored in one fixed unit (the unit
 * in `shared-param-defs.ts` or `analyses.ts`), and the backend reads it as a
 * bare number in that unit. The forms may show and accept the value in another
 * unit of the same kind (millimetres for a value stored in metres): the text is
 * converted on the way in and out, and the stored value never changes unit.
 *
 * Text in, text out. Blank stays blank, and text that is not a number is passed
 * through unchanged so the form's own validation still sees it.
 */

/** One unit of a family: its symbol and its size as a power of ten of the base. */
interface UnitDef {
  symbol: string;
  pow: number;
}

/** Families keyed by the stored unit. The first entry is the stored unit itself. */
const FAMILIES: Record<string, readonly UnitDef[]> = {
  m: [
    { symbol: "m", pow: 0 },
    { symbol: "cm", pow: -2 },
    { symbol: "mm", pow: -3 },
    { symbol: "km", pow: 3 },
  ],
  km: [
    { symbol: "km", pow: 3 },
    { symbol: "m", pow: 0 },
  ],
  A: [
    { symbol: "A", pow: 0 },
    { symbol: "kA", pow: 3 },
  ],
  nT: [
    { symbol: "nT", pow: -9 },
    { symbol: "µT", pow: -6 },
  ],
  "µT": [
    { symbol: "µT", pow: -6 },
    { symbol: "nT", pow: -9 },
    { symbol: "mT", pow: -3 },
  ],
  "Ω/m": [
    { symbol: "Ω/m", pow: 0 },
    { symbol: "mΩ/m", pow: -3 },
    { symbol: "µΩ/m", pow: -6 },
    { symbol: "Ω/km", pow: -3 },
  ],
  "S/m": [
    { symbol: "S/m", pow: 0 },
    { symbol: "MS/m", pow: 6 },
  ],
  "µV/m": [
    { symbol: "µV/m", pow: -6 },
    { symbol: "mV/m", pow: -3 },
    { symbol: "V/m", pow: 0 },
  ],
};

/**
 * Lengths stored in metres that may sensibly be typed in kilometres: route
 * steps, water depths and corridor widths. Cable dimensions, burial depths and
 * lay lengths are never kilometres.
 */
export const KM_KEYS: ReadonlySet<string> = new Set([
  "step_size",
  "water_depth",
  "min_water_depth",
  "seabed_half_width",
  "surface_half_width",
]);

/** The same symbol whichever micro or ohm character it was written with. */
export function normaliseUnit(unit: string): string {
  return unit.replace(/μ/g, "µ").replace(/Ω/g, "Ω").trim();
}

function family(storedUnit: string): readonly UnitDef[] | undefined {
  return FAMILIES[normaliseUnit(storedUnit)];
}

/**
 * The units a value stored in `storedUnit` may be typed in, stored unit first.
 * One entry (or none) means there is nothing to switch between. `allowed`
 * narrows the family; without it, kilometres are offered for a length only when
 * `key` is in `KM_KEYS`.
 */
export function unitChoices(storedUnit: string | undefined, key?: string, allowed?: readonly string[]): string[] {
  if (!storedUnit) return [];
  const units = family(storedUnit);
  if (!units) return [normaliseUnit(storedUnit)];
  const stored = units[0].symbol;
  let symbols = units.map((u) => u.symbol);
  if (allowed) {
    const keep = new Set(allowed.map(normaliseUnit));
    symbols = symbols.filter((s) => s === stored || keep.has(s));
  } else if (stored === "m" && !(key && KM_KEYS.has(key))) {
    symbols = symbols.filter((s) => s !== "km");
  }
  return symbols;
}

/** The chosen unit when it is one of the choices, else the stored unit. */
export function resolveUnit(chosen: string | undefined, storedUnit: string, choices: readonly string[]): string {
  const want = chosen ? normaliseUnit(chosen) : "";
  return want && choices.includes(want) ? want : normaliseUnit(storedUnit);
}

/** Whether two chosen-unit maps pick the same unit for every key. */
export function sameUnits(
  a: Readonly<Record<string, string>> | undefined,
  b: Readonly<Record<string, string>> | undefined,
): boolean {
  const x = a ?? {};
  const y = b ?? {};
  const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
  for (const key of keys) if ((x[key] ?? "") !== (y[key] ?? "")) return false;
  return true;
}

/** A chosen-unit map with `key` set to `unit`, or removed when `unit` is "". */
export function withUnit(
  units: Readonly<Record<string, string>>,
  key: string,
  unit: string,
): Record<string, string> {
  const next = { ...units };
  if (unit) next[key] = unit;
  else delete next[key];
  return next;
}

/** Up to 12 significant digits, no trailing zeros, no floating-point noise. */
export function formatConverted(value: number): string {
  if (value === 0) return "0";
  return String(Number(value.toPrecision(12)));
}

/** A value scaled by 10^d, with one exact multiplication or division. */
function scale(value: number, d: number): number {
  if (d === 0) return value;
  return d > 0 ? value * 10 ** d : value / 10 ** -d;
}

/** Splits a list into number-like tokens and the separators between them. */
const LIST_SPLIT = /(\s*[,;]\s*|\s+)/;

function convertText(text: string, d: number): string {
  if (d === 0 || text.trim() === "") return text;
  const parts = text.split(LIST_SPLIT);
  return parts
    .map((part, i) => {
      if (i % 2 === 1 || part === "") return part; // a separator
      const n = Number(part);
      return Number.isFinite(n) ? formatConverted(scale(n, d)) : part;
    })
    .join("");
}

/** Power-of-ten step from one unit of a family to another, or null when not convertible. */
function step(storedUnit: string, from: string, to: string): number | null {
  const units = family(storedUnit);
  if (!units) return null;
  const a = units.find((u) => u.symbol === normaliseUnit(from));
  const b = units.find((u) => u.symbol === normaliseUnit(to));
  if (!a || !b) return null;
  return a.pow - b.pow;
}

/** Stored text (in `storedUnit`) as it reads in `displayUnit`. */
export function toDisplay(storedText: string, storedUnit: string, displayUnit: string): string {
  const d = step(storedUnit, storedUnit, displayUnit);
  return d === null ? storedText : convertText(storedText, d);
}

/** Text typed in `displayUnit`, as it is stored in `storedUnit`. */
export function toStored(displayText: string, storedUnit: string, displayUnit: string): string {
  const d = step(storedUnit, displayUnit, storedUnit);
  return d === null ? displayText : convertText(displayText, d);
}

/* ── Keeping what was typed ──────────────────────────────────────────────── */

/** What the viewer last typed, with the stored value it produced. */
export interface UnitDraft {
  text: string;
  stored: string;
  unit: string;
}

/**
 * The text a box shows: what the viewer typed while it still stands for the
 * stored value (so "122." stays "122." rather than snapping to "122"), else the
 * stored value converted to the display unit.
 */
export function shownText(
  stored: string,
  draft: UnitDraft | null,
  storedUnit: string,
  displayUnit: string,
): string {
  if (draft && draft.stored === stored && draft.unit === displayUnit) return draft.text;
  return toDisplay(stored, storedUnit, displayUnit);
}

/* ── Typical ranges ──────────────────────────────────────────────────────── */

export interface TypicalRange {
  min: number;
  max: number;
}

export interface TypicalHint {
  /** `typical`: a quiet note. `outside`: a caution that does not block saving. */
  tone: "typical" | "outside";
  message: string;
}

/**
 * The note under a field with a typical range. The range is in the stored
 * unit and `storedText` is the stored value; both are shown in `displayUnit`.
 */
export function typicalRangeHint(
  storedText: string,
  range: TypicalRange | undefined,
  storedUnit: string,
  displayUnit: string,
): TypicalHint | null {
  if (!range) return null;
  const lo = toDisplay(formatConverted(range.min), storedUnit, displayUnit);
  const hi = toDisplay(formatConverted(range.max), storedUnit, displayUnit);
  const unit = displayUnit ? ` ${displayUnit}` : "";
  const span = `${lo} to ${hi}${unit}`;
  const text = storedText.trim();
  const n = Number(text);
  if (text !== "" && Number.isFinite(n) && (n < range.min || n > range.max)) {
    return { tone: "outside", message: `Outside the typical range of ${span}` };
  }
  return { tone: "typical", message: `Typical: ${span}` };
}
