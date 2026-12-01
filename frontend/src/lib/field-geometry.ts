/**
 * Directions of the Earth's magnetic field and of a DC cable, and the angles
 * between them, for visualising the angle the geomagnetic field makes with
 * the cable.
 *
 * Mirrors `calculations/field_analysis.field_cable_geometry` in the backend so
 * the model form can draw the compass live, before anything has been run. The
 * conventions are those of main_code_field_plots.m:
 *   - field components north (X), east (Y), down (Z);
 *   - cable angle measured from true north towards east; a positive slope
 *     tilts the cable axis up along its heading. The cable frame is x = across,
 *     y = up (for a level cable), z = along the cable.
 */

export interface FieldGeometry {
  /** Cable heading from true north towards east (°). */
  cableHeadingDeg: number;
  cableSlopeDeg: number;
  /** Bearing of the horizontal field from true north towards east (°). */
  declinationDeg: number;
  /** Dip of the field below the horizontal (°). Negative: field points up. */
  inclinationDeg: number;
  /** Bearing of the horizontal field relative to the cable heading, (-180, 180] (°). */
  horizontalAngleDeg: number;
  /** The same folded to 0–90°: the angle between the two lines in plan. */
  acuteHorizontalAngleDeg: number;
  /** Angle between the full field vector and the cable axis, 0–180° (null for a zero field). */
  angle3dDeg: number | null;
  fieldTotalNT: number;
  fieldHorizontalNT: number;
  /** Field along the cable axis. */
  parallelNT: number;
  /** Horizontal field across the cable. */
  perpendicularNT: number;
  /** Vertical field, positive down (the WMM's Z). */
  verticalNT: number;
}

const DEG = Math.PI / 180;

export function fieldGeometry(
  bNorth: number,
  bEast: number,
  bDown: number,
  cableAngleDeg: number,
  cableSlopeDeg: number,
): FieldGeometry | null {
  if (![bNorth, bEast, bDown, cableAngleDeg, cableSlopeDeg].every(Number.isFinite)) return null;
  const ca = cableAngleDeg * DEG;
  const cs = cableSlopeDeg * DEG;
  const xHat = [-Math.sin(ca), Math.cos(ca), 0];
  const yHat = [-Math.cos(ca) * Math.sin(cs), -Math.sin(ca) * Math.sin(cs), -Math.cos(cs)];
  const zHat = [Math.cos(ca) * Math.cos(cs), Math.sin(ca) * Math.cos(cs), -Math.sin(cs)];
  const B = [bNorth, bEast, bDown];
  const dot = (u: number[], v: number[]) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];

  const total = Math.sqrt(dot(B, B));
  const horizontal = Math.hypot(bNorth, bEast);
  const declination = Math.atan2(bEast, bNorth) / DEG;
  const inclination = Math.atan2(bDown, horizontal) / DEG;
  let relative = ((((declination - cableAngleDeg + 180) % 360) + 360) % 360) - 180;
  if (relative === -180) relative = 180;
  let acute = Math.abs(relative);
  if (acute > 90) acute = 180 - acute;
  const along = dot(zHat, B);
  const angle3d = total > 0 ? Math.acos(Math.max(-1, Math.min(1, along / total))) / DEG : null;

  return {
    cableHeadingDeg: cableAngleDeg,
    cableSlopeDeg,
    declinationDeg: declination,
    inclinationDeg: inclination,
    horizontalAngleDeg: relative,
    acuteHorizontalAngleDeg: acute,
    angle3dDeg: angle3d,
    fieldTotalNT: total,
    fieldHorizontalNT: horizontal,
    parallelNT: along,
    perpendicularNT: dot(xHat, B),
    verticalNT: -dot(yHat, B),
  };
}

/** The geometry a DC cross-section run reports, or null for any other run. */
export function fieldGeometryFromResults(results: Record<string, unknown> | null | undefined): FieldGeometry | null {
  if (!results) return null;
  const n = (key: string) => {
    const v = results[key];
    return typeof v === "number" && Number.isFinite(v) ? v : NaN;
  };
  if (!Number.isFinite(n("field_declination_deg"))) return null;
  const angle3d = n("field_cable_angle_3d_deg");
  return {
    cableHeadingDeg: n("cable_heading_deg"),
    cableSlopeDeg: NaN,
    declinationDeg: n("field_declination_deg"),
    inclinationDeg: n("field_inclination_deg"),
    horizontalAngleDeg: n("field_cable_horizontal_angle_deg"),
    acuteHorizontalAngleDeg: n("field_cable_acute_angle_deg"),
    angle3dDeg: Number.isFinite(angle3d) ? angle3d : null,
    fieldTotalNT: n("earth_field_nT"),
    fieldHorizontalNT: Math.hypot(n("field_parallel_nT"), n("field_perpendicular_nT")),
    parallelNT: n("field_parallel_nT"),
    perpendicularNT: n("field_perpendicular_nT"),
    verticalNT: n("field_vertical_nT"),
  };
}
