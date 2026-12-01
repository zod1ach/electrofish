/**
 * Number and label formatting for the plot renderer.
 *
 * `splitLabel` and `fmtNum` stay in `lib/plot-ops.ts` (the single source used
 * by the derived views, CSV export and the plot tools) and are only re-exported
 * here so the plot folder has one formatting entry point.
 */

import { fmtNum, splitLabel } from "@/lib/plot-ops";

export { fmtNum, splitLabel };

/**
 * Readout precision: 4 significant figures, tighter than `fmtNum`'s 6, which
 * reads as noise — but never fewer than the integer digits plus one, so a
 * geomagnetic 49 345.6 nT does not read back as 49 350.
 */
export function fmtReadout(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const intDigits = Math.abs(value) >= 1 ? Math.floor(Math.log10(Math.abs(value))) + 1 : 0;
  return fmtNum(value, Math.min(7, Math.max(4, intDigits + 1)));
}

/** `41.7` + `µT` → `"41.7 µT"`; a null value is an em dash. */
export function withUnit(value: number | null | undefined, unit: string): string {
  const text = fmtReadout(value);
  if (text === "—" || !unit) return text;
  return `${text} ${unit}`;
}

/** Axis name for a readout row: the label without its parenthesised unit. */
export function axisName(label: string | undefined, fallback: string): string {
  const { name } = splitLabel(label);
  return name || fallback;
}

/**
 * Shorten long labels in the middle, so two runs that differ only at the end
 * ("… · #1" / "… · #3") stay distinguishable. The full text goes in a tooltip.
 */
export function middleEllipsis(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max || max < 5) return text;
  const tail = Math.floor((max - 1) * 0.4);
  const head = max - 1 - tail;
  return `${chars.slice(0, head).join("").trimEnd()}…${chars.slice(chars.length - tail).join("").trimStart()}`;
}

/** Width of one character of the readout strip's 12 px Plex Mono (0.6 em). */
const READOUT_CHAR_PX = 7.2;
/** The readout's spacing: between entries, inside an entry, and a series' colour dot. */
const READOUT_GAP_PX = 16;
const READOUT_INNER_PX = 6;
const READOUT_DOT_PX = 8;
/** Below this many characters a series label is dropped: the colour dot says which it is. */
const READOUT_MIN_LABEL = 4;

interface ReadoutEntry {
  label: string;
  value: string;
}

/**
 * How the readout strip fits the values at the cursor into `widthPx`: how many
 * series to list before "+N", and how many characters the labels keep (0: the
 * colour dot alone, or the x value without its name — the axis says it).
 * Values come first: labels shorten, then go, before a series is left out,
 * and no value is ever cut. The full text stays in the strip's tooltip. A
 * width of 0 (not measured yet) lists everything with short labels.
 */
export function fitReadout(
  widthPx: number,
  plain: ReadoutEntry[],
  series: ReadoutEntry[],
  maxSeries = 4,
): { count: number; labelChars: number; plainLabelChars: number } {
  const C = READOUT_CHAR_PX;
  const total = Math.min(maxSeries, series.length);
  const longest = series.reduce((m, s) => Math.max(m, Array.from(s.label).length), 0);
  if (!(widthPx > 0)) {
    return { count: total, labelChars: Math.min(longest, total > 2 ? 10 : total > 1 ? 15 : 22), plainLabelChars: 99 };
  }
  const plainWidth = (labelChars: number) =>
    plain.reduce(
      (w, r) =>
        w +
        Math.min(Array.from(r.label).length, labelChars) * C +
        READOUT_INNER_PX +
        Math.max(9, r.value.length) * C +
        READOUT_GAP_PX,
      0,
    );
  for (let count = total; count >= 1; count--) {
    for (const plainLabelChars of [99, 0]) {
      const available = widthPx - plainWidth(plainLabelChars);
      const more = series.length - count;
      const moreWidth = more > 0 ? `${more} more`.length * C + READOUT_GAP_PX : 0;
      const valuesWidth = series
        .slice(0, count)
        .reduce((w, s) => w + READOUT_DOT_PX + READOUT_INNER_PX + Math.max(8, s.value.length) * C + READOUT_GAP_PX, 0);
      const spare = available - moreWidth - valuesWidth;
      if (spare < 0) continue;
      let labelChars = Math.floor(spare / count / C) - 1;
      labelChars = Math.min(labelChars, longest, 22);
      return { count, labelChars: labelChars >= READOUT_MIN_LABEL ? labelChars : 0, plainLabelChars };
    }
  }
  return { count: Math.min(1, total), labelChars: 0, plainLabelChars: 0 };
}
