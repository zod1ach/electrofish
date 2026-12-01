/**
 * The readout strip — the plot's live value display.
 *
 * A single mono line under the plot, on the sunken surface:
 *
 *   x 1.250 m   y −0.420 m   |B| 12.34 µT                1.0×   2 pins ✕   Δ 2.31 m
 *
 * Left: the live values at the cursor (labels `ink-3`, values `ink`, tabular
 * figures with a fixed minimum width so the line does not jitter as the
 * digits change). Multi-series plots show x, then up to four visible series
 * as `● label value`, then `N more`, fitted to the strip's width: labels shorten,
 * then give way to the colour dot alone, and a series is left out before its
 * value would be cut (`fitReadout`). Off the plot, key caps say what the
 * pointer does in the current mode (`[Scroll] Zoom   [Drag] Pan …`), as many
 * as the strip has room for.
 *
 * Right: the zoom factor, the pin count with a clear button, and the active
 * measurement. There is no floating tooltip, so nothing ever covers the data
 * under the cursor. `data-export-hide`: not part of a PNG.
 */

import { useEffect, useState } from "react";
import { FileDown, Loader2, Spline, X } from "lucide-react";
import { downloadCsv, segmentToCsv, slug } from "@/lib/plot-ops";
import { cn } from "@/lib/utils";
import { GestureHints } from "@/components/ui/gesture-hints";
import { plotHints } from "@/lib/gesture-hints";
import { fitReadout, middleEllipsis } from "./format";
import { useElementWidth } from "./use-element-width";
import { measureSummary } from "./overlay";
import type { HoverState, PlotAction, PlotData, ViewState } from "./types";
import { zoomLevel } from "./view-reducer";

/** Series listed before "+N". */
const MAX_SERIES = 4;

function fmtZoom(z: number): string {
  if (!Number.isFinite(z) || z <= 0) return "1.0×";
  return z < 10 ? `${z.toFixed(1)}×` : `${Math.round(z)}×`;
}

/** A drawn line, in data units. */
export interface DrawnSegment {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Samples taken along a drawn line for its CSV and its profile. */
export const SEGMENT_SAMPLES = 200;

export interface PlotReadoutProps {
  data: PlotData;
  view: ViewState;
  hover: HoverState | null;
  isPolar: boolean;
  dispatch: (action: PlotAction) => void;
  /** Turn the drawn line into a profile card (offered when given). */
  onSegmentProfile?: (segment: DrawnSegment) => void;
  /**
   * Export the line's values computed exactly by the model (a run's maps).
   * Resolves once the download has started; rejects when the exact values
   * are unavailable, and the strip then exports the map's interpolated
   * values instead and says so. Without it the CSV is always interpolated.
   */
  onSegmentCsv?: (segment: DrawnSegment) => Promise<void>;
  /** Stem of the CSV download name; defaults to the plot title. */
  exportName?: string;
  /** A click chooses a position rather than pinning (the hint says so). */
  picks?: boolean;
}

/** How long the "exported from the map" note stays up. */
const NOTE_MS = 6000;

export function PlotReadout({
  data,
  view,
  hover,
  isPolar,
  dispatch,
  onSegmentProfile,
  onSegmentCsv,
  exportName,
  picks = false,
}: PlotReadoutProps) {
  const [csvBusy, setCsvBusy] = useState(false);
  const [csvNote, setCsvNote] = useState<string | null>(null);
  const [leftRef, leftWidth] = useElementWidth();
  useEffect(() => {
    if (!csvNote) return;
    const id = window.setTimeout(() => setCsvNote(null), NOTE_MS);
    return () => window.clearTimeout(id);
  }, [csvNote]);
  const zoom = isPolar
    ? zoomLevel(view, "r")
    : Math.max(zoomLevel(view, "x"), zoomLevel(view, "y"));
  const pins = view.pins.length;
  const measure = measureSummary(data, view.measure);
  /* A finished line on a map can be exported as CSV or turned into a
     profile. */
  const segment: DrawnSegment | null =
    data.type === "heatmap" && view.measure?.b
      ? { x0: view.measure.a.x, y0: view.measure.a.y, x1: view.measure.b.x, y1: view.measure.b.y }
      : null;

  /* ── Left side ── */
  let left: React.ReactNode;
  let leftText: string;
  if (hover && hover.rows.length) {
    const seriesRows = hover.rows.filter((r) => r.color);
    const plainRows = hover.rows.filter((r) => !r.color);
    const fit = fitReadout(leftWidth, plainRows, seriesRows, MAX_SERIES);
    const shown = seriesRows.slice(0, fit.count);
    const more = seriesRows.length - shown.length;
    leftText = hover.rows.map((r) => `${r.label} ${r.value}`).join("   ");
    left = (
      <>
        {plainRows.map((row, i) => (
          <span key={`p${i}`} className="inline-flex shrink-0 items-baseline gap-1.5">
            {fit.plainLabelChars > 0 && (
              <span className="text-ink-3">{middleEllipsis(row.label, fit.plainLabelChars)}</span>
            )}
            <span className="inline-block min-w-[9ch] text-ink tabular-nums">{row.value}</span>
          </span>
        ))}
        {shown.map((row, i) => (
          <span key={`s${i}`} className="inline-flex shrink-0 items-baseline gap-1.5">
            <span
              aria-hidden
              className="inline-block h-2 w-2 shrink-0 self-center rounded-full"
              style={{ background: row.color }}
            />
            {/* Single-series plots label the value with the axis name; a
                middle ellipsis keeps "… #1" / "… #3" apart. */}
            {fit.labelChars > 0 && (
              <span className="text-ink-3">{middleEllipsis(row.label, fit.labelChars)}</span>
            )}
            <span className="inline-block min-w-[8ch] text-ink tabular-nums">{row.value}</span>
          </span>
        ))}
        {more > 0 && <span className="shrink-0 text-ink-3">{more} more</span>}
      </>
    );
  } else {
    const line = plotHints({
      mode: view.mode,
      isPolar,
      isHeatmap: data.type === "heatmap",
      picks,
      measuring: !!view.measure && !view.measure.b,
    });
    leftText = [line.note, ...line.hints.map((h) => `${h.gesture}: ${h.action}`)].filter(Boolean).join(". ");
    left = <GestureHints note={line.note} hints={line.hints} width={leftWidth} />;
  }

  return (
    <div
      data-export-hide=""
      className="flex h-8 shrink-0 items-center gap-4 border-t border-rule bg-sunken px-3 font-mono text-label"
    >
      <div
        ref={leftRef}
        className="flex min-w-0 flex-1 items-center gap-4 overflow-hidden whitespace-nowrap"
        title={leftText}
        aria-live="off"
      >
        {left}
      </div>

      <div className="flex shrink-0 items-center gap-3 whitespace-nowrap text-ink-2">
        <span
          className={cn("tabular-nums", zoom > 1.0001 ? "text-ink" : "text-ink-3")}
          title="Zoom level"
          data-tip="How far the view is zoomed in. 1.0× shows the whole plot."
        >
          {fmtZoom(zoom)}
        </span>
        {pins > 0 && (
          <span className="inline-flex items-center gap-1">
            <span
              className="tabular-nums"
              data-tip="Values pinned to the plot by clicking in Probe mode. Right-click a pin to remove it."
            >
              {pins} {pins === 1 ? "pin" : "pins"}
            </span>
            <button
              type="button"
              className="ui-icon-btn h-5 w-5"
              aria-label="Clear pins and measurement"
              title="Clear pins and measurement"
              data-tip="Remove every pinned value and the measurement line from this plot."
              data-tip-keys="Esc"
              onClick={() => dispatch({ type: "CLEAR" })}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </span>
        )}
        {measure && (
          <span
            className="tabular-nums text-ink"
            title="Measurement"
            data-tip="The length of the line drawn with Measure and the change in value from one end to the other."
            data-tip-keys="Esc"
          >
            {measure}
          </span>
        )}
        {segment && csvNote && (
          <span className="font-sans text-ink-3" role="status">
            {csvNote}
          </span>
        )}
        {segment && (
          <span className="inline-flex items-center gap-1 font-sans">
            <button
              type="button"
              className="ui-btn ui-btn-ghost h-6 gap-1 px-2 text-label"
              disabled={csvBusy}
              data-tip={
                onSegmentCsv
                  ? "Download every field quantity along the line as CSV, computed exactly by the model at each point."
                  : `Download the map's values along the line as CSV, at ${SEGMENT_SAMPLES} evenly spaced points.`
              }
              onClick={async () => {
                const fromMap = () =>
                  downloadCsv(
                    segmentToCsv(data, { ...segment, samples: SEGMENT_SAMPLES }),
                    `${slug(exportName || data.title || "plot")}-line.csv`,
                  );
                if (!onSegmentCsv) {
                  fromMap();
                  return;
                }
                setCsvBusy(true);
                setCsvNote(null);
                try {
                  await onSegmentCsv(segment);
                } catch {
                  fromMap();
                  setCsvNote("Exact values unavailable: exported from the map");
                } finally {
                  setCsvBusy(false);
                }
              }}
            >
              {csvBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <FileDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              CSV
            </button>
            {onSegmentProfile && (
              <button
                type="button"
                className="ui-btn ui-btn-ghost h-6 gap-1 px-2 text-label"
                data-tip="Add the values along this line as a new profile plot, to see how the field changes from one end to the other."
                onClick={() => onSegmentProfile(segment)}
              >
                <Spline className="h-3.5 w-3.5" aria-hidden="true" />
                Profile
              </button>
            )}
          </span>
        )}
      </div>
    </div>
  );
}
