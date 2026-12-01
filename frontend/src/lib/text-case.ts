/**
 * Text as the app shows it: every phrase starts with a capital letter.
 *
 *   "elevation (m)"                                → "Elevation (m)"
 *   "2,000 stored samples · seabed from ETOPO 2022" → "2,000 Stored samples · Seabed from ETOPO 2022"
 *   "z = 1.375 m (p_c/2); 209 × 720 mesh"          → "z = 1.375 m (p_c/2); 209 × 720 Mesh"
 *
 * A phrase is the whole text, or a part of it after " · " or "; ". Its first
 * word is capitalised; numbers and units in front of it are passed over
 * ("2,000 stored" → "2,000 Stored", "4.0 s" stays). Symbols keep their case:
 * a phrase that starts with a one-letter variable (x, y, r), a subscripted or
 * bracketed symbol (p_c, log₁₀(…)), a Greek letter or a magnitude (|B|) is
 * left as it is.
 *
 * Labels written into stored runs before this rule go through it when they
 * are drawn, so old runs read the same as new ones.
 */

/** Units that may follow a number at the start of a phrase, kept as written. */
const UNITS = new Set([
  "m", "km", "mm", "cm", "nm", "µm", "μm", "um",
  "s", "ms",
  "Hz", "kHz", "MHz",
  "A", "kA", "mA", "V", "kV", "mV",
  "T", "mT", "µT", "μT", "uT", "nT", "pT",
  "V/m", "mV/m", "S/m", "Ω/m", "Ω", "°", "%", "‰",
  "m²", "km²", "pt", "px", "dpi", "rad", "deg", "dB",
]);

/** A number, or one with its unit attached: 2,000, 1.5e-3, 25%, 0.5°. */
const NUMBER = /^[-−+±]?(\d[\d,.]*|\.\d+)(e[-−+]?\d+)?[%°‰]?$/i;
/** Joins between numbers: 209 × 720, 1 – 2, 3 / 4. */
const JOIN = /^[×/–—=:≈~-]$/;

function capitalisePhrase(phrase: string): string {
  // A unit on its own ("km", "nT") is written as it is.
  if (UNITS.has(phrase.trim())) return phrase;
  const parts = phrase.split(/(\s+)/);
  let afterNumber = false;
  for (let i = 0; i < parts.length; i++) {
    const token = parts[i];
    if (!token || /^\s+$/.test(token)) continue;
    if (NUMBER.test(token) || JOIN.test(token)) {
      afterNumber = true;
      continue;
    }
    // A unit only after a number: "A" opening a phrase is the article.
    if (afterNumber && (UNITS.has(token) || UNITS.has(token.replace(/[,;.]$/, "")))) continue;
    if (!/^[a-z]/.test(token)) return phrase;
    // A one-letter variable, or a symbol with a subscript or brackets, keeps its
    // case; "a" before a word is the article.
    const article = token === "a" && /^[a-z]{2,}/.test(parts[i + 2] ?? "");
    if (!article && (token.length === 1 || /^[a-z]+[_(₀-₉0-9]/.test(token))) return phrase;
    parts[i] = token.charAt(0).toUpperCase() + token.slice(1);
    return parts.join("");
  }
  return phrase;
}

/** Every phrase of `text` with a capital first letter (see above). */
export function phraseCase(text: string | null | undefined): string {
  if (!text) return text ?? "";
  return text
    .split(/(\s·\s|;\s)/)
    .map((part, i) => (i % 2 === 1 ? part : capitalisePhrase(part)))
    .join("");
}

/** `phraseCase` for a plot's text, unless that text is final (`verbatim`). */
export function plotPhrase(plot: { verbatim?: boolean }, text: string | null | undefined): string {
  return plot.verbatim ? (text ?? "") : phraseCase(text);
}

/**
 * Stored plots made by earlier versions joined phrases with " · " and wrote a
 * sign as a word ("+ is to the right"); they read as the app writes them now.
 */
const EARLIER_WORDING: [RegExp, string][] = [
  [/\s·\s/g, "; "],
  [/(^|;\s)\+ is to the right/g, "$1positive to the right"],
  [/\+ deviation is towards east/g, "positive deviation is towards east"],
  [/,\s\+ towards east/g, ", positive towards east"],
  [/(\w) \+ return/g, "$1 with return"],
  [/^Cable slope along the route$/i, "Cable inclination along the route"],
  [/^slope \(°\)$/i, "Inclination (°)"],
];

/** A stored plot's text in the current wording, phrase-cased. */
export function plotText(text: string | null | undefined): string {
  if (!text) return text ?? "";
  return phraseCase(EARLIER_WORDING.reduce((t, [re, to]) => t.replace(re, to), text));
}

/** The same for an optional text, leaving an absent one absent. */
function cased<T extends string | undefined>(text: T): T {
  return (text === undefined ? text : plotText(text)) as T;
}

/**
 * A plot with every text it shows phrase-cased: title, subtitle, axis and
 * colour-bar labels, line, curve, shape and isoline labels. Idempotent; the
 * data arrays are shared, not copied.
 */
export function normalisePlotText<P extends PlotText>(plot: P): P {
  if (plot.verbatim) return plot;
  return {
    ...plot,
    title: plotText(plot.title),
    subtitle: cased(plot.subtitle),
    xlabel: plotText(plot.xlabel),
    ylabel: plotText(plot.ylabel),
    zlabel: cased(plot.zlabel),
    rlabel: cased(plot.rlabel),
    ...(plot.series ? { series: plot.series.map((s) => ({ ...s, label: plotText(s.label) })) } : {}),
    ...(plot.polarSeries ? { polarSeries: plot.polarSeries.map((s) => ({ ...s, label: plotText(s.label) })) } : {}),
    ...(plot.shapes
      ? { shapes: plot.shapes.map((s) => ("label" in s && s.label ? { ...s, label: plotText(s.label) } : s)) }
      : {}),
    ...(plot.isolines ? { isolines: plot.isolines.map((iso) => ({ ...iso, label: cased(iso.label) })) } : {}),
  };
}

/** The text-bearing part of a plot, so this module needs nothing from the plot engine. */
interface PlotText {
  verbatim?: boolean;
  title: string;
  subtitle?: string;
  xlabel: string;
  ylabel: string;
  zlabel?: string;
  rlabel?: string;
  series?: { label: string }[];
  polarSeries?: { label: string }[];
  shapes?: ({ type: string; label?: string } | { type: string })[];
  isolines?: { label?: string }[];
}

/** Every plot of a run, phrase-cased. */
export function normalisePlotsText<P extends PlotText>(plots: Record<string, P>): Record<string, P> {
  const out: Record<string, P> = {};
  for (const [key, plot] of Object.entries(plots)) out[key] = plot ? normalisePlotText(plot) : plot;
  return out;
}
