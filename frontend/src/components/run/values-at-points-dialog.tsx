/**
 * Values at points: the exact values of a stored HVAC/DC cross-section run's
 * own model at points the user lists (`POST /runs/{id}/points`), not the map
 * interpolated.
 *
 *   ┌ Values at points on |B| field magnitude─────────────────────── ✕ ┐
 *   │ Points (x, y in metres, one per line)    Use the pins on this plot │
 *   │ ┌──────────────────────────────────────────────────────────────┐ │
 *   │ │ 0.5, 0                                                       │ │
 *   │ └──────────────────────────────────────────────────────────────┘ │
 *   │ Points: 3                                                        │
 *   │ ┌ Point  x  y  |B| (µT)  …  ─────────────────────────────────────┐ │
 *   ├──────────────────────────────────────────────────────────────────┤
 *   │                                    Download CSV      Evaluate   │
 *   └──────────────────────────────────────────────────────────────────┘
 *
 * The list may also be filled from the plot's probe pins. A point inside a
 * conductor has no value (the model computes no field there) and says so.
 */

import { useMemo, useState } from "react";
import { Download, Loader2, MapPin, Play } from "lucide-react";
import { ModalShell } from "@/components/ui/modal-shell";
import type { Pin } from "@/components/plot/types";
import { downloadCsv, fmtNum } from "@/lib/plot-ops";
import { plotFileBase } from "@/lib/plot-export";
import {
  POINTS_MAX,
  parsePointList,
  pointValuesToCsv,
  pointsProblem,
  pointsToText,
} from "@/lib/report/points";
import { runPointValues, shownColumns, type ExactLineSource, type PointValues } from "@/lib/runs";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";
import { cn } from "@/lib/utils";

export interface ValuesAtPointsDialogProps {
  open: boolean;
  onClose: () => void;
  source: ExactLineSource;
  /** Title of the map the dialog was opened from. */
  plotTitle: string;
  plotKey: string;
  runName: string;
  /** The map's probe pins when the dialog opened. */
  pins: readonly Pin[];
}

export function ValuesAtPointsDialog(props: ValuesAtPointsDialogProps) {
  if (!props.open) return null;
  return <PointsDialog {...props} />;
}

function PointsDialog({ onClose, source, plotTitle, plotKey, runName, pins }: ValuesAtPointsDialogProps) {
  const [text, setText] = useState(() => pointsToText(pins));
  const parsed = useMemo(() => parsePointList(text), [text]);
  const problem = pointsProblem(parsed);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ text: string; values: PointValues } | null>(null);
  const stale = result !== null && result.text !== text;

  const evaluate = async () => {
    if (problem) return;
    setBusy(true);
    setError(null);
    try {
      const values = await runPointValues(source.projectId, source.runId, parsed.points);
      setResult({ text, values });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const downloadResult = () => {
    if (!result) return;
    downloadCsv(pointValuesToCsv(result.values), `${plotFileBase(runName, plotKey)}-points-exact.csv`);
  };

  const pinCount = pins.length;
  const status = problem
    ? problem
    : `Points: ${parsed.points.length.toLocaleString("en-GB")}${parsed.header ? " (header line skipped)" : ""}`;

  return (
    <ModalShell
      open
      onClose={onClose}
      title={`Values at points on ${plotTitle}`}
      description="The run's own model evaluated exactly at each point, in the map's frame. Nothing is saved."
      size="lg"
      className="max-h-[90vh] max-w-[min(1000px,94vw)]"
      footer={
        <>
          <button
            type="button"
            className="ui-btn ui-btn-secondary"
            onClick={downloadResult}
            disabled={!result || busy}
            data-tip={
              result
                ? "Save the table of values as a CSV file for a spreadsheet or script."
                : "Evaluate the points first. The table can then be saved."
            }
          >
            <Download className="h-4 w-4" aria-hidden />
            Download CSV
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-primary"
            onClick={() => void evaluate()}
            disabled={!!problem || busy}
            data-tip={
              problem ??
              "Compute every quantity of the run's model exactly at these points. Points inside a conductor give no value."
            }
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
            Evaluate
          </button>
        </>
      }
    >
      <div className="min-w-0 space-y-4">
        <div className="ui-field">
          <div className="flex min-w-0 items-center gap-3">
            <label htmlFor="points-list" className="ui-label min-w-0" title="Points, x and y in metres, one per line">
              Points, x and y in metres, one per line
            </label>
            <button
              type="button"
              className="ui-btn ui-btn-ghost ui-btn-sm ml-auto"
              onClick={() => setText(pointsToText(pins))}
              disabled={pinCount === 0}
              title={
                pinCount === 0
                  ? "This plot has no pins. Click the map to pin a value, then open this again."
                  : "Replace the list with the points pinned on the plot."
              }
            >
              <MapPin className="h-3.5 w-3.5" aria-hidden />
              Use the pins on this plot
              {pinCount > 0 && <span className="ui-num text-ink-3">{pinCount}</span>}
            </button>
          </div>
          <textarea
            id="points-list"
            rows={7}
            value={text}
            onChange={(e) => setText(e.target.value)}
            spellCheck={false}
            data-tip="Type or paste one point per line, x then y in metres, separated by a comma or a space."
            placeholder={"0.5, 0\n1, 0.25\n-0.75, 1.5"}
            aria-invalid={!!problem && text.trim() !== ""}
            aria-describedby="points-status"
            className="ui-input ui-num block h-auto min-h-[8rem] resize-y py-1.5"
          />
          <p
            id="points-status"
            className={cn("ui-help", problem && text.trim() !== "" && "text-alert")}
            role="status"
          >
            {status}
          </p>
          <p className="ui-help">
            Separate x and y with a comma, a tab, a semicolon or a space. A header line is skipped. Up to{" "}
            {POINTS_MAX.toLocaleString("en-GB")} points.
          </p>
        </div>

        {error && (
          <p className="rounded-md border border-alert/40 bg-alert/5 px-3 py-2 text-body text-alert">{error}</p>
        )}

        {result && <PointsTable values={result.values} stale={stale} />}
      </div>
    </ModalShell>
  );
}

function PointsTable({ values, stale }: { values: PointValues; stale: boolean }) {
  const prefs = useUnitPrefs();
  const columns = useMemo(() => shownColumns(values.columns, prefs), [values.columns, prefs]);
  const insideCount = values.inside.filter(Boolean).length;
  const cell = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? fmtNum(v, 5) : "—");
  return (
    <section className="min-w-0 space-y-2" aria-label="Values at the points">
      {stale && <p className="ui-help text-caution">The list has changed since. Evaluate again to update the table.</p>}
      <div data-allow-hscroll className="ui-well max-h-[40vh] min-w-0 overflow-auto">
        <table className="w-full min-w-max border-collapse text-left">
          <thead className="sticky top-0 bg-sunken">
            <tr className="border-b border-rule">
              <th scope="col" className="h-8 px-3 text-right text-label font-medium text-ink-2">
                Point
              </th>
              <th scope="col" className="h-8 px-3 text-right text-label font-medium text-ink-2">
                x <span className="font-normal text-ink-3">m</span>
              </th>
              <th scope="col" className="h-8 px-3 text-right text-label font-medium text-ink-2">
                y <span className="font-normal text-ink-3">m</span>
              </th>
              {columns.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  className="h-8 whitespace-nowrap px-3 text-right text-label font-medium text-ink-2"
                  title={c.unit ? `${c.label} (${c.unit})` : c.label}
                >
                  {c.label}
                  {c.unit && <span className="ml-1 font-normal text-ink-3">{c.unit}</span>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: values.count }, (_, i) => (
              <tr key={i} className="h-8 border-b border-rule last:border-0">
                <td className="ui-num px-3 text-right text-body text-ink-2">{i + 1}</td>
                <td className="ui-num px-3 text-right text-body text-ink">{cell(values.x_m[i])}</td>
                <td className="ui-num px-3 text-right text-body text-ink">{cell(values.y_m[i])}</td>
                {values.inside[i] ? (
                  <td colSpan={values.columns.length} className="px-3 text-body text-ink-3">
                    Inside a conductor
                  </td>
                ) : (
                  columns.map((c) => (
                    <td key={c.key} className="ui-num px-3 text-right text-body text-ink">
                      {cell(c.values[i])}
                    </td>
                  ))
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {insideCount > 0 && (
        <p className="ui-help">
          The model computes no field inside a conductor, which is where{" "}
          {insideCount === 1 ? "one of these points lies" : `${insideCount.toLocaleString("en-GB")} of these points lie`}.
          The CSV leaves their values empty and notes why.
        </p>
      )}
    </section>
  );
}
