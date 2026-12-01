/**
 * Tornado chart for a one-at-a-time (sensitivity) batch.
 *
 *   ┌──────────────────────────────────────────────────────────────┐
 *   │ Sensitivity of peak |B|                            Export ▾  │
 *   │ Each parameter at its low and high value, the rest at base   │
 *   ├──────────────────────────────────────────────────────────────┤
 *   │ ■ At the low value  ■ At the high value                      │
 *   │                    ┊ Base 6.667                              │
 *   │   Current     900 ▓▓▓▓▓▓▓▓▒▒▒▒▒▒▒▒ 1100                      │
 *   │   Cable radius 0.05   ▓▓▓▒▒▒ 0.07                            │
 *   │                ─┴────┴────┴────┴── Peak |B| (µT)             │
 *   ├──────────────────────────────────────────────────────────────┤
 *   │ table: low, high, metric at each, change, elasticity         │
 *   └──────────────────────────────────────────────────────────────┘
 *
 * One bar per parameter, from the metric with the parameter at its low value
 * to the metric at its high value, around the base run's value; the largest
 * swing is at the top. The plot engine has no bar chart, so the chart is a
 * small SVG drawn over a plain canvas — the same layering as `D3Plot`, which
 * is what lets `downloadPlotPng` export it. Colours are the design tokens as
 * hex (`TOKENS`), because an exported SVG cannot read Tailwind classes.
 */

import { useLayoutEffect, useMemo, useRef } from "react";
import * as d3 from "d3";
import { FileDown, ImageDown, Download } from "lucide-react";
import { Menu } from "@/components/ui/menu";
import { useElementWidth } from "@/components/plot/use-element-width";
import { FONT_MONO, FONT_SANS, TOKENS } from "@/components/plot/theme";
import { downloadPlotPng, plotFileBase } from "@/lib/plot-export";
import { csvFilename, downloadCsv } from "@/lib/plot-ops";
import { formatValue } from "@/lib/units";
import { tornadoCsv, type TornadoData, type TornadoRow } from "@/lib/sensitivity";
import { cn } from "@/lib/utils";

const LOW_COLOUR = TOKENS.ink3;
const HIGH_COLOUR = TOKENS.info;

const ROW_H = 32;
const BAR_H = 14;
const TOP = 28;
const BOTTOM = 46;
/** Room either side of the bars for the parameter values at their ends. */
const END_PAD = 64;
/** Approximate advance of one 12 px Plex Sans character. */
const SANS_ADVANCE = 6.6;

export interface RunBatchTornadoProps {
  data: TornadoData;
  metricLabel: string;
  metricUnit: string;
  /** Significant figures for metric values. */
  precision?: number;
  /** For the download filenames. */
  runName: string;
}

function fmt(value: number | null | undefined, precision = 4): string {
  return value === null || value === undefined ? "—" : formatValue(value, "", precision);
}

function fmtChange(value: number | null): string {
  if (value === null) return "—";
  const text = formatValue(value, "", 3);
  return `${value > 0 ? "+" : ""}${text} %`;
}

/** "Peak |B|" → "peak |B|" mid-sentence; a symbol ("B ellipticity") keeps its case. */
function inSentence(label: string): string {
  return /^[A-Z][a-z]+(\s|$)/.test(label) ? `${label.charAt(0).toLowerCase()}${label.slice(1)}` : label;
}

function clip(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `${text.slice(0, Math.max(1, maxChars - 1))}…`;
}

/** Bars, end labels and base line drawn into a `width` × `height` box. */
function TornadoSvg({
  rows,
  base,
  width,
  height,
  axisLabel,
  precision,
}: {
  rows: TornadoRow[];
  base: number | null;
  width: number;
  height: number;
  axisLabel: string;
  precision: number;
}) {
  const longest = rows.reduce((m, r) => Math.max(m, r.label.length), 0);
  const labelW = Math.round(Math.min(Math.max(longest * SANS_ADVANCE + 16, 96), width * 0.32));
  const x0 = labelW + END_PAD;
  const x1 = Math.max(x0 + 40, width - END_PAD);
  const rowsBottom = TOP + rows.length * ROW_H;

  const values: number[] = [];
  if (base !== null) values.push(base);
  for (const r of rows) {
    if (r.metricLow !== null) values.push(r.metricLow);
    if (r.metricHigh !== null) values.push(r.metricHigh);
  }
  const [lo, hi] = d3.extent(values) as [number, number];
  const span = hi - lo || Math.abs(hi) * 0.1 || 1;
  const x = d3
    .scaleLinear()
    .domain([lo - span * 0.04, hi + span * 0.04])
    .range([x0, x1])
    .nice(6);
  const ticks = x.ticks(Math.max(2, Math.min(6, Math.floor((x1 - x0) / 90))));
  const baseX = base !== null ? x(base) : null;
  const maxLabelChars = Math.max(4, Math.floor((labelW - 16) / SANS_ADVANCE));

  return (
    <svg
      className="absolute left-0 top-0"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={`Tornado chart of ${axisLabel}`}
    >
      {/* Grid and axis */}
      {ticks.map((t) => (
        <line key={`g${t}`} x1={x(t)} x2={x(t)} y1={TOP - 4} y2={rowsBottom} stroke={TOKENS.rule} strokeWidth={1} />
      ))}
      <line x1={x0} x2={x1} y1={rowsBottom + 0.5} y2={rowsBottom + 0.5} stroke={TOKENS.ruleStrong} strokeWidth={1} />
      {ticks.map((t) => (
        <g key={`t${t}`}>
          <line x1={x(t)} x2={x(t)} y1={rowsBottom} y2={rowsBottom + 4} stroke={TOKENS.ruleStrong} />
          <text
            x={x(t)}
            y={rowsBottom + 16}
            textAnchor="middle"
            fontFamily={FONT_MONO}
            fontSize={11}
            fill={TOKENS.ink2}
          >
            {formatValue(t, "", 4)}
          </text>
        </g>
      ))}
      <text
        x={(x0 + x1) / 2}
        y={rowsBottom + 36}
        textAnchor="middle"
        fontFamily={FONT_SANS}
        fontSize={12}
        fill={TOKENS.ink2}
      >
        {axisLabel}
      </text>

      {/* Bars */}
      {rows.map((row, i) => {
        const cy = TOP + i * ROW_H + ROW_H / 2;
        const y = cy - BAR_H / 2;
        const origin = baseX ?? x0;
        const sides = (
          [
            { end: row.metricLow, param: row.low, colour: LOW_COLOUR, side: "low" },
            { end: row.metricHigh, param: row.high, colour: HIGH_COLOUR, side: "high" },
          ] as const
        )
          .filter((s) => s.end !== null)
          .map((s) => ({ ...s, px: x(s.end as number) }))
          // The longer segment first, so a shorter one on the same side shows on top.
          .sort((a, b) => Math.abs(b.px - origin) - Math.abs(a.px - origin));
        const sameSide =
          sides.length === 2 && Math.sign(sides[0].px - origin) === Math.sign(sides[1].px - origin);
        return (
          <g key={row.key}>
            <text
              x={labelW - 8}
              y={cy + 4}
              textAnchor="end"
              fontFamily={FONT_SANS}
              fontSize={12}
              fill={TOKENS.ink}
            >
              {clip(row.label, maxLabelChars)}
              <title>{row.unit ? `${row.label} (${row.unit})` : row.label}</title>
            </text>
            {sides.map((s) => {
              const left = Math.min(origin, s.px);
              const w = Math.max(2, Math.abs(s.px - origin));
              return (
                <rect
                  key={s.side}
                  x={w === 2 && s.px === origin ? origin - 1 : left}
                  y={y}
                  width={w}
                  height={BAR_H}
                  rx={2}
                  fill={s.colour}
                >
                  <title>{`${row.label} at its ${s.side} value ${fmt(s.param, 6)}${row.unit ? ` ${row.unit}` : ""}: ${fmt(s.end, precision)}`}</title>
                </rect>
              );
            })}
            {sides.map((s, j) => {
              // Values sit just past each bar end; when both ends lie on the
              // same side of the base, the nearer one moves to the base line.
              const inner = sameSide && j === 1;
              const right = inner ? s.px < origin : s.px >= origin;
              const at = inner ? origin : s.px;
              return (
                <text
                  key={`v${s.side}`}
                  x={right ? at + 5 : at - 5}
                  y={cy + 4}
                  textAnchor={right ? "start" : "end"}
                  fontFamily={FONT_MONO}
                  fontSize={11}
                  fill={TOKENS.ink2}
                >
                  {fmt(s.param, 5)}
                </text>
              );
            })}
          </g>
        );
      })}

      {/* Base value */}
      {baseX !== null && (
        <g>
          <line
            x1={baseX}
            x2={baseX}
            y1={TOP - 8}
            y2={rowsBottom}
            stroke={TOKENS.ink}
            strokeWidth={1}
            strokeDasharray="3 3"
          />
          <text
            x={baseX}
            y={TOP - 12}
            textAnchor="middle"
            fontFamily={FONT_MONO}
            fontSize={11}
            fill={TOKENS.ink}
          >
            {`Base ${fmt(base, precision)}`}
          </text>
        </g>
      )}
    </svg>
  );
}

export function RunBatchTornado({
  data,
  metricLabel,
  metricUnit,
  precision = 4,
  runName,
}: RunBatchTornadoProps) {
  const [measureRef, width] = useElementWidth();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const drawn = useMemo(() => data.rows.filter((r) => r.swing !== null), [data.rows]);
  const missing = data.rows.filter((r) => r.swing === null);
  const height = TOP + drawn.length * ROW_H + BOTTOM;
  const axisLabel = metricUnit ? `${metricLabel} (${metricUnit})` : metricLabel;
  const title = `Sensitivity of ${inSentence(metricLabel)}`;
  const subtitle = "Each parameter at its low and high value, the rest at base. Largest swing first";

  /* A plain panel-coloured canvas under the SVG: `downloadPlotPng` composites
   * a canvas with the SVG layers that follow it. */
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = TOKENS.panel;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }, [width, height]);

  const savePng = () => {
    void downloadPlotPng(hostRef.current, `${plotFileBase(runName, "tornado")}.png`, { title, subtitle });
  };
  const saveCsv = () => {
    downloadCsv(tornadoCsv(data, metricLabel, metricUnit), csvFilename(runName, "tornado"));
  };

  const unit = metricUnit ? ` ${metricUnit}` : "";
  const headers = [
    { label: "Parameter", numeric: false, tip: "The parameter varied, one at a time, with the others held at their base values." },
    { label: "Low", numeric: true, tip: "The parameter's low value in the sweep." },
    { label: "Base", numeric: true, tip: "The parameter's base value, the one in the parent file." },
    { label: "High", numeric: true, tip: "The parameter's high value in the sweep." },
    {
      label: `At low${unit ? ` (${metricUnit})` : ""}`,
      numeric: true,
      tip: "The chosen metric when this parameter is at its low value.",
    },
    {
      label: `At high${unit ? ` (${metricUnit})` : ""}`,
      numeric: true,
      tip: "The chosen metric when this parameter is at its high value.",
    },
    { label: "Change at low", numeric: true, tip: "How much the metric changes from its base result, in per cent, at the low value." },
    { label: "Change at high", numeric: true, tip: "How much the metric changes from its base result, in per cent, at the high value." },
    {
      label: "Elasticity",
      numeric: true,
      tip: "Per cent change in the metric for each per cent change in the parameter. Above 1 means the result is very sensitive to it.",
    },
  ];

  return (
    <section className="ui-card min-w-0" aria-label={title}>
      <header className="flex min-w-0 items-start gap-3 border-b border-rule px-4 py-3">
        <div className="min-w-0 flex-1">
          <h3 className="ui-heading" title={title}>
            {title}
          </h3>
          <p className="truncate text-meta text-ink-3" title={subtitle}>
            {subtitle}
          </p>
        </div>
        <Menu
          label="Export"
          icon={Download}
          tip="Save the tornado chart as an image or its table as a CSV file."
          items={[
            {
              label: "Image (PNG)",
              icon: ImageDown,
              onSelect: savePng,
              disabled: drawn.length === 0,
              tip: "Save the tornado chart as a PNG image.",
            },
            {
              label: "Table (CSV)",
              icon: FileDown,
              onSelect: saveCsv,
              tip: "Save the sensitivity table below as a CSV file for a spreadsheet.",
            },
          ]}
        />
      </header>

      <div ref={measureRef} className="min-w-0 px-4 pt-3">
        {drawn.length === 0 ? (
          <p className="py-6 text-center text-body text-ink-3">
            No parameter has a result for this metric at its low or high value.
          </p>
        ) : (
          <div ref={hostRef} data-plot-root className="min-w-0">
            <div className="mb-1 flex min-w-0 items-center gap-4 text-label text-ink-2">
              {[
                { label: "At the low value", colour: LOW_COLOUR },
                { label: "At the high value", colour: HIGH_COLOUR },
              ].map((item) => (
                <span
                  key={item.label}
                  data-legend-item
                  data-label={item.label}
                  data-color={item.colour}
                  data-hidden="false"
                  className="inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <span aria-hidden="true" className="h-2.5 w-2.5 rounded-[2px]" style={{ background: item.colour }} />
                  {item.label}
                </span>
              ))}
            </div>
            {width > 0 && (
              <div className="relative" style={{ height }}>
                <canvas ref={canvasRef} className="block" aria-hidden="true" />
                <TornadoSvg
                  rows={drawn}
                  base={data.metricBase}
                  width={width}
                  height={height}
                  axisLabel={axisLabel}
                  precision={precision}
                />
              </div>
            )}
          </div>
        )}
        {missing.length > 0 && (
          <p className="pb-1 text-meta text-ink-3" title={missing.map((r) => r.label).join(", ")}>
            No result at either end for {missing.map((r) => r.label).join(", ")}.
          </p>
        )}
      </div>

      <div className="px-4 pb-4 pt-3">
        <p className="ui-help mb-2">
          Elasticity is the % change in {inSentence(metricLabel)} per % change in the parameter, between
          its low and high value.
          {data.metricBase !== null && (
            <>
              {" "}At base it is <span className="ui-num text-ink-2">{fmt(data.metricBase, precision)}{unit}</span>.
            </>
          )}
        </p>
        <div data-allow-hscroll className="min-w-0 overflow-x-auto rounded-md border border-rule">
          <table className="w-full min-w-max border-collapse text-left">
            <thead className="border-b border-rule bg-sunken">
              <tr>
                {headers.map((h) => (
                  <th
                    key={h.label}
                    scope="col"
                    data-tip={h.tip}
                    className={cn(
                      "h-8 whitespace-nowrap px-3 text-label font-medium text-ink-2 first:pl-3",
                      h.numeric && "text-right",
                    )}
                  >
                    {h.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row) => (
                <tr key={row.key} className="h-8 border-b border-rule last:border-b-0">
                  <td className="px-3">
                    <span className="flex min-w-0 items-baseline gap-1.5 whitespace-nowrap">
                      <span className="max-w-[14rem] truncate text-body text-ink" title={row.label}>
                        {row.label}
                      </span>
                      {row.unit && <span className="ui-unit">{row.unit}</span>}
                    </span>
                  </td>
                  <td className="ui-num px-3 text-right text-body text-ink-2">{fmt(row.low, 6)}</td>
                  <td className="ui-num px-3 text-right text-body text-ink-2">{fmt(row.base, 6)}</td>
                  <td className="ui-num px-3 text-right text-body text-ink-2">{fmt(row.high, 6)}</td>
                  <td className="ui-num px-3 text-right text-body text-ink">{fmt(row.metricLow, precision)}</td>
                  <td className="ui-num px-3 text-right text-body text-ink">{fmt(row.metricHigh, precision)}</td>
                  <td className="ui-num px-3 text-right text-body text-ink">{fmtChange(row.changeLowPct)}</td>
                  <td className="ui-num px-3 text-right text-body text-ink">{fmtChange(row.changeHighPct)}</td>
                  <td className="ui-num px-3 text-right text-body text-ink">{fmt(row.elasticity, 3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
