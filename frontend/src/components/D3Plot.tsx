/**
 * Re-export of the interactive plot in `components/plot/`.
 *
 * This file stays as the import path every consumer already uses — the run
 * plot cards, the derived views, the batch summary, `lib/plot-ops.ts` and
 * `types/{runs,views}.ts` all import `D3Plot` /
 * `PlotData` / `LineSeries` / `PolarSeries` from here. Nothing else lives in
 * it: see `components/plot/index.ts` for the real surface.
 */

export * from "./plot";
