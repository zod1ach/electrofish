/**
 * Contour levels a person types: parsing, cleaning and showing them back.
 *
 * A map draws its contours at automatic levels (see `contourLevelsFor` in
 * `render-heatmap.ts`) unless the view holds a list of its own. That list is
 * typed into the colour panel or the figure editor as numbers separated by
 * commas, semicolons, spaces or new lines, with `start:step:stop` as a
 * shorthand for an evenly spaced run (`0:5:50` is 0, 5, … 50). The values are
 * in the units the colour bar shows.
 */

/** The most levels a map draws. */
export const MAX_CONTOUR_LEVELS = 40;

export interface ParsedContourLevels {
  /** Sorted, distinct, finite; empty when there is a problem. */
  levels: number[];
  /** What is wrong with the text, as a sentence; null when it parsed. */
  problem: string | null;
}

/** A plain decimal or scientific number: `-2`, `.5`, `1e-3`, `2.5E+4`. */
const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

/** Twelve significant figures: `0.1 + 0.2` reads as `0.3`. */
const tidy = (v: number) => Number(v.toPrecision(12));

function toNumber(token: string): number | null {
  if (!NUMBER.test(token)) return null;
  const v = Number(token);
  return Number.isFinite(v) ? v : null;
}

/** Sorted, distinct and finite, at most `MAX_CONTOUR_LEVELS` of them. */
export function cleanContourLevels(levels: readonly number[]): number[] {
  const sorted = levels.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) if (out.length === 0 || out[out.length - 1] !== v) out.push(v);
  return out.slice(0, MAX_CONTOUR_LEVELS);
}

const fail = (problem: string): ParsedContourLevels => ({ levels: [], problem });

/** Levels from typed text. */
export function parseContourLevels(text: string): ParsedContourLevels {
  const tokens = text
    .replace(/−/g, "-")
    .split(/[\s,;]+/)
    .filter((t) => t !== "");
  if (tokens.length === 0) return fail("Enter at least one level.");

  const values: number[] = [];
  for (const token of tokens) {
    if (!token.includes(":")) {
      const v = toNumber(token);
      if (v === null) return fail(`Not a number: "${token}".`);
      values.push(v);
      continue;
    }
    const parts = token.split(":");
    if (parts.length !== 3) return fail(`Not a range: "${token}". Type a range as start:step:stop.`);
    const [start, step, stop] = parts.map(toNumber);
    if (start === null || step === null || stop === null) {
      return fail(`Not a range: "${token}". Type a range as start:step:stop.`);
    }
    if (!(step > 0)) return fail(`The step in "${token}" must be more than zero.`);
    if (stop < start) return fail(`The range "${token}" runs downwards. Put the smaller value first.`);
    // Count first, so a tiny step cannot build a huge list.
    const count = Math.floor((stop - start) / step + 1e-9) + 1;
    if (count > MAX_CONTOUR_LEVELS) {
      return fail(`Too many levels: ${count} in "${token}". Up to ${MAX_CONTOUR_LEVELS} can be drawn.`);
    }
    for (let i = 0; i < count; i++) values.push(tidy(start + i * step));
  }

  const sorted = values.sort((a, b) => a - b);
  const levels: number[] = [];
  for (const v of sorted) if (levels.length === 0 || levels[levels.length - 1] !== v) levels.push(v);
  if (levels.length > MAX_CONTOUR_LEVELS) {
    return fail(`Too many levels: ${levels.length}. Up to ${MAX_CONTOUR_LEVELS} can be drawn.`);
  }
  return { levels, problem: null };
}

/** Levels as text that `parseContourLevels` reads back: `1, 2.5, 1e-7`. */
export function formatContourLevels(levels: readonly number[]): string {
  return levels.map((v) => String(Number(v.toPrecision(6)))).join(", ");
}

/** How many of `levels` fall inside `[lo, hi]` (both ends included). */
export function levelsInside(levels: readonly number[], lo: number, hi: number): number {
  const a = Math.min(lo, hi);
  const b = Math.max(lo, hi);
  return levels.filter((v) => v >= a && v <= b).length;
}

/** True when two level lists are the same (both null counts as the same). */
export function sameContourLevels(a: readonly number[] | null, b: readonly number[] | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}
