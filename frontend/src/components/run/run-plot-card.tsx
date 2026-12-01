/**
 * One plot card. Serves the run's own plots, the derived
 * views, the batch summary charts and the batch per-item gallery.
 *
 *   ┌───────────────────────────────────────────────────────────────┐
 *   │ |B| field magnitude            Analyse ▾  Polar|Linear  Export ▾  ⧉ │
 *   │ z = 1.375 m (p_c/2); 209 × 720 Mesh                             │
 *   ├───────────────────────────────────────────────────────────────┤
 *   │ view bar, plot, readout strip                      (D3Plot)    │
 *   └───────────────────────────────────────────────────────────────┘
 *
 * The header never wraps and nothing covers the title: the title truncates
 * (full text in its tooltip) while the controls keep their size; below
 * ~520 px of card width Analyse and Export collapse to icon buttons.
 *
 * Inside another card (the route explorer) the card drops its own frame
 * (`variant="flush"`), and a short profile strip uses a one-line header with
 * icon-only menus (`density="compact"`).
 *
 * Analyse ▾ hands the chosen tool to the caller (`onAnalyse`), which opens the
 * Analyse dialog; a derived view's card offers Edit and Remove instead. On a
 * stored cross-section map (`exactLine`) it also offers Values at points, the
 * model evaluated exactly at listed points or at the map's pins.
 *
 * Local state only: Polar vs Linear for a polar-capable plot, the overlay used
 * when a pop-up window is blocked, and whether the figure editor is open.
 *
 * Export offers the image as shown, the data, and a figure for a report or a
 * paper (`FigureEditor`): it starts from the plot's current view — its zoom,
 * colours and scales — and, given `figure`, can recompute the plot with a
 * changed model.
 *
 * In basic mode the card keeps to viewing and saving: no Analyse menu, no
 * Polar | Linear switch, no pop-out, no figure editor, and the plot's view bar
 * shows its basic tools.
 */

import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Crosshair,
  Download,
  FileDown,
  Filter,
  GitCompare,
  ImageDown,
  Pencil,
  ScanSearch,
  Scissors,
  SlidersHorizontal,
  SquareArrowOutUpRight,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { D3Plot, type D3PlotProps, type PlotData } from "@/components/D3Plot";
import type { Pin, ViewState } from "@/components/plot/types";
import { FigureEditor, type FigureSource } from "@/components/plot/figure/figure-editor";
import { ValuesAtPointsDialog } from "@/components/run/values-at-points-dialog";
import { Menu, type MenuItemDef } from "@/components/ui/menu";
import { useElementWidth } from "@/components/plot/use-element-width";
import { PlotPopoutOverlay } from "@/components/plot/popout/plot-popout-view";
import {
  csvFilename,
  downloadCsv,
  heatmapGrid,
  isPolarCapable,
  plotToCsv,
  toLinear,
  toPolar,
} from "@/lib/plot-ops";
import { downloadPlotPng, plotFileBase } from "@/lib/plot-export";
import { openPlotPopout, type PlotPopoutPayload } from "@/lib/plot-popout";
import { exactLineCsv, type ExactLineSource } from "@/lib/runs";
import { plotPhrase } from "@/lib/text-case";
import { convertPlotUnits } from "@/lib/unit-prefs";
import { useAdvanced } from "@/lib/project-mode";

/* ── Card ── */

export type PlotPanelId = "slice" | "threshold" | "compare";

export interface PlotCardTools {
  slice?: boolean;
  threshold?: boolean;
  compare?: boolean;
}

const PANELS: { id: PlotPanelId; label: string; icon: MenuItemDef["icon"]; tip: string }[] = [
  {
    id: "slice",
    label: "Slice along a line…",
    icon: Scissors,
    tip: "Draw the values along a line, a ray or a circle through this map as a new derived view.",
  },
  {
    id: "threshold",
    label: "Threshold…",
    icon: Filter,
    tip: "Show where the map is above or below a level, with the share of the area that passes.",
  },
  {
    id: "compare",
    label: "Compare with another run…",
    icon: GitCompare,
    tip: "Overlay, subtract or place side by side the same plot from another run.",
  },
];

/**
 * Header widths (px) used to decide when Analyse and Export collapse to icon
 * buttons — for a plain run card the switch lands at ~520 px.
 */
const HEADER_W = { chrome: 44, popout: 30, export: 86, analyse: 96, polar: 120, remove: 30 };
/** The least room the title keeps before the menus give way… */
const TITLE_MIN = 260;
/** …and the most a long title can claim from them. */
const TITLE_MAX = 420;
/** A side-by-side card stacks its two plots below this width. */
const SIDE_BY_SIDE_MIN = 880;

export interface RunPlotCardProps {
  plotKey: string;
  plot: PlotData;
  /** Second plot drawn beside the first (compare, side by side). */
  secondary?: PlotData | null;
  /** Used for the download filenames and the pop-out window title. */
  runName: string;
  /** Plot surface height in px; omitted, it follows the card width. */
  height?: number;
  /**
   * The whole card's height. Header, plot and footer share it — the plot takes
   * what is left — so cards given the same height line up in a row. Ignored
   * for a comparison whose two plots stack (it needs room for both).
   */
  cardHeight?: number;
  /** Extra classes for the card's outer box (e.g. to span a grid's columns). */
  className?: string;
  /** Recipe chip on the subtitle line (derived views). */
  chip?: ReactNode;
  /** Footer line under the plot (threshold stats, notes). */
  footer?: ReactNode;
  /** Which Analyse tools to offer. Derived cards pass nothing. */
  tools?: PlotCardTools;
  /** Opens the Analyse dialog on this plot with the chosen tool. */
  onAnalyse?: (tool: PlotPanelId) => void;
  /** Shows an Edit icon (derived views). */
  onEdit?: () => void;
  /** Shows a Remove icon (derived views). */
  onRemove?: () => void;
  /** A line drawn on the map with Measure becomes a profile card. */
  onSegmentProfile?: (segment: { x0: number; y0: number; x1: number; y1: number }) => void;
  /**
   * A stored HVAC/DC cross-section run: a line drawn on the map exports the
   * model's exact values along it, here and in the pop-out.
   */
  exactLine?: ExactLineSource | null;
  /** Passed to the plot: a cursor and click-to-choose (the route explorer), its bars. */
  plotProps?: Pick<D3PlotProps, "cursorX" | "markX" | "onPick" | "preserveView" | "toolbar" | "readout" | "tools">;
  /** `flush`: no frame of its own, for a card drawn inside another card. */
  variant?: "card" | "flush";
  /** `compact`: a one-line header with icon-only menus, the subtitle in the title's tooltip. */
  density?: "regular" | "compact";
  /**
   * The run a stored plot came from: its figure can then be recomputed with a
   * changed model. Without it the figure editor still offers everything else.
   */
  figure?: FigureSource | null;
}

/** Split two " · "-separated titles into their shared head and the two tails. */
function splitCommonTitle(
  a: string,
  b: string,
  runName: string,
): { common: string; a: string; b: string } {
  // Derived side-by-side cards are titled "<plot> · <run name>": split on the
  // run name itself, which may contain " · " of its own.
  const suffix = ` · ${runName}`;
  if (runName && a.endsWith(suffix)) {
    const head = a.slice(0, -suffix.length);
    if (b.startsWith(`${head} · `)) return { common: head, a: runName, b: b.slice(head.length + 3) };
  }
  const sa = (a || "").split(" · ");
  const sb = (b || "").split(" · ");
  let n = 0;
  while (n < sa.length - 1 && n < sb.length - 1 && sa[n] === sb[n]) n++;
  if (n === 0) return { common: "", a, b };
  return {
    common: sa.slice(0, n).join(" · "),
    a: sa.slice(n).join(" · "),
    b: sb.slice(n).join(" · "),
  };
}

/** Subtitle line: the backend's own subtitle, plus the grid size of a grid heatmap. */
function subtitleOf(plot: PlotData): string {
  const parts: string[] = [];
  if (plot.subtitle) parts.push(plot.subtitle);
  const grid = plot.type === "heatmap" ? heatmapGrid(plot) : null;
  if (grid) parts.push(`Grid ${grid.ncols} × ${grid.nrows}`);
  return parts.join("; ");
}

export function RunPlotCard({
  plotKey,
  plot,
  secondary = null,
  runName,
  height,
  cardHeight,
  className,
  chip,
  footer,
  tools,
  onAnalyse,
  onEdit,
  onRemove,
  onSegmentProfile,
  exactLine = null,
  plotProps,
  variant = "card",
  density = "regular",
  figure = null,
}: RunPlotCardProps) {
  const [cardRef, cardWidth] = useElementWidth();
  const hostRef = useRef<HTMLDivElement>(null);
  const advanced = useAdvanced();
  const plotTools = plotProps?.tools ?? (advanced ? "full" : "basic");

  const [overlay, setOverlay] = useState<PlotPopoutPayload | null>(null);
  const polarCapable = !secondary && isPolarCapable(plot);
  /* Polar by default only for plots the backend marked polar. */
  const [polar, setPolar] = useState(plot.type === "polar");

  const shown = useMemo(() => {
    if (!polarCapable) return plot;
    return polar ? toPolar(plot) : toLinear(plot);
  }, [plot, polar, polarCapable]);
  /* The figure editor starts from what the plot shows now. */
  const viewRef = useRef<ViewState | null>(null);
  const [editing, setEditing] = useState(false);
  /* Values at points: a stored cross-section map, evaluated exactly at listed points (its pins, say). */
  const valuesAtPoints = advanced && !!exactLine && !secondary && plot.type === "heatmap";
  const polarSwitch = advanced && polarCapable;
  const [pointsPins, setPointsPins] = useState<Pin[] | null>(null);

  // A side-by-side pair shares its leading title segments ("|B| · run A" /
  // "|B| · run B"): the shared part becomes the card title and each half is
  // captioned with what differs, so neither caption is cut to the same text.
  const pair = secondary ? splitCommonTitle(shown.title, secondary.title, runName) : null;
  const title = plotPhrase(shown, (pair?.common || shown.title) || plotKey);
  const subtitle = plotPhrase(shown, subtitleOf(shown));
  const captions = pair ? [pair.a, pair.b] : undefined;

  // Collapse Analyse / Export to icons when the header controls would leave the
  // title less than ~260 px: about 520 px for a plain run card,
  // later for a card that also carries Polar | Linear, sooner for a derived
  // card that has no Analyse menu.
  const offered = advanced ? PANELS.filter((p) => tools?.[p.id] && onAnalyse) : [];
  const hasAnalyse = offered.length > 0 || valuesAtPoints;
  const controlsW =
    (advanced ? HEADER_W.popout : 0) +
    HEADER_W.export +
    (hasAnalyse ? HEADER_W.analyse : 0) +
    (polarSwitch ? HEADER_W.polar : 0) +
    (onRemove ? HEADER_W.remove : 0) +
    (onEdit ? HEADER_W.remove : 0);
  // A long title (a derived view's) is worth more than the menu labels: give
  // it up to TITLE_MAX before keeping the words "Analyse" / "Export".
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [titleW, setTitleW] = useState(0);
  useLayoutEffect(() => {
    const el = titleRef.current;
    if (el) setTitleW(el.scrollWidth);
  }, [title, cardWidth]);
  const titleNeed = Math.max(TITLE_MIN, Math.min(titleW + 8, TITLE_MAX));
  const compact = density === "compact";
  const narrow = compact || (cardWidth > 0 && cardWidth < HEADER_W.chrome + titleNeed + controlsW);

  const exportPng = () => {
    downloadPlotPng(hostRef.current, plotFileBase(runName, plotKey), {
      title,
      subtitle: [subtitle, runName].filter(Boolean).join("; "),
      captions,
    }).catch((e: unknown) => console.warn("PNG export failed", e));
  };
  const exportCsv = () => downloadCsv(plotToCsv(convertPlotUnits(shown)), csvFilename(runName, plotKey));

  const popOut = () => {
    const payload: PlotPopoutPayload = {
      plot: shown,
      secondary,
      title,
      subtitle,
      captions,
      runName,
      plotKey,
      exactLine,
    };
    if (openPlotPopout(payload) === "blocked") setOverlay(payload);
  };

  const sideBySide = secondary !== null && cardWidth >= SIDE_BY_SIDE_MIN;
  const fixed = !!cardHeight && (secondary === null || sideBySide);

  return (
    <div className={cn("min-w-0", className)}>
      <div
        ref={cardRef}
        className={cn("min-w-0 overflow-hidden", variant === "card" && "ui-card", fixed && "flex flex-col")}
        style={fixed ? { height: cardHeight } : undefined}
      >
        {/* ── Header ── */}
        <div
          className={cn(
            "flex shrink-0 items-center gap-3 px-4",
            compact ? "min-h-[44px] py-1.5" : "min-h-[60px] py-3",
          )}
        >
          <div className="min-w-0 flex-1">
            <h3
              ref={titleRef}
              className={cn(compact ? "ui-label truncate" : "ui-heading")}
              title={compact && subtitle ? `${title} — ${subtitle}` : title}
            >
              {title}
            </h3>
            {!compact && (chip || subtitle) && (
              <div className="mt-0.5 flex min-w-0 items-center gap-2">
                {chip}
                {subtitle && (
                  <p className="ui-meta min-w-0 truncate" title={subtitle}>
                    {subtitle}
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1" data-tour="plot-actions">
            {hasAnalyse && (
              <Menu
                label="Analyse"
                icon={ScanSearch}
                iconOnly={narrow}
                tip="Make a derived view from this plot: a slice, a threshold or a comparison with another run."
                items={[
                  ...offered.map((p) => ({
                    label: p.label,
                    icon: p.icon,
                    tip: p.tip,
                    onSelect: () => onAnalyse?.(p.id),
                  })),
                  ...(valuesAtPoints
                    ? [
                        {
                          label: "Values at points…",
                          icon: Crosshair,
                          tip: "Compute the exact values at points you list or pin on the map, to copy or save as CSV.",
                          onSelect: () => setPointsPins(viewRef.current?.pins ?? []),
                        },
                      ]
                    : []),
                ]}
              />
            )}
            {polarSwitch && (
              <div className="ui-segmented mx-1" role="group" aria-label="Axis type">
                <button
                  type="button"
                  className="ui-segment"
                  aria-pressed={polar}
                  data-tip="Draw the profile round a circle, so each angle reads as a direction around the cable."
                  onClick={() => setPolar(true)}
                >
                  Polar
                </button>
                <button
                  type="button"
                  className="ui-segment"
                  aria-pressed={!polar}
                  data-tip="Draw the angle θ along a straight x axis, which makes small ripples easier to read."
                  onClick={() => setPolar(false)}
                >
                  Linear
                </button>
              </div>
            )}
            <Menu
              label="Export"
              icon={Download}
              iconOnly={narrow}
              tip={
                advanced
                  ? "Save this plot as an image or its data as a table, or make a figure for a report."
                  : "Save this plot as an image or its data as a table."
              }
              items={[
                {
                  label: "Image (PNG)",
                  icon: ImageDown,
                  tip: "Save the plot as it looks now, at the current zoom, as a PNG image.",
                  onSelect: exportPng,
                },
                {
                  label: "Data (CSV)",
                  icon: FileDown,
                  tip: "Save the plot's numbers as a CSV table for a spreadsheet or script.",
                  onSelect: exportCsv,
                },
                ...(secondary || !advanced
                  ? []
                  : [
                      {
                        label: "Figure for a report or paper…",
                        icon: SlidersHorizontal,
                        tip: "Open the figure editor to set the size, fonts, axes and colours of a print-ready image.",
                        onSelect: () => setEditing(true),
                      },
                    ]),
              ]}
            />
            {advanced && (
              <button
                type="button"
                className="ui-icon-btn"
                aria-label="Pop out"
                title="Pop out"
                data-tip="Open this plot in its own window, which you can resize or move to another screen."
                onClick={popOut}
              >
                <SquareArrowOutUpRight className="h-4 w-4" />
              </button>
            )}
            {onEdit && (
              <button
                type="button"
                className="ui-icon-btn"
                aria-label="Edit view"
                title="Edit view"
                data-tip="Change this derived view's settings in the Analyse dialog."
                onClick={onEdit}
              >
                <Pencil className="h-4 w-4" />
              </button>
            )}
            {onRemove && (
              <button
                type="button"
                className="ui-icon-btn hover:bg-alert/10 hover:text-alert"
                aria-label="Remove view"
                title="Remove view"
                data-tip="Remove this derived view from the run. The run's own plots are not affected."
                onClick={onRemove}
              >
                <Trash2 className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* ── Plot(s) ── */}
        <div
          ref={hostRef}
          className={cn(
            fixed && "min-h-0 flex-1",
            fixed && !secondary && "flex flex-col",
            secondary && sideBySide && "grid grid-cols-2 divide-x divide-rule",
            secondary && !sideBySide && "divide-y divide-rule",
          )}
        >
          {secondary ? (
            [shown, secondary].map((p, i) => (
              <div key={i} className={cn("min-w-0", fixed && "flex min-h-0 flex-col")}>
                <p className="ui-label shrink-0 truncate border-t border-rule px-4 py-2" title={captions?.[i]}>
                  {captions?.[i]}
                </p>
                <D3Plot
                  data={p}
                  tools={plotTools}
                  height={fixed ? "fill" : height}
                  className={fixed ? "min-h-0 flex-1" : undefined}
                />
              </div>
            ))
          ) : (
            <D3Plot
              {...plotProps}
              tools={plotTools}
              data={shown}
              height={fixed ? "fill" : height}
              className={fixed ? "min-h-0 flex-1" : undefined}
              viewKey={figure && shown.type === "heatmap" ? `${figure.run.id}:${plotKey}` : undefined}
              onViewChange={(view) => {
                viewRef.current = view;
              }}
              onSegmentProfile={onSegmentProfile}
              onSegmentCsv={exactLine ? exactLineCsv(exactLine, plotFileBase(runName, plotKey)) : undefined}
              exportName={plotFileBase(runName, plotKey)}
            />
          )}
        </div>

        {footer && <div className="shrink-0 border-t border-rule px-4 py-2.5">{footer}</div>}
      </div>

      {overlay && <PlotPopoutOverlay payload={overlay} onClose={() => setOverlay(null)} />}

      {editing && advanced && (
        <FigureEditor
          open
          onClose={() => setEditing(false)}
          plot={shown}
          plotKey={plotKey}
          runName={runName}
          seed={viewRef.current ?? undefined}
          source={figure}
          transform={polarCapable ? (p) => (polar ? toPolar(p) : toLinear(p)) : undefined}
        />
      )}

      {pointsPins && exactLine && (
        <ValuesAtPointsDialog
          open
          onClose={() => setPointsPins(null)}
          source={exactLine}
          plotTitle={title}
          plotKey={plotKey}
          runName={runName}
          pins={pointsPins}
        />
      )}
    </div>
  );
}
