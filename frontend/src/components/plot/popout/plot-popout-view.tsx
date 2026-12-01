/**
 * The body of a popped-out plot: a full-window layout
 * with a header (title, subtitle, Polar | Linear when the plot is capable,
 * Export ▾), then the plot itself at `height="fill"` — view bar, plot and
 * readout strip — re-rendering on every resize.
 *
 * Used twice: by the pop-out window (`plot-popout-page.tsx`) and, when the
 * browser blocks `window.open`, by the in-app full-screen overlay
 * (`PlotPopoutOverlay` below), so the action never silently does nothing.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, FileDown, ImageDown, X } from "lucide-react";
import { D3Plot } from "@/components/D3Plot";
import { exactLineCsv } from "@/lib/runs";
import { Menu } from "@/components/ui/menu";
import { cn } from "@/lib/utils";
import { csvFilename, downloadCsv, isPolarCapable, plotToCsv, toLinear, toPolar } from "@/lib/plot-ops";
import { downloadPlotPng, plotFileBase } from "@/lib/plot-export";
import type { PlotPopoutPayload } from "@/lib/plot-popout";
import { convertPlotUnits } from "@/lib/unit-prefs";

export function PlotPopoutView({
  payload,
  onClose,
}: {
  payload: PlotPopoutPayload;
  /** Present in the in-app overlay: draws a close button. */
  onClose?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const polarCapable = !payload.secondary && isPolarCapable(payload.plot);
  const [polar, setPolar] = useState(payload.plot.type === "polar");

  const shown = useMemo(() => {
    if (!polarCapable) return payload.plot;
    return polar ? toPolar(payload.plot) : toLinear(payload.plot);
  }, [payload.plot, polar, polarCapable]);

  const title = payload.title || shown.title || payload.plotKey;
  const meta = [payload.subtitle, payload.runName].filter(Boolean).join("; ");
  const plots = payload.secondary ? [shown, payload.secondary] : [shown];
  const captions = payload.secondary
    ? (payload.captions ?? [shown.title, payload.secondary.title])
    : [];

  const exportPng = () => {
    downloadPlotPng(hostRef.current, plotFileBase(payload.runName, payload.plotKey), {
      title,
      subtitle: meta,
      captions,
    }).catch((e: unknown) => console.warn("PNG export failed", e));
  };
  const exportCsv = () =>
    downloadCsv(plotToCsv(convertPlotUnits(shown)), csvFilename(payload.runName, payload.plotKey));

  return (
    <div className="flex h-full min-h-0 flex-col bg-abyss text-ink">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-rule bg-panel px-4">
        <div className="min-w-0 flex-1">
          <h1 className="ui-heading" title={title}>
            {title}
          </h1>
          {meta && (
            <p className="ui-meta truncate" title={meta}>
              {meta}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {polarCapable && (
            <div className="ui-segmented" role="group" aria-label="Axis type">
              <button
                type="button"
                className="ui-segment"
                aria-pressed={polar}
                data-tip="Draw the profile around a circle, with the angle going round the plot."
                onClick={() => setPolar(true)}
              >
                Polar
              </button>
              <button
                type="button"
                className="ui-segment"
                aria-pressed={!polar}
                data-tip="Draw the same profile as an ordinary line plot against angle."
                onClick={() => setPolar(false)}
              >
                Linear
              </button>
            </div>
          )}
          <Menu
            label="Export"
            icon={Download}
            variant="secondary"
            tip="Save this plot as an image or its values as a spreadsheet file."
            items={[
              {
                label: "Image (PNG)",
                icon: ImageDown,
                onSelect: exportPng,
                tip: "Save the plot as it looks now, including pins and the measurement, as a PNG image.",
              },
              {
                label: "Data (CSV)",
                icon: FileDown,
                onSelect: exportCsv,
                tip: "Save the plotted values as a CSV file you can open in a spreadsheet.",
              },
            ]}
          />
          {onClose && (
            <button
              type="button"
              className="ui-icon-btn h-8 w-8"
              aria-label="Close"
              title="Close"
              data-tip="Close the enlarged plot and go back to where you were."
              data-tip-keys="Esc"
              onClick={onClose}
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </header>

      <main className="min-h-0 flex-1 p-3">
        <div
          ref={hostRef}
          className={cn(
            "ui-card grid h-full min-h-0 overflow-hidden",
            plots.length > 1 ? "grid-cols-2 divide-x divide-rule" : "grid-cols-1",
          )}
        >
          {plots.map((plot, i) => (
            <div key={i} className="flex min-h-0 min-w-0 flex-col">
              {captions[i] && (
                <p className="ui-label shrink-0 px-4 py-2" title={captions[i]}>
                  {captions[i]}
                </p>
              )}
              <div className="min-h-0 flex-1">
                <D3Plot
                  data={plot}
                  height="fill"
                  exportName={plotFileBase(payload.runName, payload.plotKey)}
                  onSegmentCsv={
                    payload.exactLine && i === 0
                      ? exactLineCsv(payload.exactLine, plotFileBase(payload.runName, payload.plotKey))
                      : undefined
                  }
                />
              </div>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}

/**
 * In-app fallback when the pop-up is blocked: the same view, full screen,
 * above everything. Escape closes it.
 */
export function PlotPopoutOverlay({
  payload,
  onClose,
}: {
  payload: PlotPopoutPayload;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Let an open menu or popover take Escape first.
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const target = e.target as Element | null;
      if (target?.closest("[role=dialog][aria-label='Colour scale'],[role=dialog][aria-label='Keyboard shortcuts']")) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={payload.title || payload.plotKey}
      className="fixed inset-0 z-[200] bg-abyss"
    >
      <PlotPopoutView payload={payload} onClose={onClose} />
    </div>,
    document.body,
  );
}
