/**
 * Two points of a route compared, in a pop-up.
 *
 * For each quantity the explorer offers, the plots it draws at a point — the
 * cross-section and the profile across the cable at the level being explored.
 * The cross-sections at A and at B sit side by side, with their difference
 * A − B centred below at the same size; the two profiles share one plot,
 * beside their difference. A plot that is the same at both points is not shown: the
 * cable's own field, for one, does not change along a route. Above them, the
 * conditions at each point and their differences. Both points are drawn in
 * one window on one mesh, so the difference of two maps is taken node by node.
 */

import { useMemo, useState } from "react";
import type { PlotData } from "@/components/D3Plot";
import { TOKENS } from "@/components/plot/theme";
import { RunPlotCard } from "@/components/run/run-plot-card";
import { ModalShell } from "@/components/ui/modal-shell";
import { fmtNum } from "@/lib/plot-ops";
import {
  compareMaps,
  compareProfiles,
  compareWindow,
  conditionRows,
  conditionRowsIn,
  differenceRange,
  pointSummary,
  sharedRange,
  windowWeights,
  type Compared,
} from "@/lib/route-compare";
import { sheetSamples } from "@/lib/route-closeup-geometry";
import { sectionWindow, type Level } from "@/lib/route-explorer-plan";
import { prepareFrame, routeAt, sectionField, type Conductor, type RouteQuantity } from "@/lib/route-field";
import type { RouteExplorerInfo, RoutePoint } from "@/types/runs";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";

/** Each quantity as the corridor maps draw it. */
const STYLE: Record<RouteQuantity, { label: string; zlabel: string; colorscale: string; signed: boolean }> = {
  angle: { label: "Direction change", zlabel: "Angle (°)", colorscale: "RdYlBu_r", signed: false },
  strength: { label: "Field strength", zlabel: "log₁₀(|B_total| / |B_earth|)", colorscale: "RdBu_r", signed: true },
  deviation: { label: "Compass deviation", zlabel: "Deviation (°)", colorscale: "RdBu_r", signed: true },
  cable: { label: "Cable field", zlabel: "|B| (nT)", colorscale: "magma", signed: false },
  anomaly: { label: "Scalar anomaly", zlabel: "ΔF (nT)", colorscale: "RdBu_r", signed: true },
};
const ORDER: RouteQuantity[] = ["angle", "strength", "deviation", "cable", "anomaly"];

/** What each quantity tab shows. */
const TAB_TIPS: Record<RouteQuantity, string> = {
  angle: "Show how far the cable turns the field's direction from the Earth's own, at A, at B and the difference.",
  strength: "Show how much stronger or weaker the total field is than the Earth's alone, at A, at B and the difference.",
  deviation: "Show how far a compass needle is turned by the cable, at A, at B and the difference.",
  cable: "Show the cable's own field without the Earth's, at A, at B and the difference.",
  anomaly: "Show the change in total field strength the cable causes, at A, at B and the difference.",
};

/** "Angle (°)" → "Angle, A − B (°)": the label of a difference of two maps or profiles. */
function differenceLabel(zlabel: string): string {
  const m = /^(.*\S)\s+\(([^()|\s]+)\)$/.exec(zlabel);
  return m ? `${m[1]}, A − B (${m[2]})` : `${zlabel}, A − B`;
}

interface ComparePlot {
  key: string;
  plot: PlotData;
  /** On a row of its own, centred under the two above at their size. */
  centred?: boolean;
}

/** The profiles' card height: one for both, so the plot with a legend lines up with the one without. */
const PROFILE_CARD = 480;

export interface RouteCompareProps {
  open: boolean;
  onClose: () => void;
  runName: string;
  explorer: RouteExplorerInfo;
  points: RoutePoint[];
  /** The two points, metres along the route. */
  aM: number;
  bM: number;
  /** The level the explorer is showing; switchable here. */
  level: Level;
}

interface Kind {
  id: "map" | "profile";
  title: string;
  compared: Compared<(number | null)[][]> | Compared<(number | null)[]>;
}

interface QuantityResult {
  quantity: RouteQuantity;
  kinds: Kind[];
  differs: boolean;
}

export function RouteCompare(props: RouteCompareProps) {
  if (!props.open) return null;
  return <RouteCompareDialog {...props} />;
}

function RouteCompareDialog({ open, onClose, runName, explorer, points, aM, bM, level: initialLevel }: RouteCompareProps) {
  const [level, setLevel] = useState<Level>(initialLevel);
  const atA = useMemo(() => routeAt(points, aM), [points, aM]);
  const atB = useMemo(() => routeAt(points, bM), [points, bM]);
  const layout = explorer.layout as Conductor[];
  const threshold = explorer.angle_threshold_deg ?? 1;
  const kmA = atA ? fmtNum(atA.distanceM / 1000, 5) : "—";
  const kmB = atB ? fmtNum(atB.distanceM / 1000, 5) : "—";

  const result = useMemo(() => {
    if (!atA || !atB) return null;
    const win = compareWindow(level, explorer, atA, atB);
    const field = sectionField(layout, explorer.current_A, win.window);
    const weights = windowWeights(field);
    const frameA = prepareFrame(atA.frame);
    const frameB = prepareFrame(atB.frame);
    const xs = sheetSamples(layout, win.window.x0, win.window.x1);
    const yOf = (h: number | null) => (win.level === "surface" && h !== null ? h : explorer.seabed_y_m);
    const quantities: QuantityResult[] = ORDER.map((quantity) => {
      const maps = compareMaps(field, frameA, frameB, quantity);
      const profiles = compareProfiles(
        layout,
        explorer.current_A,
        quantity,
        xs,
        { frame: frameA, y: yOf(atA.surfaceHeightM) },
        { frame: frameB, y: yOf(atB.surfaceHeightM) },
      );
      const kinds: Kind[] = [
        { id: "map" as const, title: "Cross-section", compared: maps },
        {
          id: "profile" as const,
          title: win.level === "surface" ? "Across the cable at the sea surface" : "Across the cable along the seabed",
          compared: profiles,
        },
      ].filter((k) => k.compared.differs);
      return { quantity, kinds, differs: kinds.length > 0 };
    });

    // The conditions at each point use the seabed and the sea-surface windows.
    const seabedWin = sectionWindow("seabed", explorer.seabed_half_width_m, explorer.seabed_y_m, null);
    const surfaceHalf = explorer.surface_half_width_m ?? explorer.seabed_half_width_m;
    const xsSeabed = sheetSamples(layout, seabedWin.x0, seabedWin.x1);
    const xsSurface = sheetSamples(layout, -surfaceHalf, surfaceHalf);
    const rows = conditionRows(
      pointSummary(atA, explorer, frameA, xsSeabed, xsSurface),
      pointSummary(atB, explorer, frameB, xsSeabed, xsSurface),
      threshold,
    );
    return { win, field, weights, xs, quantities, rows };
  }, [atA, atB, level, explorer, layout, threshold]);

  const prefs = useUnitPrefs();
  const conditions = useMemo(() => (result ? conditionRowsIn(result.rows, prefs) : []), [result, prefs]);
  const shown = result?.quantities.filter((q) => q.differs) ?? [];
  const same = result?.quantities.filter((q) => !q.differs) ?? [];
  const [picked, setPicked] = useState<RouteQuantity>("angle");
  const current = shown.find((q) => q.quantity === picked) ?? shown[0] ?? null;
  const hasSurface = !!explorer.has_depth;

  /* ── Plots ── */
  const plotsFor = (q: QuantityResult, kind: Kind): ComparePlot[] => {
    if (!result) return [];
    const style = STYLE[q.quantity];
    const { win, field, weights, xs } = result;
    const w = win.window;
    const titleA = `A at ${kmA} km`;
    const titleB = `B at ${kmB} km`;
    const titleDiff = "Difference A − B";
    const subtitle = `${style.label.toLowerCase()}, ${kind.title.toLowerCase()}`;
    if (kind.id === "map") {
      const c = kind.compared as Compared<(number | null)[][]>;
      const { mesh } = field;
      const shapes: NonNullable<PlotData["shapes"]> = layout.map(([cx, cy, , r]) => ({ type: "circle", cx, cy, r }));
      shapes.push({ type: "hline", y: explorer.seabed_y_m, label: "Seabed" });
      const base = {
        type: "heatmap" as const,
        xlabel: "x (m)",
        ylabel: "y (m)",
        mesh: "polar" as const,
        polar_mesh: { center: [mesh.cx, mesh.cy] as [number, number], r: mesh.r, theta: mesh.thetaDeg },
        x: [w.x0, w.x1],
        y: [w.y0, w.y1],
      };
      const [lo, hi] = sharedRange(c.a, c.b, style.signed, weights);
      const isoline = (z: (number | null)[][]) =>
        q.quantity === "angle"
          ? { isolines: [{ z, level: threshold, label: `${threshold}° direction change` }] }
          : q.quantity === "deviation"
            ? {
                isolines: [
                  {
                    z: z.map((row) => row.map((v) => (v === null ? null : Math.abs(v)))),
                    level: threshold,
                    label: `±${threshold}° compass deviation`,
                  },
                ],
              }
            : {};
      const surfaceLine = (h: number | null) =>
        win.level === "surface" && h !== null ? [{ type: "hline" as const, y: h, label: "Sea surface" }] : [];
      const range = differenceRange(c.diff, weights);
      return [
        {
          key: `${q.quantity}_map_a`,
          plot: {
            ...base,
            title: titleA,
            subtitle,
            z: c.a,
            zlabel: style.zlabel,
            colorscale: style.colorscale,
            zmin: lo,
            zmax: hi,
            shapes: [...shapes, ...surfaceLine(atA?.surfaceHeightM ?? null)],
            ...isoline(c.a),
          },
        },
        {
          key: `${q.quantity}_map_b`,
          plot: {
            ...base,
            title: titleB,
            subtitle,
            z: c.b,
            zlabel: style.zlabel,
            colorscale: style.colorscale,
            zmin: lo,
            zmax: hi,
            shapes: [...shapes, ...surfaceLine(atB?.surfaceHeightM ?? null)],
            ...isoline(c.b),
          },
        },
        {
          key: `${q.quantity}_map_diff`,
          centred: true,
          plot: {
            ...base,
            title: titleDiff,
            subtitle,
            z: c.diff,
            zlabel: differenceLabel(style.zlabel),
            colorscale: "RdBu_r",
            zmin: -range,
            zmax: range,
            shapes,
          },
        },
      ];
    }
    // The two profiles on one plot, so their curves compare directly.
    const c = kind.compared as Compared<(number | null)[]>;
    const profile = (title: string, ylabel: string, rest: Partial<PlotData>): PlotData => ({
      type: "line",
      title,
      subtitle,
      xlabel: "Across the cable (m)",
      ylabel,
      ...rest,
    });
    return [
      {
        key: `${q.quantity}_profile_ab`,
        plot: profile("At A and at B", style.zlabel, {
          type: "multi_line",
          series: [
            { x: xs, y: c.a, label: `A at ${kmA} km`, color: TOKENS.info },
            { x: xs, y: c.b, label: `B at ${kmB} km`, color: TOKENS.caution },
          ],
        }),
      },
      {
        key: `${q.quantity}_profile_diff`,
        plot: profile(titleDiff, differenceLabel(style.zlabel), { x: xs, y: c.diff, color: TOKENS.ink2 }),
      },
    ];
  };

  const fileName = `${runName} A ${kmA} km vs B ${kmB} km`;

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title={`Compare A at ${kmA} km with B at ${kmB} km`}
      description="The plots at each point and their difference A − B. Plots that are the same at both points are left out."
      size="lg"
      className="h-[94vh] max-h-[94vh] max-w-[min(1440px,96vw)]"
    >
      {!result ? (
        <p className="ui-help">These points are not on the route.</p>
      ) : (
        <div className="min-w-0 space-y-5">
          {/* Level */}
          <div className="flex min-w-0 items-center gap-3">
            <div role="group" aria-label="Level" className="ui-segmented h-8 shrink-0">
              {(
                [
                  ["seabed", "Seabed"],
                  ["surface", "Sea surface"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={level === value}
                  disabled={value === "surface" && !hasSurface}
                  title={label}
                  data-tip={
                    value === "surface"
                      ? hasSurface
                        ? "Compare the two points at the sea surface above the cable, where a vessel's compass is."
                        : "Needs a water depth, from bathymetry or a fixed depth. Compares the points at the sea surface."
                      : "Compare the two points on the seabed across the cable."
                  }
                  className="ui-segment h-full"
                  onClick={() => setLevel(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            {result.win.note && (
              <p className="ui-meta min-w-0 truncate" title={result.win.note}>
                {result.win.note}
              </p>
            )}
          </div>

          {/* Conditions */}
          <section aria-label="Conditions at the two points" className="ui-card min-w-0 overflow-hidden">
            <table className="w-full table-fixed text-body">
              <colgroup>
                <col className="w-[44%]" />
                <col />
                <col />
                <col />
              </colgroup>
              <thead>
                <tr className="border-b border-rule text-left">
                  <th
                    className="px-4 py-2 font-normal text-ink-3"
                    data-tip="The conditions that set the field at each point: depth, heading, slope and the Earth's field."
                  >
                    At each point
                  </th>
                  <th
                    className="px-4 py-2 text-right font-normal text-ink-3"
                    data-tip="Values at A, the point you pinned."
                  >
                    A
                  </th>
                  <th
                    className="px-4 py-2 text-right font-normal text-ink-3"
                    data-tip="Values at B, the point chosen in the explorer."
                  >
                    B
                  </th>
                  <th
                    className="px-4 py-2 text-right font-normal text-ink-3"
                    data-tip="The value at A minus the value at B. Bearings differ the short way round."
                  >
                    A − B
                  </th>
                </tr>
              </thead>
              <tbody>
                {conditions.map((row) => (
                  <tr key={row.label} className="border-b border-rule last:border-0">
                    <td className="truncate px-4 py-1.5 text-ink-2" title={row.label}>
                      {row.label}
                    </td>
                    {[row.a, row.b, row.diff].map((v, i) => (
                      <td key={i} className="ui-num px-4 py-1.5 text-right text-ink">
                        {v === null ? "—" : `${i === 2 && v > 0 ? "+" : ""}${fmtNum(v, 5)} ${row.unit}`}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {/* Quantities that differ */}
          {shown.length > 0 && current ? (
            <section aria-label="Plots at the two points" className="min-w-0 space-y-4">
              <div role="tablist" aria-label="Quantity" className="ui-tabs">
                {shown.map((q) => (
                  <button
                    key={q.quantity}
                    type="button"
                    role="tab"
                    aria-selected={current.quantity === q.quantity}
                    className="ui-tab"
                    data-tip={TAB_TIPS[q.quantity]}
                    onClick={() => setPicked(q.quantity)}
                  >
                    {STYLE[q.quantity].label}
                  </button>
                ))}
              </div>
              {current.kinds.map((kind) => (
                <div key={kind.id} className="min-w-0 space-y-2">
                  <h3 className="ui-label" title={kind.title}>
                    {kind.title}
                  </h3>
                  <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
                    {plotsFor(current, kind).map(({ key, plot, centred }) => (
                      <RunPlotCard
                        key={`${level}/${key}`}
                        plotKey={key}
                        plot={plot}
                        runName={fileName}
                        cardHeight={kind.id === "profile" ? PROFILE_CARD : undefined}
                        className={centred ? "md:col-span-2 md:w-[calc(50%_-_0.5rem)] md:justify-self-center" : undefined}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </section>
          ) : (
            <p className="ui-help">Every plot is the same at both points.</p>
          )}

          {same.length > 0 && (
            <p className="ui-help">
              The same at both points, so not shown:{" "}
              {same.map((q) => STYLE[q.quantity].label.toLowerCase()).join(", ")}
              {same.some((q) => q.quantity === "cable")
                ? " — the cable's own field does not depend on where along the route it is."
                : "."}
            </p>
          )}
        </div>
      )}
    </ModalShell>
  );
}

