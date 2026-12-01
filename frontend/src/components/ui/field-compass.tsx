/**
 * Field compass — the angle the Earth's magnetic field makes with a DC cable,
 * in plan view, with the numbers beside it.
 *
 *   - the cable as a bar through the centre at its heading (arrowhead: the
 *     cable's "along" direction, the MATLAB z_hat_cable);
 *   - the horizontal component of the Earth's field as an arrow at its
 *     declination;
 *   - the arc between them, labelled with the angle between the two lines.
 *
 * Bearings are clockwise from true north, as on a chart. Used live on the DC
 * cable form and on DC cross-section runs.
 */

import { cn } from "@/lib/utils";
import type { FieldGeometry } from "@/lib/field-geometry";
import { TOKENS } from "@/components/plot/theme";
import { formatValue } from "@/lib/units";
import type { UnitPrefs } from "@/lib/unit-prefs";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";

const SIZE = 200;
const C = SIZE / 2;
const R = 78;

/** Screen point for a bearing (clockwise from north) at radius r. */
function at(bearingDeg: number, r: number): [number, number] {
  const a = (bearingDeg * Math.PI) / 180;
  return [C + r * Math.sin(a), C - r * Math.cos(a)];
}

function fmtDeg(v: number | null | undefined, digits = 1): string {
  return v == null || !Number.isFinite(v) ? "—" : `${v.toFixed(digits)}°`;
}

/** An Earth-field component (stored in nT) in the viewer's unit. */
function fmtNT(v: number | null | undefined, prefs: UnitPrefs): string {
  return v == null || !Number.isFinite(v) ? "—" : formatValue(v, "nT", 5, prefs);
}

/** Arc from bearing a to bearing b the short way round, radius r. */
function arcPath(a: number, b: number, r: number): string {
  let delta = ((((b - a) % 360) + 540) % 360) - 180;
  if (Math.abs(delta) < 0.05) delta = 0;
  const [x0, y0] = at(a, r);
  const [x1, y1] = at(a + delta, r);
  const sweep = delta >= 0 ? 1 : 0;
  return `M ${x0} ${y0} A ${r} ${r} 0 0 ${sweep} ${x1} ${y1}`;
}

export function FieldCompass({
  geometry,
  className,
  compact = false,
}: {
  geometry: FieldGeometry | null;
  className?: string;
  /** Hide the component breakdown (the form shows a shorter list). */
  compact?: boolean;
}) {
  const prefs = useUnitPrefs();
  if (!geometry) {
    return (
      <p className={cn("ui-help", className)}>
        Enter the cable azimuth and the Earth field to see how they line up.
      </p>
    );
  }
  const g = geometry;
  const heading = Number.isFinite(g.cableHeadingDeg) ? g.cableHeadingDeg : 0;
  const decl = Number.isFinite(g.declinationDeg) ? g.declinationDeg : 0;
  /* The arc runs from the nearer end of the cable line to the field arrow. */
  const nearEnd = Math.abs(((((decl - heading) % 360) + 540) % 360) - 180) <= 90 ? heading : heading + 180;
  const [cx0, cy0] = at(heading + 180, R);
  const [cx1, cy1] = at(heading, R);
  const [fx, fy] = at(decl, R * 0.84);
  const [lx, ly] = at(nearEnd + (((((decl - nearEnd) % 360) + 540) % 360) - 180) / 2, R * 0.5);
  const summary =
    `Cable azimuth ${fmtDeg(heading)}, horizontal field towards ${fmtDeg(decl)}, ` +
    `${fmtDeg(g.acuteHorizontalAngleDeg)} apart in plan. The full field is ${fmtDeg(g.angle3dDeg)} from the cable.`;

  const rows: [string, string, string?][] = [
    ["Cable azimuth", fmtDeg(heading), "Bearing of the cable axis, clockwise from true north"],
    ["Field direction (declination)", fmtDeg(decl), "Bearing of the horizontal part of the Earth's field"],
    ["Field dip (inclination)", fmtDeg(g.inclinationDeg), "Angle of the field below the horizontal"],
    ["Field to cable, in plan", fmtDeg(g.acuteHorizontalAngleDeg), "Angle between the horizontal field and the cable line (0° parallel, 90° across)"],
    ["Field to cable, 3-D", fmtDeg(g.angle3dDeg), "Angle between the full field vector and the cable axis"],
  ];
  if (!compact) {
    rows.push(
      ["Field along the cable", fmtNT(g.parallelNT, prefs), "Part of the Earth's field along the cable axis"],
      ["Field across the cable", fmtNT(g.perpendicularNT, prefs), "Horizontal part of the Earth's field across the cable, at right angles to its axis"],
      ["Field vertical (down)", fmtNT(g.verticalNT, prefs), "Downward part of the Earth's field, at right angles to the cable axis"],
    );
  }

  return (
    <div
      className={cn("flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3", className)}
      data-tip="Plan view of the cable and the horizontal Earth field, north up. The arc marks the angle between them."
    >
      <svg
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        width={SIZE * 0.9}
        height={SIZE * 0.9}
        role="img"
        aria-label={summary}
        className="shrink-0"
      >
        <title>{summary}</title>
        <circle cx={C} cy={C} r={R} fill="none" stroke={TOKENS.ruleStrong} strokeWidth={1} />
        {Array.from({ length: 12 }, (_, i) => {
          const [x0, y0] = at(i * 30, R);
          const [x1, y1] = at(i * 30, R - (i % 3 === 0 ? 8 : 4));
          return <line key={i} x1={x0} y1={y0} x2={x1} y2={y1} stroke={TOKENS.ruleStrong} strokeWidth={1} />;
        })}
        {(
          [
            ["N", 0],
            ["E", 90],
            ["S", 180],
            ["W", 270],
          ] as const
        ).map(([label, bearing]) => {
          const [x, y] = at(bearing, R + 12);
          return (
            <text
              key={label}
              x={x}
              y={y}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={11}
              fontFamily="IBM Plex Mono, monospace"
              fill={label === "N" ? TOKENS.ink : TOKENS.ink3}
            >
              {label}
            </text>
          );
        })}

        {/* Angle arc */}
        <path d={arcPath(nearEnd, decl, R * 0.42)} fill="none" stroke={TOKENS.caution} strokeWidth={1.5} />
        <text
          x={lx}
          y={ly}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize={10.5}
          fontFamily="IBM Plex Mono, monospace"
          fill={TOKENS.caution}
        >
          {fmtDeg(g.acuteHorizontalAngleDeg, 0)}
        </text>

        {/* Cable */}
        <line x1={cx0} y1={cy0} x2={cx1} y2={cy1} stroke={TOKENS.ink2} strokeWidth={5} strokeLinecap="round" />
        <polygon
          points={[at(heading, R + 4), at(heading + 5, R - 10), at(heading - 5, R - 10)]
            .map(([x, y]) => `${x},${y}`)
            .join(" ")}
          fill={TOKENS.ink2}
        />

        {/* Horizontal Earth field */}
        <line x1={C} y1={C} x2={fx} y2={fy} stroke={TOKENS.info} strokeWidth={2} />
        <polygon
          points={[at(decl, R * 0.84 + 2), at(decl + 7, R * 0.84 - 10), at(decl - 7, R * 0.84 - 10)]
            .map(([x, y]) => `${x},${y}`)
            .join(" ")}
          fill={TOKENS.info}
        />
        <circle cx={C} cy={C} r={2.5} fill={TOKENS.ink} />
      </svg>

      <dl className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-3 pb-1 text-meta text-ink-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-1 w-4 rounded-full bg-ink-2" aria-hidden="true" />
            Cable
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 bg-info" aria-hidden="true" />
            Earth field (horizontal)
          </span>
        </div>
        {rows.map(([label, value, hint]) => (
          <div key={label} className="flex min-w-0 items-baseline justify-between gap-4">
            <dt className="ui-truncate text-label text-ink-2" title={label} data-tip={hint}>
              {label}
            </dt>
            <dd className="ui-num shrink-0 text-body text-ink">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
