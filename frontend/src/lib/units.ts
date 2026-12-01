/**
 * Single source of truth for result field labels, units and formatting.
 *
 * Every headline number the backend returns is described once here, so the
 * Results tab, batch tables, run summaries and CSV exports all agree on what a
 * key is called and which unit it carries. Add a key here when the backend
 * starts returning one; never hard-code a label or a unit in a component.
 *
 * Number formatting reuses `fmtNum` from `lib/plot-ops` — the same formatter
 * the plot engine uses — so a value reads identically wherever it appears.
 *
 * The units here are the stored ones. A value formatted together with its
 * unit (`formatValue(v, "µT")`, `formatResult`, `displayResult`) is shown in
 * the viewer's preferred unit (`lib/unit-prefs.ts`); a bare number keeps the
 * stored unit, so a number and the unit printed beside it always agree.
 */

import { fmtNum } from "./plot-ops";
import { CHOICE_LABELS } from "./shared-param-defs";
import { displayValue, getUnitPrefs, unitTag, type UnitPrefs } from "./unit-prefs";

/** How a value should be read: a physical field, a dimensionless ratio, a
 * plain count, a length, an angle, or a sentence of explanatory text. */
export type ResultKind = "field" | "ratio" | "count" | "distance" | "angle" | "text";

export interface ResultFieldDef {
  /** Human label, e.g. `"Peak resultant |B|"`. */
  label: string;
  /** Display unit, `""` for dimensionless values. */
  unit: string;
  /** Significant figures passed to `fmtNum`. Defaults to {@link DEFAULT_PRECISION}. */
  precision?: number;
  kind?: ResultKind;
}

/** Significant figures used when a field does not specify its own. */
export const DEFAULT_PRECISION = 4;

/** Micro-tesla, spelled with the micro sign U+00B5 as the backend labels do. */
const UT = "µT";

/**
 * Every result key the backend can return, keyed exactly as it appears in a
 * run's `results` object (or on a batch row).
 */
export const RESULT_FIELDS: Record<string, ResultFieldDef> = {
  /* ── HVAC cross-section (magnetic and non-magnetic) ── */
  max_bfield_uT: { label: "Peak resultant |B|", unit: UT, kind: "field" },
  min_bfield_uT: { label: "Min resultant |B|", unit: UT, kind: "field" },
  max_efield_Vm: { label: "Peak |E|", unit: "V/m", kind: "field" },
  min_efield_Vm: { label: "Min |E|", unit: "V/m", kind: "field" },
  sheath_reduction: {
    label: "Sheath reduction factor",
    unit: "",
    precision: 4,
    kind: "ratio",
  },

  /* ── True instantaneous extrema (polarisation ellipse semi-axes) ──
   * `max_bfield_uT` is a phasor norm; these are the real peaks the field
   * reaches during one cycle. `b_norm_definition` spells that out. */
  max_b_instantaneous_uT: { label: "Max instantaneous |B|", unit: UT, kind: "field" },
  min_b_instantaneous_uT: { label: "Min instantaneous |B|", unit: UT, kind: "field" },
  ellipticity: { label: "B ellipticity", unit: "", precision: 3, kind: "ratio" },
  max_e_instantaneous_Vm: { label: "Max instantaneous |E|", unit: "V/m", kind: "field" },
  min_e_instantaneous_Vm: { label: "Min instantaneous |E|", unit: "V/m", kind: "field" },
  e_ellipticity: { label: "E ellipticity", unit: "", precision: 3, kind: "ratio" },
  b_norm_definition: { label: "How |B| is defined", unit: "", kind: "text" },

  /* ── Axial plane and the max-over-one-lay-length envelope ── */
  z_pos_m: { label: "Axial plane z", unit: "m", precision: 4, kind: "distance" },
  max_bfield_envelope_uT: {
    label: "Peak |B| over one lay length",
    unit: UT,
    kind: "field",
  },
  envelope_r_at_max_m: { label: "r at envelope peak", unit: "m", precision: 4, kind: "distance" },
  envelope_z_at_max_m: { label: "z at envelope peak", unit: "m", precision: 4, kind: "distance" },

  /* ── Distance at which the field falls to a given level ──
   * Value is an object keyed by level in µT, each giving metres.
   * `r_max_m` is the radial distance that search actually reached, so a level
   * the profile never crossed can be reported as "not reached within 50 m"
   * rather than the uninformative literal "r_max". */
  r_max_m: { label: "Radial search limit", unit: "m", precision: 3, kind: "distance" },
  distance_to_level_uT: {
    label: "Distance to level",
    unit: "m",
    precision: 3,
    kind: "distance",
  },

  /* ── Exposure: the furthest each level reaches in any direction (over one
   * lay length for an AC cable), the seabed at or above it, and the line
   * straight up from the seabed. The `worst_*` and `seabed_width_*` values
   * are level → metres (or degrees) objects like `distance_to_level_uT`;
   * `seabed_exposure` and `water_column` are the tables the Results tab draws. */
  worst_distance_to_level_uT: { label: "Worst-case distance to |B| level", unit: "m", precision: 3, kind: "distance" },
  worst_direction_to_level_uT: { label: "Direction of the worst-case |B| reach", unit: "°", precision: 4, kind: "angle" },
  worst_distance_to_level_uVm: { label: "Worst-case distance to |E| level", unit: "m", precision: 3, kind: "distance" },
  worst_direction_to_level_uVm: { label: "Direction of the worst-case |E| reach", unit: "°", precision: 4, kind: "angle" },
  worst_distance_to_level_nT: { label: "Worst-case distance to |ΔF| level", unit: "m", precision: 3, kind: "distance" },
  worst_direction_to_level_nT: { label: "Direction of the worst-case |ΔF| reach", unit: "°", precision: 4, kind: "angle" },
  worst_search_m: { label: "Worst-case search limit", unit: "m", precision: 3, kind: "distance" },
  seabed_width_uT: { label: "Seabed width at or above |B| level", unit: "m", precision: 4, kind: "distance" },
  seabed_width_uVm: { label: "Seabed width at or above |E| level", unit: "m", precision: 4, kind: "distance" },
  seabed_width_nT: { label: "Seabed width at or above |ΔF| level", unit: "m", precision: 4, kind: "distance" },
  seabed_angle_width_m: { label: "Seabed width turned past the threshold", unit: "m", precision: 4, kind: "distance" },
  seabed_exposure: { label: "Seabed above each level", unit: "", kind: "text" },
  water_column: { label: "Field above the cable", unit: "", kind: "text" },

  /* ── Sheath and armour, burial, DC configuration, field-to-cable geometry ── */
  sheath_reduction_phase_deg: {
    label: "Sheath factor phase",
    unit: "°",
    precision: 4,
    kind: "angle",
  },
  harmonics: { label: "Harmonics", unit: "", kind: "count" },
  armour_thickness_m: { label: "Equivalent armour thickness", unit: "m", precision: 4, kind: "distance" },
  burial_depth_m: { label: "Burial depth", unit: "m", precision: 4, kind: "distance" },
  max_bfield_seabed_uT: { label: "Peak |B| along the seabed", unit: UT, kind: "field" },
  max_efield_seabed_Vm: { label: "Peak |E| along the seabed", unit: "V/m", kind: "field" },
  max_cable_seabed_uT: { label: "Peak cable |B| along the seabed", unit: UT, kind: "field" },
  max_angle_seabed_deg: {
    label: "Largest field direction change along the seabed",
    unit: "°",
    precision: 4,
    kind: "angle",
  },
  cable_config: { label: "Cable configuration", unit: "", kind: "text" },
  max_cable_uT: { label: "Peak cable |B|", unit: UT, kind: "field" },
  min_cable_uT: { label: "Min cable |B|", unit: UT, kind: "field" },
  max_angle_deg: { label: "Largest field direction change", unit: "°", precision: 4, kind: "angle" },
  return_radius_m: { label: "Return cable radius", unit: "m", precision: 4, kind: "distance" },
  return_spacing_m: { label: "Return cable spacing", unit: "m", precision: 4, kind: "distance" },
  cable_heading_deg: { label: "Cable azimuth", unit: "°", precision: 4, kind: "angle" },
  earth_field_included: { label: "Background geomagnetic field included", unit: "", kind: "text" },
  field_declination_deg: { label: "Field declination", unit: "°", precision: 4, kind: "angle" },
  field_inclination_deg: { label: "Field inclination (dip)", unit: "°", precision: 4, kind: "angle" },
  field_cable_horizontal_angle_deg: {
    label: "Field bearing relative to the cable",
    unit: "°",
    precision: 4,
    kind: "angle",
  },
  field_cable_acute_angle_deg: { label: "Field to cable angle, in plan", unit: "°", precision: 4, kind: "angle" },
  field_cable_angle_3d_deg: { label: "Field to cable angle, 3-D", unit: "°", precision: 4, kind: "angle" },
  field_parallel_nT: { label: "Earth field along the cable", unit: "nT", precision: 5, kind: "field" },
  field_perpendicular_nT: { label: "Earth field across the cable", unit: "nT", precision: 5, kind: "field" },
  field_vertical_nT: { label: "Earth field, vertical", unit: "nT", precision: 5, kind: "field" },

  /* ── DC bipole (the `*_bipole_uT` keys come from older stored runs) ── */
  max_bipole_uT: { label: "Peak bipole |B|", unit: UT, kind: "field" },
  min_bipole_uT: { label: "Min bipole |B|", unit: UT, kind: "field" },
  max_monopole_uT: { label: "Peak monopole |B|", unit: UT, kind: "field" },
  min_monopole_uT: { label: "Min monopole |B|", unit: UT, kind: "field" },
  earth_field_nT: { label: "Earth field", unit: "nT", precision: 5, kind: "field" },
  max_anomaly_nT: { label: "Peak anomaly", unit: "nT", precision: 5, kind: "field" },
  /* Scalar anomaly ΔF = |B_total| − |B_earth|, what a magnetometer reads (signed). */
  max_scalar_anomaly_nT: { label: "Largest scalar anomaly ΔF", unit: "nT", precision: 5, kind: "field" },
  min_scalar_anomaly_nT: { label: "Most negative scalar anomaly ΔF", unit: "nT", precision: 5, kind: "field" },
  /* Effect against the cable's heading (bearings every 5°, same site and cable). */
  rose_angle_worst_heading_deg: { label: "Heading turning the seabed field most", unit: "°", precision: 4, kind: "angle" },
  rose_angle_worst_deg: { label: "Largest seabed direction change, any heading", unit: "°", precision: 4, kind: "angle" },
  rose_angle_best_heading_deg: { label: "Heading turning the seabed field least", unit: "°", precision: 4, kind: "angle" },
  rose_angle_best_deg: { label: "Smallest seabed direction change, any heading", unit: "°", precision: 4, kind: "angle" },
  rose_deviation_worst_heading_deg: { label: "Heading deviating a compass most", unit: "°", precision: 4, kind: "angle" },
  rose_deviation_worst_deg: { label: "Largest compass deviation, any heading", unit: "°", precision: 4, kind: "angle" },
  rose_deviation_best_heading_deg: { label: "Heading deviating a compass least", unit: "°", precision: 4, kind: "angle" },
  rose_deviation_best_deg: { label: "Smallest compass deviation, any heading", unit: "°", precision: 4, kind: "angle" },
  /* Resolved geometry: blank options mean the backend chose these. */
  pole_spacing_m: { label: "Pole spacing", unit: "m", precision: 4, kind: "distance" },
  circuit_separation_m: {
    label: "Circuit separation",
    unit: "m",
    precision: 4,
    kind: "distance",
  },

  /* ── WMM grid / line ── */
  f_max: { label: "Max total intensity F", unit: "nT", precision: 5, kind: "field" },
  f_min: { label: "Min total intensity F", unit: "nT", precision: 5, kind: "field" },
  f_mean: { label: "Mean total intensity F", unit: "nT", precision: 5, kind: "field" },
  h_max: { label: "Max horizontal intensity H", unit: "nT", precision: 5, kind: "field" },
  h_min: { label: "Min horizontal intensity H", unit: "nT", precision: 5, kind: "field" },
  total_points: { label: "Points", unit: "", kind: "count" },

  /* ── Cable route (a DC cable sampled along a geographic route) ── */
  stored_points: { label: "Samples stored for the map", unit: "", kind: "count" },
  step_m: { label: "Sample spacing", unit: "m", precision: 4, kind: "distance" },
  bathymetry: { label: "Bathymetry", unit: "", kind: "text" },
  water_depth_min_m: { label: "Shallowest water", unit: "m", precision: 4, kind: "distance" },
  water_depth_max_m: { label: "Deepest water", unit: "m", precision: 4, kind: "distance" },
  land_km: { label: "Route over land", unit: "km", precision: 4, kind: "distance" },
  slope_max_deg: { label: "Steepest cable inclination", unit: "°", precision: 3, kind: "angle" },
  earth_field_min_nT: { label: "Weakest Earth field", unit: "nT", precision: 5, kind: "field" },
  earth_field_max_nT: { label: "Strongest Earth field", unit: "nT", precision: 5, kind: "field" },
  field_angle_min_deg: {
    label: "Smallest angle, cable to horizontal field",
    unit: "°",
    precision: 3,
    kind: "angle",
  },
  field_angle_max_deg: {
    label: "Largest angle, cable to horizontal field",
    unit: "°",
    precision: 3,
    kind: "angle",
  },
  seabed_level_m: { label: "Seabed line above the cable centre", unit: "m", precision: 4, kind: "distance" },
  seabed_half_width_m: { label: "Seabed corridor half-width", unit: "m", precision: 4, kind: "distance" },
  seabed_max_angle_deg: {
    label: "Largest direction change at the seabed",
    unit: "°",
    precision: 4,
    kind: "angle",
  },
  seabed_max_angle_at_km: { label: "… at", unit: "km", precision: 5, kind: "distance" },
  angle_threshold_deg: { label: "Disturbed-width threshold", unit: "°", precision: 3, kind: "angle" },
  seabed_width_max_m: {
    label: "Widest disturbed seabed",
    unit: "m",
    precision: 4,
    kind: "distance",
  },
  seabed_width_note: { label: "Note", unit: "", kind: "text" },
  surface_half_width_m: { label: "Sea-surface corridor half-width", unit: "m", precision: 4, kind: "distance" },
  surface_max_deviation_deg: {
    label: "Largest compass deviation at the surface",
    unit: "°",
    precision: 4,
    kind: "angle",
  },
  surface_max_deviation_at_km: { label: "… at", unit: "km", precision: 5, kind: "distance" },
  surface_max_angle_deg: {
    label: "Largest direction change at the surface",
    unit: "°",
    precision: 4,
    kind: "angle",
  },
  surface_max_cable_field_nT: { label: "Strongest cable field at the surface", unit: "nT", precision: 5, kind: "field" },
  eval_max_ratio: { label: "Largest |B_total| / |B_earth| on the reference ring", unit: "", precision: 4, kind: "ratio" },
  eval_max_angle_deg: { label: "Largest direction change on the reference ring", unit: "°", precision: 4, kind: "angle" },
  /* Per-sample route columns (the map, the explorer and the CSV). */
  slope_deg: { label: "Cable inclination", unit: "°", precision: 4, kind: "angle" },
  elevation_m: { label: "Seabed elevation", unit: "m", precision: 5, kind: "distance" },
  water_depth_m: { label: "Water depth", unit: "m", precision: 5, kind: "distance" },
  earth_n_nT: { label: "Earth field, north", unit: "nT", precision: 5, kind: "field" },
  earth_e_nT: { label: "Earth field, east", unit: "nT", precision: 5, kind: "field" },
  earth_d_nT: { label: "Earth field, down", unit: "nT", precision: 5, kind: "field" },
  declination_deg: { label: "Declination", unit: "°", precision: 4, kind: "angle" },
  inclination_deg: { label: "Inclination", unit: "°", precision: 4, kind: "angle" },
  field_angle_deg: { label: "Cable to horizontal field", unit: "°", precision: 4, kind: "angle" },
  field_angle_3d_deg: { label: "Cable to field, 3-D", unit: "°", precision: 4, kind: "angle" },
  seabed_width_m: { label: "Disturbed seabed width", unit: "m", precision: 4, kind: "distance" },
  surface_height_m: { label: "Sea surface above the cable", unit: "m", precision: 5, kind: "distance" },
  surface_cable_field_nT: { label: "Cable field at the surface", unit: "nT", precision: 5, kind: "field" },
  /* Earlier route profiles (stored runs). */
  max_perturbation: {
    label: "Max perturbation (B_total / B_earth)",
    unit: "",
    precision: 4,
    kind: "ratio",
  },
  max_cable_field_uT: { label: "Max cable |B|", unit: UT, kind: "field" },
  total_distance_km: { label: "Total distance", unit: "km", kind: "distance" },
  /* Per-sample route columns. The `*_at_eval` pair is read at
   * `eval_distance` from the cable axis, so runs are comparable. */
  bearing_deg: { label: "Cable bearing", unit: "°", precision: 4, kind: "angle" },
  perturbation_at_eval: {
    label: "Perturbation at eval distance",
    unit: "",
    precision: 4,
    kind: "ratio",
  },
  cable_field_at_eval_uT: {
    label: "Cable |B| at eval distance",
    unit: UT,
    kind: "field",
  },
  eval_distance_m: { label: "Evaluation distance", unit: "m", precision: 4, kind: "distance" },
  distance_m: { label: "Distance along route", unit: "m", precision: 6, kind: "distance" },

  /* ── Route profile: installation, sensor level, scalar anomaly, summary ── */
  seabed_max_anomaly_nT: { label: "Largest scalar anomaly |ΔF| at the seabed", unit: "nT", precision: 5, kind: "field" },
  surface_max_anomaly_nT: { label: "Largest scalar anomaly |ΔF| at the surface", unit: "nT", precision: 5, kind: "field" },
  cover_kind: { label: "Installation", unit: "", kind: "text" },
  cover_m: { label: "Burial depth or rock height", unit: "m", precision: 4, kind: "distance" },
  buried_km: { label: "Buried", unit: "km", precision: 5, kind: "distance" },
  surface_laid_km: { label: "Surface-laid", unit: "km", precision: 5, kind: "distance" },
  berm_km: { label: "Under a rock berm", unit: "km", precision: 5, kind: "distance" },
  sensor_level: { label: "Sensor level", unit: "", kind: "text" },
  sensor_note: { label: "Sensor level", unit: "", kind: "text" },
  sensor_half_width_m: { label: "Sensor corridor half-width", unit: "m", precision: 4, kind: "distance" },
  sensor_height_m: { label: "Sensor level above the cable centre", unit: "m", precision: 5, kind: "distance" },
  sensor_max_deviation_deg: { label: "Largest compass deviation at the sensor level", unit: "°", precision: 4, kind: "angle" },
  sensor_max_deviation_at_km: { label: "… at", unit: "km", precision: 5, kind: "distance" },
  sensor_max_angle_deg: { label: "Largest direction change at the sensor level", unit: "°", precision: 4, kind: "angle" },
  sensor_max_cable_field_nT: { label: "Strongest cable field at the sensor level", unit: "nT", precision: 5, kind: "field" },
  sensor_cable_field_nT: { label: "Cable field at the sensor level", unit: "nT", precision: 5, kind: "field" },
  sensor_max_anomaly_nT: { label: "Largest scalar anomaly |ΔF| at the sensor level", unit: "nT", precision: 5, kind: "field" },
  summary_bin_km: { label: "Summary stretch length", unit: "km", precision: 4, kind: "distance" },
  disturbed_length_km: { label: "Disturbed length of the route", unit: "km", precision: 5, kind: "distance" },
  disturbed_area_m2: { label: "Disturbed seabed area", unit: "m²", precision: 5, kind: "distance" },
  disturbed_share_pct: { label: "Share of the route disturbed", unit: "%", precision: 3, kind: "ratio" },

  /* ── DC area map ── */
  heading_mode: { label: "Cable heading", unit: "", kind: "text" },
  headings_evaluated: { label: "Bearings tried at each point", unit: "", kind: "count" },
  grid_points: { label: "Grid points", unit: "", kind: "count" },
  sea_points: { label: "Grid points at sea", unit: "", kind: "count" },
  resolution_deg: { label: "Grid spacing", unit: "°", precision: 3, kind: "angle" },
  seabed_width_max_lon: { label: "… at longitude", unit: "°", precision: 6, kind: "angle" },
  seabed_width_max_lat: { label: "… at latitude", unit: "°", precision: 6, kind: "angle" },
  seabed_angle_max_deg: { label: "Largest direction change at the seabed", unit: "°", precision: 4, kind: "angle" },
  seabed_angle_max_lon: { label: "… at longitude", unit: "°", precision: 6, kind: "angle" },
  seabed_angle_max_lat: { label: "… at latitude", unit: "°", precision: 6, kind: "angle" },
  seabed_anomaly_max_nT: { label: "Largest scalar anomaly |ΔF| at the seabed", unit: "nT", precision: 5, kind: "field" },
  seabed_anomaly_max_lon: { label: "… at longitude", unit: "°", precision: 6, kind: "angle" },
  seabed_anomaly_max_lat: { label: "… at latitude", unit: "°", precision: 6, kind: "angle" },
  surface_deviation_max_deg: { label: "Largest compass deviation at the surface", unit: "°", precision: 4, kind: "angle" },
  surface_deviation_max_lon: { label: "… at longitude", unit: "°", precision: 6, kind: "angle" },
  surface_deviation_max_lat: { label: "… at latitude", unit: "°", precision: 6, kind: "angle" },
  surface_deviation_median_deg: { label: "Median compass deviation over the area", unit: "°", precision: 4, kind: "angle" },
  surface_field_max_nT: { label: "Strongest cable field at the surface", unit: "nT", precision: 5, kind: "field" },
  surface_field_max_lon: { label: "… at longitude", unit: "°", precision: 6, kind: "angle" },
  surface_field_max_lat: { label: "… at latitude", unit: "°", precision: 6, kind: "angle" },
  surface_anomaly_max_nT: { label: "Largest scalar anomaly |ΔF| at the surface", unit: "nT", precision: 5, kind: "field" },
  surface_anomaly_max_lon: { label: "… at longitude", unit: "°", precision: 6, kind: "angle" },
  surface_anomaly_max_lat: { label: "… at latitude", unit: "°", precision: 6, kind: "angle" },
  min_water_depth_m: { label: "Shallowest water mapped at the surface", unit: "m", precision: 4, kind: "distance" },

  /* ── Bathymetry map ── */
  elevation_min_m: { label: "Lowest point", unit: "m", precision: 5, kind: "distance" },
  elevation_max_m: { label: "Highest point", unit: "m", precision: 5, kind: "distance" },
  sea_fraction_pct: { label: "Under the sea", unit: "%", precision: 3, kind: "ratio" },
  water_depth_mean_m: { label: "Mean water depth", unit: "m", precision: 4, kind: "distance" },
  grid_nodes: { label: "Grid points", unit: "", kind: "count" },
  resolution_arcsec: { label: "Model grid spacing", unit: "″", precision: 3, kind: "angle" },
  bathymetry_citation: { label: "Source", unit: "", kind: "text" },

  /* ── Batch rows and run summaries ── */
  peak_b: { label: "Peak |B|", unit: UT, kind: "field" },
  peak_e: { label: "Peak |E|", unit: "V/m", kind: "field" },
  peak_b_max: { label: "Highest peak |B|", unit: UT, kind: "field" },
  peak_b_min: { label: "Lowest peak |B|", unit: UT, kind: "field" },
  /* Stored on `project_files` by the batch engine. These are MICROTESLA, not
   * tesla. */
  calc_peak_b_field: { label: "Peak B", unit: UT, kind: "field" },
  calc_peak_e_field: { label: "Peak E", unit: "V/m", kind: "field" },
};

/** `"max_cable_field_uT"` → `"Max cable field"`, for keys we do not know. */
export function humaniseKey(key: string): string {
  const cleaned = key
    .replace(/_(uT|nT|Vm|km|m)$/i, "")
    .replace(/[_-]+/g, " ")
    .trim();
  if (!cleaned) return key;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/** The definition for `key`, or a graceful humanised fallback with no unit. */
export function resultField(key: string): ResultFieldDef {
  return RESULT_FIELDS[key] ?? { label: humaniseKey(key), unit: "" };
}

/**
 * A number to read: grouped digits from 10,000 up to a trillion
 * (`3,237,000`, not `3.237e+6`), `fmtNum` otherwise.
 */
export function readableNumber(value: number, precision = DEFAULT_PRECISION): string {
  const size = Math.abs(value);
  if (size >= 1e4 && size < 1e12) {
    return Number(value.toPrecision(Math.max(precision, 3))).toLocaleString("en-GB", { maximumFractionDigits: 0 });
  }
  return fmtNum(value, precision);
}

/**
 * Format one number with a unit. Non-finite / null / undefined read as `"—"`.
 * A field unit is shown as the viewer prefers (`lib/unit-prefs.ts`).
 *
 * `formatValue(1.23456, "µT", 4)` → `"1.235 µT"` (`"12.35 mG"` with mG chosen).
 */
export function formatValue(
  value: unknown,
  unit = "",
  precision = DEFAULT_PRECISION,
  prefs: UnitPrefs = getUnitPrefs(),
): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  /* Choice values ("monopole_return") read as their form labels. */
  if (typeof value === "string") return CHOICE_LABELS[value] ?? (value.trim() || "—");
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const shown = displayValue(value, unit, prefs);
  const text = readableNumber(shown.value, precision);
  return shown.unit ? `${text} ${shown.unit}` : text;
}

/** A stored unit as the viewer sees it: `"µT"` → `"mG"` with mG chosen. */
export function displayUnit(unit: string, prefs: UnitPrefs = getUnitPrefs()): string {
  return displayValue(1, unit, prefs).unit;
}

/**
 * Like `formatValue`, without the unit: for a table whose header carries it
 * (`displayUnit`). `formatNumberIn(1.23456, "µT", 4)` → `"1.235"`.
 */
export function formatNumberIn(
  value: unknown,
  unit: string,
  precision = DEFAULT_PRECISION,
  prefs: UnitPrefs = getUnitPrefs(),
): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return formatValue(value, "", precision, prefs);
  return readableNumber(displayValue(value, unit, prefs).value, precision);
}

/**
 * A CSV column key that names its stored unit, renamed for the unit shown:
 * `max_cable_uT` → `max_cable_mG` with mG chosen. Unconverted keys pass through.
 */
export function csvKeyIn(key: string, storedUnit: string, prefs: UnitPrefs = getUnitPrefs()): string {
  const shown = displayUnit(storedUnit, prefs);
  if (!storedUnit || shown === storedUnit) return key;
  const from = `_${unitTag(storedUnit)}`;
  const base = key.endsWith(from) ? key.slice(0, -from.length) : key;
  return `${base}_${unitTag(shown)}`;
}

/** A number in the viewer's unit for a CSV cell: full precision, no grouping, no unit. */
export function csvNumberIn(value: unknown, unit: string, prefs: UnitPrefs = getUnitPrefs()): unknown {
  return typeof value === "number" && Number.isFinite(value) ? displayValue(value, unit, prefs).value : value;
}

/**
 * One result as its number and unit, apart, in the viewer's units: for a
 * table that sets the unit in its own style. A value that is not a finite
 * number reads `"—"` with no unit.
 */
export function displayResult(
  key: string,
  value: unknown,
  prefs: UnitPrefs = getUnitPrefs(),
): { text: string; unit: string } {
  const field = resultField(key);
  if (typeof value !== "number" || !Number.isFinite(value)) return { text: formatValue(value), unit: "" };
  const shown = displayValue(value, field.unit, prefs);
  return { text: readableNumber(shown.value, field.precision ?? DEFAULT_PRECISION), unit: shown.unit };
}

/** One row of a `distance_to_level_uT` object. */
export interface DistanceToLevelRow {
  /** The level in µT, parsed from the key. */
  level: number;
  /** `"10 µT"` — the key is `str(float(level))` server-side, so `"10.0"` is tidied. */
  label: string;
  /** Metres, or `null` when the field never fell below this level. */
  metres: number | null;
  /** `"2.35 m"`, or `"—"` when `metres` is null. */
  text: string;
}

/**
 * `distance_to_level_uT` rows: `{ "10.0": 2.35 }` → `[{ level: 10, text: "2.35 m" }]`,
 * sorted by level. Returns `[]` when the value is not a level→metres object.
 *
 * A `null` value means the radial profile never fell below that level inside
 * `r_AC..r_max`; a value equal to `r_AC` means it was already below it at the
 * cable surface. Both come back as a row so the level is still listed.
 */
export function formatDistanceToLevel(
  value: unknown,
  precision = 3,
  prefs: UnitPrefs = getUnitPrefs(),
): DistanceToLevelRow[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>)
    .map(([key, metres]) => {
      const level = Number(key);
      const numeric =
        typeof metres === "number" && Number.isFinite(metres) ? metres : null;
      const shown = displayValue(level, UT, prefs);
      return {
        level,
        label: Number.isFinite(level) ? `${fmtNum(shown.value)} ${shown.unit}` : `${key} ${UT}`,
        metres: numeric,
        text: formatValue(numeric, "m", precision),
      };
    })
    .filter((row) => Number.isFinite(row.level))
    .sort((a, b) => a.level - b.level);
}

/**
 * Label + formatted text for one backend result key.
 *
 * Unknown keys degrade to a humanised label with no unit, so a new backend
 * field never renders as a raw snake_case key with a wrong unit beside it.
 */
export function formatResult(key: string, value: unknown): { label: string; text: string } {
  const field = resultField(key);

  if (field.kind === "count" && typeof value === "number" && Number.isFinite(value)) {
    return { label: field.label, text: Math.round(value).toLocaleString() };
  }

  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const rows = formatDistanceToLevel(value, field.precision ?? 3);
    if (rows.length) {
      return {
        label: field.label,
        text: rows.map((r) => `${r.label}: ${r.text}`).join("; "),
      };
    }
    return { label: field.label, text: "—" };
  }

  if (Array.isArray(value)) {
    const unit = displayValue(0, field.unit).unit;
    const shown = (v: unknown) => (typeof v === "number" ? displayValue(v, field.unit).value : v);
    return {
      label: field.label,
      text: value.length
        ? value.map((v) => formatValue(shown(v), "", field.precision)).join(", ") + (unit ? ` ${unit}` : "")
        : "—",
    };
  }

  return {
    label: field.label,
    text: formatValue(value, field.unit, field.precision ?? DEFAULT_PRECISION),
  };
}
