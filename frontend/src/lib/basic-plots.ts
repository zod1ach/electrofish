/**
 * Which stored plots a run shows in basic mode.
 *
 * The cross-section analyses produce many plots; basic mode keeps the
 * standard maps and profiles a non-specialist reads. The geomagnetic and
 * bathymetry analyses produce few, so they keep all of theirs, and so does
 * any analysis basic mode does not offer (a stored run of one opens as in
 * advanced mode).
 */

import type { PlotData } from "@/components/plot/types";
import type { AnalysisId, RunPlots } from "@/types/runs";

const BASIC_PLOTS: Partial<Record<AnalysisId, readonly string[]>> = {
  "hvac-cross-section": [
    "magnetic_surface",
    "electric_surface",
    "radial_profile",
    "radial_profile_e",
    "field_above",
    "field_above_e",
  ],
  "dc-cross-section": [
    "cable_field",
    "angle_perturbation",
    "scalar_anomaly",
    "radial_profile",
    "field_above",
  ],
};

/** Subtitle phrases that describe only the detail curves. */
const DETAIL_PHRASE = /^curves at one plane/i;

/**
 * A plot as basic mode draws it: without its detail curves, and without the
 * part of its subtitle that explains them. A plot with no detail curves, or
 * with nothing else, is returned as it is.
 */
export function basicPlot(plot: PlotData): PlotData {
  const series = plot.series;
  if (!series?.some((s) => s.detail)) return plot;
  const main = series.filter((s) => !s.detail);
  if (main.length === 0) return plot;
  const subtitle = plot.subtitle
    ?.split("; ")
    .filter((phrase) => !DETAIL_PHRASE.test(phrase))
    .join("; ");
  return { ...plot, series: main, subtitle: subtitle || undefined };
}

/**
 * The plot keys basic mode shows for a run, in the plots' own (gallery)
 * order, or null when every plot is shown.
 */
export function basicPlotKeys(
  analysis: AnalysisId | null | undefined,
  plots: RunPlots | null | undefined,
): string[] | null {
  const keep = analysis ? BASIC_PLOTS[analysis] : undefined;
  if (!keep) return null;
  return Object.keys(plots ?? {}).filter((key) => keep.includes(key));
}
