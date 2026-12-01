/**
 * A route profile in stretches: for each kilometre (or the run's stretch
 * length) how much of it is disturbed, how wide, over what area, and the
 * largest values at each level, with the route's totals above. Worked out by
 * the backend from every sample (`results.km_summary`), not just the stored
 * ones. A row moves the explorer to the start of its stretch; the table and
 * the stored samples each download as CSV.
 */

import { useMemo } from "react";
import { Download } from "lucide-react";
import { downloadCsv, fmtNum, slug } from "@/lib/plot-ops";
import { SUMMARY_COLUMNS, samplesCsv, shown, summaryCsv } from "@/lib/route-summary-csv";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";
import { cn } from "@/lib/utils";
import type { RoutePoint, RouteSummaryRow } from "@/types/runs";

/** What each fact above the table means. */
const FACT_TIPS: Record<string, string> = {
  "Disturbed length":
    "Length of route where the field's direction at the seabed changes by more than the threshold (1° unless set).",
  "Disturbed seabed area": "Seabed area over the whole route where the direction change passes the threshold.",
  "Share of the route": "Disturbed length as a percentage of the whole route.",
};

/** What each column of the table shows, per stretch. */
const COLUMN_TIPS: Record<string, string> = {
  disturbed_m: "Length of this stretch where the seabed direction change passes the threshold.",
  width_mean_m: "Mean width of disturbed seabed across the cable over this stretch.",
  width_max_m: "Largest width of disturbed seabed across the cable in this stretch.",
  area_m2: "Seabed area in this stretch where the direction change passes the threshold.",
  seabed_max_angle_deg: "Largest change in the field's direction at the seabed in this stretch.",
  seabed_max_anomaly_nT: "Largest change in total field strength at the seabed in this stretch.",
  water_depth_min_m: "Least water depth in this stretch.",
  water_depth_max_m: "Greatest water depth in this stretch.",
  surface_max_deviation_deg: "Largest compass deviation at the sea surface in this stretch.",
  surface_max_cable_field_nT: "Largest cable field at the sea surface in this stretch, without the Earth's field.",
  surface_max_anomaly_nT: "Largest change in total field strength at the sea surface in this stretch.",
  sensor_max_deviation_deg: "Largest compass deviation at the sensor level in this stretch.",
  sensor_max_cable_field_nT: "Largest cable field at the sensor level in this stretch, without the Earth's field.",
  sensor_max_anomaly_nT: "Largest change in total field strength at the sensor level in this stretch.",
};

export interface RouteSummaryProps {
  rows: RouteSummaryRow[];
  points: RoutePoint[];
  /** Samples the run computed, against the `points.length` stored. */
  totalSamples: number | null;
  binKm: number;
  totals: { lengthKm: number | null; areaM2: number | null; sharePct: number | null };
  runName: string;
  /** Stretch the explorer's position is in, highlighted. */
  currentKm: number;
  onPickKm: (km: number) => void;
}

export function RouteSummary({ rows, points, totalSamples, binKm, totals, runName, currentKm, onPickKm }: RouteSummaryProps) {
  const prefs = useUnitPrefs();
  const columns = useMemo(
    () => SUMMARY_COLUMNS.filter((c) => rows.some((r) => r[c.key] !== undefined && r[c.key] !== null)),
    [rows],
  );
  // Only worth a column when the installation changes along the route.
  const hasInstallation =
    new Set(rows.map((r) => r.installation)).size > 1 || rows.some((r) => (r.installation ?? "").includes(","));
  const every = totalSamples !== null && totalSamples > points.length ? Math.round(totalSamples / points.length) : 1;
  const facts: [string, string][] = [
    ["Disturbed length", totals.lengthKm === null ? "—" : `${fmtNum(totals.lengthKm, 4)} km`],
    [
      "Disturbed seabed area",
      totals.areaM2 === null
        ? "—"
        : totals.areaM2 >= 1e6
          ? `${fmtNum(totals.areaM2 / 1e6, 4)} km²`
          : `${Math.round(totals.areaM2).toLocaleString("en-GB")} m²`,
    ],
    ["Share of the route", totals.sharePct === null ? "—" : `${fmtNum(totals.sharePct, 3)} %`],
  ];

  return (
    <section className="min-w-0 border-t border-rule" aria-label="Summary by distance">
      <div className="flex min-h-12 flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2">
        <h4 className="ui-label shrink-0">Summary by distance</h4>
        <dl className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-5 gap-y-1 text-label">
          {facts.map(([label, value]) => (
            <div key={label} className="flex items-baseline gap-1.5 whitespace-nowrap" data-tip={FACT_TIPS[label]}>
              <dt className="text-ink-3">{label}</dt>
              <dd className="ui-num text-ink">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            className="ui-btn ui-btn-ghost ui-btn-sm"
            onClick={() => downloadCsv(summaryCsv(rows, prefs), `${slug(runName)}-summary-by-${fmtNum(binKm, 3)}-km`)}
            data-tip="Download this table as a CSV file, in your chosen units, for a spreadsheet."
          >
            <Download className="h-3.5 w-3.5" aria-hidden />
            Table CSV
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-ghost ui-btn-sm"
            onClick={() => downloadCsv(samplesCsv(points, prefs), `${slug(runName)}-samples`)}
            data-tip={
              every > 1
                ? `Download the ${points.length.toLocaleString()} stored samples as a CSV file. They are about one in ${every} of the run's samples.`
                : `Download all ${points.length.toLocaleString()} route samples as a CSV file, one row per point.`
            }
          >
            <Download className="h-3.5 w-3.5" aria-hidden />
            Samples CSV
          </button>
        </div>
      </div>
      <div data-allow-hscroll className="max-h-[22rem] min-w-0 overflow-auto border-t border-rule">
        <table className="w-full min-w-max border-collapse text-left">
          <thead className="sticky top-0 z-10 bg-panel">
            <tr className="border-b border-rule">
              <th
                scope="col"
                className="h-9 whitespace-nowrap px-3 pl-4 text-label font-medium text-ink-2"
                data-tip="Where each stretch starts and ends, in km along the route."
              >
                Stretch <span className="font-normal text-ink-3">km</span>
              </th>
              {columns.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  className="h-9 whitespace-nowrap px-3 text-right text-label font-medium text-ink-2"
                  title={`${c.label} (${shown(null, c.unit, prefs).unit})`}
                  data-tip={COLUMN_TIPS[c.key]}
                >
                  {c.label} <span className="font-normal text-ink-3">{shown(null, c.unit, prefs).unit}</span>
                </th>
              ))}
              {hasInstallation && (
                <th
                  scope="col"
                  className="h-9 whitespace-nowrap px-3 pr-4 text-label font-medium text-ink-2"
                  data-tip="How the cable is laid in this stretch: buried, on the seabed or under a rock berm."
                >
                  Installation
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const current = currentKm >= r.from_km && currentKm < r.to_km + 1e-9;
              return (
                <tr
                  key={r.from_km}
                  onClick={() => onPickKm(r.from_km)}
                  className={cn(
                    "h-8 cursor-pointer border-b border-rule last:border-0 hover:bg-raised/60",
                    current && "bg-raised",
                  )}
                  title={`Move to ${fmtNum(r.from_km, 5)} km`}
                  data-tip="Click to move the explorer to the start of this stretch."
                >
                  <td className="ui-num whitespace-nowrap px-3 pl-4 text-body text-ink-2">
                    {fmtNum(r.from_km, 5)} to {fmtNum(r.to_km, 5)}
                  </td>
                  {columns.map((c) => {
                    const v = shown(r[c.key], c.unit, prefs).value;
                    return (
                      <td key={c.key} className="ui-num px-3 text-right text-body text-ink">
                        {typeof v === "number" ? fmtNum(v, c.digits) : "—"}
                      </td>
                    );
                  })}
                  {hasInstallation && (
                    <td className="whitespace-nowrap px-3 pr-4 text-body text-ink-2">
                      {(r.installation ?? "")
                        .split(", ")
                        .filter(Boolean)
                        .map((k) => ({ buried: "Buried", surface: "Surface-laid", berm: "Rock berm" })[k] ?? k)
                        .join(", ")}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
