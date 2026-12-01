import { useRef, useState } from "react";
import { FileDown, FileUp, Info, TriangleAlert } from "lucide-react";
import { ModalShell } from "@/components/ui/modal-shell";
import { downloadCsv, slug } from "@/lib/plot-ops";
import {
  MAX_ROUTE_POINTS,
  parseRouteCsv,
  routeCsvNotes,
  routeLengthKm,
  routeToCsv,
  type RouteCsvResult,
  type RoutePoint,
} from "@/lib/route-csv";

/** Larger files are refused rather than read (a route CSV is kilobytes). */
const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** "50.91050° N, 1.40490° W", as the route explorer writes a position. */
function formatPoint(p: RoutePoint): string {
  const f = (v: number) => Math.abs(v).toFixed(5);
  return `${f(p.lat)}° ${p.lat >= 0 ? "N" : "S"}, ${f(p.lng)}° ${p.lng >= 0 ? "E" : "W"}`;
}

/**
 * Import CSV… and Download CSV for a WMM line's route. Importing reads the
 * file in the browser (`lib/route-csv.ts`) and shows what it found before
 * anything changes; "Use this route" hands the points to `onImport`.
 */
export function RouteFileActions({
  points,
  onImport,
  importDisabled = false,
  fileStem,
}: {
  points: RoutePoint[];
  onImport: (points: RoutePoint[]) => void;
  /** A locked form can still download its route, but not import one. */
  importDisabled?: boolean;
  /** Name for the downloaded file, before "-route.csv". */
  fileStem: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<{ fileName: string; result: RouteCsvResult } | null>(null);

  const readFile = async (file: File) => {
    let result: RouteCsvResult;
    if (file.size > MAX_FILE_BYTES) {
      result = { ...parseRouteCsv(""), error: "The file is larger than 20 MB, which is far more than a route needs." };
    } else {
      try {
        result = parseRouteCsv(await file.text());
      } catch {
        result = { ...parseRouteCsv(""), error: "The file could not be read." };
      }
    }
    setPreview({ fileName: file.name, result });
  };

  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept=".csv,.txt,text/csv,text/plain"
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void readFile(file);
        }}
      />
      {!importDisabled && (
        <button
          type="button"
          className="ui-btn ui-btn-sm ui-btn-ghost"
          onClick={() => inputRef.current?.click()}
          data-tip="Read the route from a CSV file of latitudes and longitudes. You see what it holds before it replaces the route."
        >
          <FileUp className="h-3.5 w-3.5" aria-hidden="true" />
          Import CSV…
        </button>
      )}
      <button
        type="button"
        className="ui-btn ui-btn-sm ui-btn-ghost"
        disabled={points.length === 0}
        onClick={() => downloadCsv(routeToCsv(points), `${slug(fileStem || "route")}-route.csv`)}
        data-tip={
          points.length
            ? "Save the route's waypoints as a CSV of latitude and longitude, to edit elsewhere or import later"
            : "The route has no points yet. Add some on the map or import a CSV first."
        }
      >
        <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
        Download CSV
      </button>
      {preview && (
        <RouteImportDialog
          fileName={preview.fileName}
          result={preview.result}
          replacing={points.length}
          onClose={() => setPreview(null)}
          onUse={() => {
            onImport(preview.result.points);
            setPreview(null);
          }}
        />
      )}
    </>
  );
}

/** What a CSV file holds, before it replaces the route. */
export function RouteImportDialog({
  fileName,
  result,
  replacing,
  onUse,
  onClose,
}: {
  fileName: string;
  result: RouteCsvResult;
  /** Points on the route now, which "Use this route" replaces. */
  replacing: number;
  onUse: () => void;
  onClose: () => void;
}) {
  const ok = result.error === null;
  const pts = result.points;
  const notes = routeCsvNotes(result);
  const rows: [string, string][] = ok
    ? [
        ["Points", pts.length.toLocaleString("en-GB")],
        ["Route length", `${routeLengthKm(pts).toFixed(routeLengthKm(pts) < 10 ? 2 : 1)} km`],
        ["First point", formatPoint(pts[0])],
        ["Last point", formatPoint(pts[pts.length - 1])],
      ]
    : [];
  return (
    <ModalShell
      open
      onClose={onClose}
      title="Import a route"
      description={`From ${fileName}`}
      footer={
        <>
          <button
            type="button"
            className="ui-btn ui-btn-ghost"
            onClick={onClose}
            data-tip={ok ? "Keep the route as it is and close this dialog" : "Close this dialog. The route is unchanged."}
            data-tip-keys="Esc"
          >
            {ok ? "Cancel" : "Close"}
          </button>
          {ok && (
            <button
              type="button"
              className="ui-btn ui-btn-primary"
              onClick={onUse}
              autoFocus
              data-tip="Replace the route's waypoints with the points in this file. Capture the route again afterwards."
            >
              Use this route
            </button>
          )}
        </>
      }
    >
      <div className="space-y-4 pt-1">
        {!ok && (
          <p className="flex items-start gap-2 text-body text-alert" role="alert">
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{result.error}</span>
          </p>
        )}
        {rows.length > 0 && (
          <dl className="ui-well grid gap-y-1.5 px-3 py-2.5">
            {rows.map(([label, value]) => (
              <div key={label} className="flex min-w-0 items-baseline justify-between gap-4">
                <dt className="shrink-0 text-label text-ink-2">{label}</dt>
                <dd className="ui-num min-w-0 truncate text-label text-ink" title={value}>
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {notes.length > 0 && (
          <ul className="space-y-1.5">
            {notes.map((note) => (
              <li key={note} className="flex items-start gap-2 text-body text-ink-2">
                <Info className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" aria-hidden="true" />
                <span>{note}</span>
              </li>
            ))}
          </ul>
        )}
        {ok && (
          <p className="ui-help">
            {replacing > 0
              ? `It replaces the ${replacing === 1 ? "point" : `${replacing.toLocaleString("en-GB")} points`} on the route now, as if the points had been clicked on the map in this order.`
              : "The points become the route's waypoints, as if they had been clicked on the map in this order."}{" "}
            Routes keep at most {MAX_ROUTE_POINTS.toLocaleString("en-GB")} points.
          </p>
        )}
      </div>
    </ModalShell>
  );
}

/** Rows listed before the table says how many more there are. */
const TABLE_ROWS = 500;

/** The route as a table, for when the map cannot show it (no map key). */
export function RoutePointsTable({ points }: { points: RoutePoint[] }) {
  if (points.length === 0) {
    return <p className="ui-help">The route has no points yet. Import a CSV of latitudes and longitudes to add them.</p>;
  }
  const shown = points.slice(0, TABLE_ROWS);
  return (
    <div
      className="ui-well min-w-0 overflow-hidden"
      data-tip="The route's waypoints in order. Without a map key the route is shown here instead of on the map."
    >
      <div className="max-h-[240px] overflow-y-auto">
        <table className="w-full border-collapse text-left">
          <caption className="sr-only">Route waypoints</caption>
          <thead className="sticky top-0 bg-sunken">
            <tr className="border-b border-rule">
              <th scope="col" className="h-8 px-3 text-right text-label font-medium text-ink-2">
                Point
              </th>
              <th scope="col" className="h-8 px-3 text-right text-label font-medium text-ink-2">
                Latitude
              </th>
              <th scope="col" className="h-8 px-3 text-right text-label font-medium text-ink-2">
                Longitude
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((p, i) => (
              <tr key={i} className="h-7 border-b border-rule last:border-0">
                <td className="ui-num px-3 text-right text-label text-ink-3">{i + 1}</td>
                <td className="ui-num px-3 text-right text-label text-ink">{`${p.lat.toFixed(5)}°`}</td>
                <td className="ui-num px-3 text-right text-label text-ink">{`${p.lng.toFixed(5)}°`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {points.length > shown.length && (
        <p className="ui-help border-t border-rule px-3 py-1.5">
          Points listed: {shown.length.toLocaleString("en-GB")} of {points.length.toLocaleString("en-GB")}. Download the CSV for all of them.
        </p>
      )}
    </div>
  );
}
