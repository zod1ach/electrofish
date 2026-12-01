/**
 * Analyses catalogue for the Run Builder.
 *
 * One entry per analysis, each with its option schema. The catalogue is the
 * single source of truth for which analyses apply
 * to which input, what options they take, and what their defaults are.
 */

import type { ProjectFile } from "@/types/project-files";
import type { AnalysisId, RunOptions, RunSnapshot } from "@/types/runs";
import { isBatchSnapshot, type RunInputRef } from "@/lib/run-snapshot";
import { EARTH_FIELD_REQUIRED, includesEarthField } from "@/lib/earth-field";

/* ── Option field schema ── */

export interface OptionChoice {
  value: string;
  label: string;
}

/**
 * One knob in the OPTIONS section.
 *
 * `type` decides both the control and the client-side validation:
 * - `number` — underline input, must parse as a finite number, honours
 *   `min`/`max`. Use it only when a value is always required.
 * - `select` — the dark Radix `Select`, value always a string.
 * - `date`   — underline input validated as `DD/MM/YYYY`; an out-of-window
 *   default is replaced by today when the analysis is chosen.
 * - `text`   — free text passed through verbatim. Used for the two kinds of
 *   value a `number` field cannot express: a **blank meaning "let the backend
 *   choose"** (`z_pos`, `pole_spacing`) and a **comma/semicolon/space list**
 *   (`levels_uT`). The client does not validate these; the backend's pydantic
 *   models and `param_defs` do, and `lib/http.ts` turns a rejection into a
 *   readable `ApiError.message`.
 *
 * `default` is what `defaultOptions()` emits. For a `text` field a default of
 * `""` is deliberate: `run_engine.forward_options` skips blank values, so the
 * parameter never reaches the params model and its own default applies.
 */
export interface OptionField {
  key: string;
  label: string;
  /** `segments`: installation stretches along a route, edited as a table and stored as text. */
  type: "number" | "select" | "date" | "text" | "segments";
  unit?: string;
  default: string | number;
  options?: OptionChoice[];
  min?: number;
  max?: number;
  step?: number;
  help?: string;
  /** Shown in an empty text box; "Auto" when the default is blank and this is unset. */
  placeholder?: string;
  /** Shown in basic mode. Fields without it keep their default there and are still sent. */
  basic?: boolean;
  /**
   * Only concerns the Earth's field (a DC cross-section's anomaly levels and
   * direction threshold): hidden when the DC cable leaves the field out.
   */
  earthOnly?: boolean;
}

export interface SecondarySpec {
  /** Human label, e.g. "WMM line file". */
  label: string;
  /** Which project files may be picked as the secondary input. */
  accepts: (file: ProjectFile) => boolean;
  /** Shown when no file matches. */
  emptyHint: string;
  /** What the file is used for, shown under the picker. */
  purpose: string;
}

/**
 * One entry in the `references` list of an `AnalysisDef`.
 *
 * `url` is optional and, today, always absent: the app ships offline and none
 * of the sources behind the ported MATLAB have been supplied yet.
 */
export interface AnalysisReference {
  text: string;
  url?: string;
}

export interface AnalysisDef {
  id: AnalysisId;
  label: string;
  description: string;
  accepts: (input: RunInputRef) => boolean;
  needsSecondary?: SecondarySpec;
  options: OptionField[];
  /** Backend path shown in the status strip / log. */
  endpointLabel: string;
  /** Offered in basic mode. Analyses without it are listed in advanced mode only. */
  basic?: boolean;
  /**
   * Needs the background geomagnetic field: a DC cable file that leaves it
   * out is listed as unavailable, with `EARTH_FIELD_REQUIRED` as the reason.
   */
  needsEarthField?: boolean;

  /* ── "About this model" ──
   *
   * `description` is the one line the dropdown shows: what the analysis
   * produces. The three fields below are the long form rendered by
   * `run-about-model.tsx`, and they are written from `docs/models.md`, which
   * was in turn written by reading the implementation. Keep the two in step.
   *
   * **Do not invent citations.** `docs/models.md` leaves every reference block
   * as a TODO because only the physics authors can say which papers and
   * standards the ported MATLAB implements. Those TODOs are carried through
   * here as "to be added" lines. A
   * fabricated citation in a research tool is worse than no citation at all.
   */

  /** What the analysis computes and how, in plain language. */
  method?: string;
  /** The load-bearing assumptions — the ones that decide whether a result is usable. */
  assumptions?: string[];
  /** Sources, or an explicit statement that a source has not been supplied. */
  references?: AnalysisReference[];
}

/** Stands in for a citation nobody has supplied yet. Never guess one. */
const NO_REFERENCE = "reference to be added";

/** Pointer to the long-form notes that back these panels. */
const modelsDoc = (section: string): AnalysisReference => ({
  text: `Full notes, including the open questions: docs/models.md ${section}`,
});

/* ── Shared option fragments ── */

/**
 * Map mesh presets (backend `calculations/mesh.py`). The maps are
 * computed on a graded polar mesh: rings a fraction of a millimetre apart at
 * the cable surface, spreading out with distance, so the field near the cable
 * is resolved without paying for that density across the whole window. The
 * renderer samples the mesh at screen resolution, so no mesh cells show.
 * "fine" is the default for single runs; batches default to "standard".
 */
export const MESH_PRESETS: OptionChoice[] = [
  { value: "standard", label: "Standard (fastest)" },
  { value: "fine", label: "Fine (recommended)" },
  { value: "ultra", label: "Ultra (finest, slow)" },
];

export const COLORSCALES: OptionChoice[] = [
  { value: "viridis", label: "Viridis" },
  { value: "inferno", label: "Inferno" },
  { value: "magma", label: "Magma" },
  { value: "plasma", label: "Plasma" },
  { value: "cividis", label: "Cividis" },
];

export const WMM_RESOLUTIONS: OptionChoice[] = [
  { value: "0.25", label: "Fine (0.25°)" },
  { value: "0.5", label: "Standard (0.5°)" },
  { value: "1", label: "Coarse (1.0°)" },
];

/** Above this many WMM point lookups the run is blocked. */
export const WMM_LOOKUP_LIMIT = 10000;

function meshField(def: "standard" | "fine" | "ultra"): OptionField {
  return {
    key: "mesh",
    label: "Mesh",
    type: "select",
    default: def,
    options: MESH_PRESETS,
    help:
      "Finest at the cable surface, coarser further out. HVAC: standard ≈ 37k points (≈1 s), fine ≈ 150k (≈3 s), ultra ≈ 590k (≈11 s).",
  };
}

const PLOT_WINDOW_FIELDS: OptionField[] = [
  { key: "x_min", label: "X min", type: "number", unit: "m", default: -1, step: 0.1 },
  { key: "x_max", label: "X max", type: "number", unit: "m", default: 1, step: 0.1 },
  { key: "y_min", label: "Y min", type: "number", unit: "m", default: -1, step: 0.1 },
  { key: "y_max", label: "Y max", type: "number", unit: "m", default: 1, step: 0.1 },
];

const COLORSCALE_FIELD: OptionField = {
  key: "colorscale",
  label: "Colour scale",
  type: "select",
  default: "viridis",
  options: COLORSCALES,
};

/* ── Shared fields for backend model parameters ── */

/**
 * Field levels to report a distance for (`distance_to_level_uT`).
 *
 * Accepted by the backend as commas, semicolons or spaces; at most 8 levels,
 * deduped and sorted. Left blank the run falls back to 1/10/100 µT, so the
 * default spells that list out rather than hiding it behind an empty box.
 */
const LEVELS_FIELD: OptionField = {
  key: "levels_uT",
  label: "|B| levels",
  type: "text",
  unit: "µT",
  default: "1, 10, 100",
  help: "Reach, seabed width and height for each. Up to 8. Blank uses 1, 10, 100.",
};

/** |E| levels for the same tables (HVAC `levels_uVm`). Blank: none. */
const E_LEVELS_FIELD: OptionField = {
  key: "levels_uVm",
  label: "|E| levels",
  type: "text",
  unit: "µV/m",
  default: "",
  help: "Reach, seabed width and height for each, e.g. 0.5, 5. Blank: none.",
  placeholder: "None",
};

/** Seabed to sea surface: where the line straight up from the seabed stops. */
const WATER_DEPTH_FIELD: OptionField = {
  key: "water_depth",
  label: "Water depth",
  type: "text",
  unit: "m",
  default: "",
  help: "Seabed to sea surface. Blank: the field above the cable runs to r max.",
  placeholder: "None",
};

/** The direction change the disturbed seabed width is measured at (DC). */
const ANGLE_THRESHOLD_FIELD: OptionField = {
  key: "angle_threshold",
  label: "Disturbed width at",
  type: "number",
  unit: "°",
  default: 1,
  min: 0.01,
  max: 179,
  step: 0.5,
  help: "Direction change that counts as disturbed.",
  earthOnly: true,
};

/** Scalar anomaly levels |ΔF| (DC `anomaly_levels_nT`). */
const ANOMALY_LEVELS_FIELD: OptionField = {
  key: "anomaly_levels_nT",
  label: "|ΔF| levels",
  type: "text",
  unit: "nT",
  default: "1, 5, 10, 50",
  help: "Magnetometer anomaly levels. Up to 8. Blank uses 1, 5, 10, 50.",
  earthOnly: true,
};

/** What the heatmaps show besides the resultant magnitude. */
const FIELD_OUTPUT_HVAC: OptionField = {
  key: "field_output",
  label: "Field output",
  type: "select",
  default: "resultant",
  options: [
    { value: "resultant", label: "Resultant" },
    { value: "components", label: "Components (|Bx|, |By|, |Bz|)" },
    { value: "ellipse", label: "Ellipse (polarisation axes)" },
  ],
  help: "Extra B maps beside the magnitude.",
};

const FIELD_OUTPUT_DC: OptionField = {
  key: "field_output",
  label: "Field output",
  type: "select",
  default: "resultant",
  options: [
    { value: "resultant", label: "Resultant" },
    { value: "components", label: "Components" },
  ],
  help: "Components adds signed Bx and By maps.",
};

/*
 * The bipole pole spacing is set on the DC cable form, not here: it is a
 * property of the cable. Older runs may still carry `pole_spacing` in their
 * options; the backend still honours it when the file has none.
 */

/**
 * Currents to draw one profile curve each for — main_code_field_plots.m draws
 * its line plots for a list of currents (600, 800, 1000 A for AC).
 */
const PROFILE_CURRENTS_FIELD: OptionField = {
  key: "profile_currents",
  label: "Profile currents",
  type: "text",
  unit: "A",
  default: "",
  help: "One curve per current, e.g. 600, 800, 1000. Blank: the cable's own current.",
  placeholder: "Cable current",
};

/* ── Input predicates ── */

const isFileOf =
  (category: ProjectFile["category"], subType: ProjectFile["sub_type"]) =>
  (input: RunInputRef): boolean =>
    input.kind === "file" &&
    input.file.category === category &&
    input.file.sub_type === subType;

export const isWmmLineFile = (file: ProjectFile): boolean =>
  file.category === "wmm" && file.sub_type === "line";

export const isWmmGridFile = (file: ProjectFile): boolean =>
  file.category === "wmm" && file.sub_type === "grid";

/** Grid points of an area map: both bounds included, as the backend lays them out. */
export function estimateAreaNodes(
  snapshot: RunSnapshot | null | undefined,
  resolution: number | string,
): number {
  if (!snapshot || isBatchSnapshot(snapshot)) return 0;
  const res = typeof resolution === "number" ? resolution : Number(resolution);
  if (!Number.isFinite(res) || res <= 0) return 0;
  const value = (key: string) => {
    const n = Number(snapshot.params[key]);
    return Number.isFinite(n) ? n : null;
  };
  const lon0 = value("lon0");
  const lon1 = value("lon1");
  const lat0 = value("lat0");
  const lat1 = value("lat1");
  if (lon0 === null || lon1 === null || lat0 === null || lat1 === null || lon1 <= lon0 || lat1 <= lat0) return 0;
  const nLon = Math.max(2, Math.round((lon1 - lon0) / res) + 1);
  const nLat = Math.max(2, Math.round((lat1 - lat0) / res) + 1);
  return nLon * nLat;
}

/** Grid points one area map may compute (`dc_area_map.MAX_NODES`). */
export const AREA_MAP_NODE_LIMIT = 10000;

/* ── Shared "About this model" fragments ── */

/** True of every WMM lookup, whether it is a grid or a transect. */
const WMM_ASSUMPTIONS: string[] = [
  "WMM2025 coefficients, valid 01/01/2025 – 31/12/2029. A date outside that window is rejected with a message rather than silently extrapolated, and the run's provenance card records the model and its life span.",
  "Altitude is fixed at 0 — sea level on the ellipsoid surface.",
  "The WMM is the main field plus secular variation only: no crustal anomalies, no external ionospheric or magnetospheric fields, no diurnal or storm-time variation. The model's stated uncertainty, not the resolution you choose, is the relevant error bar.",
  "Each point is an independent lookup. No interpolation between points is used for the reported values.",
];

const WMM_REFERENCES: AnalysisReference[] = [
  {
    text: `The formal WMM2025 citation (NOAA NCEI / BGS technical report) and the uncertainty figures to quote alongside F, D and I — ${NO_REFERENCE}.`,
  },
  {
    text: `pygeomag is checked against one published NOAA WMM2025 value in the backend test suite; confirmation that this is the value the group wants to rely on — ${NO_REFERENCE}.`,
  },
];

/* ── The catalogue ──
 *
 * `AnalysisDef` has no grouping, so options are ordered instead: the ones
 * every run touches (grid, window, profile range) come first, then the
 * geometry the backend would otherwise choose, then the reporting options
 * (levels, field output) and finally the purely visual colour scale.
 */

export const ANALYSES: AnalysisDef[] = [
  {
    id: "hvac-cross-section",
    basic: true,
    label: "Cross-section field map",
    description: "B and E over a cross-section of the HVAC cable, and along, around and away from it.",
    accepts: isFileOf("cable", "hvac"),
    endpointLabel: "/api/hvac-nonmag/calculate",
    method:
      "The three-core AC cable is modelled as three current-carrying helices of radius a = s / √3 (s being the conductor spacing) wound at conductor lay length p_c, carrying balanced currents at 0, 2π/3 and 4π/3. The phase currents are first scaled by the complex sheath reduction factor R_s / (R_s + jX_s), then the cylindrical components of B are summed over 10 harmonics using modified Bessel functions Iₙ and Kₙ. The electric field is E = −∇V − jωA: the induced part from the vector potential plus a scalar potential whose coefficients are fixed at the cable surface. Beside the cross-section maps the run plots |B| and |E| against distance from the cable surface on both sides (with a worst-case |B| envelope over one lay length), around the cable on a circle (the cable surface by default), and along the cable over one lay length, one curve per requested current, plus the distance at which |B| first falls below each level. Over one whole lay length (the field pattern turns with z, so a point sees every value on its ring about the axis) it reports how far each |B| and |E| level reaches in any direction, the width of seabed at or above it (the seabed being the burial depth above the cable centre, or the cable's base when it lies on the seabed), and |B| and |E| straight up from the seabed to the sea surface. A buried cable adds the seabed line to the maps and |B| and |E| along the seabed. If the cable has magnetic armour, the armoured solver runs instead: the same sums with a per-harmonic armour reduction factor, built from a complex relative permeability, a fitted transverse permeability, a longitudinal permeability diluted by the wire area, and an equivalent armour thickness derived from the wire geometry. All of this follows the group's MATLAB code (main_code_field_plots.m and its functions) and is checked against it in the backend test suite.",
    assumptions: [
      "Infinite, straight, uniformly helical cable — no terminations, joints or bends.",
      "Balanced three-phase currents of equal magnitude, sinusoidal steady state at a single frequency. No supply harmonics, no unbalance.",
      "Free space outside the cable: no seawater, seabed or burial layer is modelled, so there is no eddy-current screening from the environment and no attenuation with distance. The result is conservative for a buried or submerged cable. Burial only places the seabed line and the along-seabed profile. The sediment is not given any electrical properties.",
      "The sheath is a scalar reduction factor on the phase currents, not a distributed eddy-current solution.",
      "The harmonic sum is truncated at 10 harmonics, as in the MATLAB code. Convergence is not checked at runtime, and the truncation error is largest near the cable surface where the higher harmonics matter most.",
      "The supply frequency is 50 or 60 Hz.",
      "The map is evaluated at one axial position z (default p_c/2, shown in the plot subtitle). The radial envelope, the worst-case reach and the seabed and above-the-cable figures cover the whole lay length.",
      "With magnetic armour ON: the armour is a homogenised layer of round wires, not individually resolved, with a single complex relative permeability (default 100 − 50j) independent of field strength — no saturation and no hysteresis curve, so high-current cases where the armour would saturate are not represented.",
      "The armour lay angle uses β_a = atan(πd_A/p_A) + lay_factor·atan(πd_A/p_c), with lay_factor −1 for unilay and +1 for counterlay. Both armour functions in the group's MATLAB code use this sign.",
    ],
    references: [
      {
        text: `Source MATLAB routines B_three_helices.m and A_three_helices.m, and the publication behind the three-helix Bessel-series solution — ${NO_REFERENCE}.`,
      },
      { text: `Origin of the sheath reduction expression (sheath_reduction_factor.m) — ${NO_REFERENCE}.` },
      {
        text: `Armour: the publication behind the fitted transverse permeability and the equivalent-thickness formula (armour_reduction_factor_n.m, "Method 2"), and the defaults µr = 100 − 50j and σ = 4.03 × 10⁶ S/m — ${NO_REFERENCE}.`,
      },
      { text: `Validation against measured or FEA data — ${NO_REFERENCE}.` },
      modelsDoc("§1a, §1b"),
    ],
    options: [
      meshField("fine"),
      ...PLOT_WINDOW_FIELDS,
      { key: "r_max", label: "Radial profile r max", type: "number", unit: "m", default: 3, min: 0, step: 0.5 },
      {
        key: "z_pos",
        label: "Axial plane z",
        type: "text",
        unit: "m",
        default: "",
        help: "Blank uses half a lay length.",
      },
      {
        key: "r_azimuthal",
        label: "Azimuthal radius",
        type: "text",
        unit: "m",
        default: "",
        help: "Circle for the around-the-cable plots. Blank: the cable surface.",
        placeholder: "Cable surface",
      },
      PROFILE_CURRENTS_FIELD,
      LEVELS_FIELD,
      E_LEVELS_FIELD,
      WATER_DEPTH_FIELD,
      FIELD_OUTPUT_HVAC,
      COLORSCALE_FIELD,
    ],
  },
  {
    id: "dc-cross-section",
    basic: true,
    label: "Cross-section field map",
    description: "Cable field and Earth-field magnitude and direction perturbation, for a bipole, monopole or monopole with return.",
    accepts: isFileOf("cable", "dc_bipole"),
    endpointLabel: "/api/dc-bipole/calculate",
    method:
      "The cable is a bipole (two conductors carrying ±I_DC, touching unless a pole spacing is given, with an optional second circuit), a monopole (one conductor, the current returning through the sea or an electrode), or a monopole with a separate, smaller return cable carrying −I_DC. The field is the superposition of the Ampère line-source field B = µ₀I/(2πρ) from each conductor, with points inside a conductor masked out. The Earth-field vector is rotated into cable coordinates using the cable bearing and slope and added to the cable field. The run maps the magnitude perturbation log₁₀(|B_total| / |B_earth|) with the line where the cable field equals the Earth field, the direction perturbation (the angle between the total and the undisturbed Earth field, 0–180°), and the anomaly in nT. Plots |B| against distance from the cable surface on both sides, one curve per requested current. And shows how the Earth's field lines up with the cable on a compass. It maps the scalar anomaly ΔF = |B_total| − |B_earth| a total-field magnetometer reads, and its gradient. Reports how far each level of |B| and |ΔF| reaches in any direction and how wide a stretch of seabed is at or above it, or turned by at least the threshold. Plots the field straight up from the seabed, with the compass deviation when a water depth is given. And draws how the largest effect changes with the cable's heading at the same site. A buried cable adds the seabed line and the field and direction change along the seabed. This follows the DC section of the group's main_code_field_plots.m.",
    assumptions: [
      "Infinite straight parallel conductors: the field is two-dimensional. Route curvature, depth changes and end effects are not in this analysis — use the route profile for those.",
      "Steady DC: no ripple, no harmonic content, no transient. Nothing is induced in the sea or seabed, and there is no screening by the surrounding medium.",
      "For a monopole the return path (sea or electrode) carries no field in this model: only the cable conductor is a source. With a return cable, the whole current returns in it.",
      "The Earth field is uniform over the whole cross-section window and constant in time: one WMM evaluation per run, at one date.",
      "The direction perturbation is the full 3-D angle between the total and the Earth field. It is not split into declination and inclination changes.",
    ],
    references: [
      {
        text: `Whether the bipole superposition treatment has a preferred citation or is taken as textbook Ampère — ${NO_REFERENCE}.`,
      },
      {
        text: `Provenance of the default cable bearing 15.119° and the default Earth-field components 9578 / 2588 / 53601 nT (which survey or site) — ${NO_REFERENCE}.`,
      },
      {
        text: `The guidance behind the log₁₀ perturbation-ratio presentation, and any standard followed for compass-deviation assessment near HVDC cables — ${NO_REFERENCE}.`,
      },
      modelsDoc("§2"),
    ],
    options: [
      meshField("fine"),
      ...PLOT_WINDOW_FIELDS,
      {
        key: "r_max",
        label: "Radial profile r max",
        type: "number",
        unit: "m",
        default: 50,
        min: 0,
        step: 5,
        help: "Profile range, not the map window.",
      },
      PROFILE_CURRENTS_FIELD,
      LEVELS_FIELD,
      ANOMALY_LEVELS_FIELD,
      ANGLE_THRESHOLD_FIELD,
      WATER_DEPTH_FIELD,
      FIELD_OUTPUT_DC,
      COLORSCALE_FIELD,
    ],
  },
  {
    id: "dc-route-profile",
    label: "Route profile",
    description:
      "A DC cable along a WMM line: how it disturbs the Earth's field at the seabed and the sea surface, over the whole route.",
    accepts: isFileOf("cable", "dc_bipole"),
    needsEarthField: true,
    needsSecondary: {
      label: "WMM line file",
      accepts: isWmmLineFile,
      emptyHint: "Create a WMM line file first",
      purpose: "Provides the geographic route for the profile.",
    },
    endpointLabel: "/api/cable-3d/calculate",
    method:
      "The route is resampled every step_size metres along great circles (haversine distances on a sphere of the IUGG mean radius). At each sample the WMM gives the Earth's field, the cable heading comes from the local route direction (or the file's cable azimuth), and the built-in world relief model gives the seabed elevation, from which the water depth and the cable's slope follow. Each sample is then a DC cross-section with those inputs — the same conductors, line-current field and rotation into the cable frame as the cross-section analysis. Along a line across the cable at the seabed, and at the sea surface above it, the run records how much the field's direction and strength change, the compass deviation a vessel would see and the cable's own field, giving corridor maps over the whole route. The cable's peak field is taken on the conductor surfaces, where it is largest. At every level it also records the scalar anomaly ΔF, the change in the total-field intensity a magnetometer records. Stretches of the route can be buried at their own depth, laid on the seabed or covered by rock, a third sensor level can be added at a height above the seabed or a depth below the surface, and the route is summarised stretch by stretch from every sample.",
    assumptions: [
      "Everything the DC cross-section assumes applies at each sample: the cable is locally straight and infinite, so bends are ignored within a sample. That holds where the bend radius is much larger than the distances looked at.",
      "The seabed is level across the cable at each sample (no cross-slope). Its elevation comes from a global 60 arc-second grid (about 1.8 km), so smaller features, and the steepness of short slopes, are smoothed out.",
      "Water depth is measured from mean sea level. Tides are ignored. Samples on land have no sea surface.",
      "One WMM evaluation per sample at a single date. Crustal anomalies and diurnal or storm-time variation are not modelled.",
      "Sample spacing is uniform, so features shorter than the step are missed. The corridor maps show at most 480 positions along the route.",
      "Over a rock berm the seabed line is taken level across the corridor at the top of the rock, which overstates the field a little beyond the berm's edges.",
    ],
    references: [
      {
        text: "Bathymetry: NOAA National Centers for Environmental Information (2022), ETOPO 2022 Global Relief Model, doi:10.25921/fd45-gt74 (public domain).",
      },
      {
        text: `Whether the resampling and bearing convention match the group's MATLAB route tool, and which version — ${NO_REFERENCE}.`,
      },
      { text: `The reference-ring convention (why 1 m) — ${NO_REFERENCE}.` },
      modelsDoc("§3"),
    ],
    options: [
      {
        key: "step_size",
        label: "Step size",
        type: "number",
        unit: "m",
        default: 100,
        min: 1,
        step: 10,
        help: "Distance between route samples.",
      },
      {
        key: "bathymetry",
        label: "Seabed depth",
        type: "select",
        default: "global",
        options: [
          { value: "global", label: "World bathymetry" },
          { value: "none", label: "Fixed depth" },
        ],
        help: "World bathymetry is NOAA ETOPO 2022, built in.",
      },
      {
        key: "water_depth",
        label: "Water depth",
        type: "text",
        unit: "m",
        default: "",
        help: "With a fixed depth. Blank: no sea-surface results.",
        placeholder: "None",
      },
      {
        key: "seabed_half_width",
        label: "Seabed corridor",
        type: "text",
        unit: "m",
        default: "",
        help: "Half-width either side of the cable. Blank: automatic.",
      },
      {
        key: "surface_half_width",
        label: "Surface corridor",
        type: "text",
        unit: "m",
        default: "",
        help: "Half-width at the sea surface. Blank: automatic.",
      },
      {
        key: "angle_threshold",
        label: "Disturbed width at",
        type: "number",
        unit: "°",
        default: 1,
        min: 0.01,
        max: 179,
        step: 0.5,
        help: "Direction change that counts as disturbed.",
      },
      {
        key: "sensor_height",
        label: "Sensor level",
        type: "text",
        unit: "m",
        default: "",
        help: "A third level for the corridors, such as a magnetometer or an AUV. Blank: none.",
        placeholder: "None",
      },
      {
        key: "sensor_reference",
        label: "Sensor level from",
        type: "select",
        default: "seabed",
        options: [
          { value: "seabed", label: "Above the seabed" },
          { value: "surface", label: "Below the surface" },
        ],
        help: "What the sensor level is measured from.",
      },
      {
        key: "summary_bin_km",
        label: "Summary stretches",
        type: "number",
        unit: "km",
        default: 1,
        min: 0.1,
        step: 0.5,
        help: "Length of each row of the summary by distance.",
      },
      {
        key: "cover_segments",
        label: "Installation along the route",
        type: "segments",
        default: "",
        help: "Stretches buried at another depth, laid on the seabed or under rock. Elsewhere the cable file's burial applies.",
      },
      {
        key: "eval_distance",
        label: "Reference ring",
        type: "number",
        unit: "m",
        default: 1,
        min: 0.01,
        step: 0.5,
        help: "Radius from the cable axis.",
      },
      {
        key: "bearing_mode",
        label: "Cable bearing",
        type: "select",
        default: "route",
        options: [
          { value: "route", label: "From route" },
          { value: "fixed", label: "Fixed angle" },
        ],
        help: "Fixed uses the file's cable azimuth and inclination.",
      },
      { key: "date", label: "Date", type: "date", unit: "DD/MM/YYYY", default: "", help: "Defaults to the cable file date." },
    ],
  },
  {
    id: "dc-area-map",
    label: "Area map",
    description:
      "A DC cable laid anywhere in a WMM grid's area: compass deviation, disturbed seabed width and the cable's field at every point, for its own heading or the worst one.",
    accepts: isFileOf("cable", "dc_bipole"),
    needsEarthField: true,
    needsSecondary: {
      label: "WMM grid file",
      accepts: isWmmGridFile,
      emptyHint: "Create a WMM grid file first",
      purpose: "Provides the area: the cable is placed at every grid point inside its bounds.",
    },
    endpointLabel: "/api/dc-area-map/calculate",
    method:
      "Lays the cable level on the seabed at every point of a longitude/latitude grid over the WMM grid file's area. At each point the WMM gives the Earth's field and the built-in world relief model the water depth, and the point is treated exactly as one sample of a route profile: the same conductors and line-current field, the same rotation of the Earth's field into the cable frame, the same lines across the cable at the seabed and at the sea surface. Along those lines it records the largest change in the field's direction at the seabed and the width of seabed where that change passes the threshold, the largest compass deviation at the sea surface, the cable's own field there, and the largest change of the total-field intensity (the scalar anomaly ΔF) at both levels. With the worst heading, bearings 0–360° are tried at each point and the largest value is kept, with the bearing that gave it: a map for siting a route before its line is drawn.",
    assumptions: [
      "Everything the DC cross-section assumes applies at each point: a straight, infinitely long cable carrying a steady current, with the field of each conductor that of a line current.",
      "The cable lies level (no slope along it) and the seabed is level across it.",
      "Water depth comes from a global 60 arc-second grid (about 1.8 km). Within a few kilometres of a coast it is unreliable, so sea-surface values are left out where the water is shallower than the chosen limit (10 m by default).",
      "One WMM evaluation per grid point at a single date, at sea level. Crustal anomalies and time variation are not modelled.",
      "The worst heading is the largest value over the bearings tried. With a coarse step a narrow worst case can fall between two bearings.",
    ],
    references: [
      {
        text: "Bathymetry: NOAA National Centers for Environmental Information (2022), ETOPO 2022 Global Relief Model, doi:10.25921/fd45-gt74 (public domain).",
      },
      ...WMM_REFERENCES,
      modelsDoc("§3b"),
    ],
    options: [
      {
        key: "resolution",
        label: "Resolution",
        type: "select",
        unit: "°",
        default: "0.1",
        options: [
          { value: "0.05", label: "Fine (0.05°)" },
          { value: "0.1", label: "Standard (0.1°)" },
          { value: "0.25", label: "Coarse (0.25°)" },
          { value: "0.5", label: "Overview (0.5°)" },
        ],
        help: "Spacing of the grid points. At most 10,000 points.",
      },
      {
        key: "heading_mode",
        label: "Cable heading",
        type: "select",
        default: "worst",
        options: [
          { value: "worst", label: "Worst at each point" },
          { value: "fixed", label: "The file's cable azimuth" },
        ],
        help: "Worst tries every bearing at each point and keeps the largest value.",
      },
      {
        key: "heading_step",
        label: "Bearings every",
        type: "select",
        unit: "°",
        default: "10",
        options: [
          { value: "5", label: "5°" },
          { value: "10", label: "10°" },
          { value: "15", label: "15°" },
          { value: "30", label: "30°" },
        ],
        help: "Step of the bearings tried for the worst heading.",
      },
      {
        key: "bathymetry",
        label: "Seabed depth",
        type: "select",
        default: "global",
        options: [
          { value: "global", label: "World bathymetry" },
          { value: "none", label: "Fixed depth" },
        ],
        help: "World bathymetry is NOAA ETOPO 2022, built in.",
      },
      {
        key: "water_depth",
        label: "Water depth",
        type: "text",
        unit: "m",
        default: "",
        help: "With a fixed depth. Blank: no sea-surface results.",
        placeholder: "None",
      },
      {
        key: "min_water_depth",
        label: "Shallowest water mapped",
        type: "number",
        unit: "m",
        default: 10,
        min: 0,
        step: 5,
        help: "Sea-surface values are left out in shallower water.",
      },
      {
        key: "angle_threshold",
        label: "Disturbed width at",
        type: "number",
        unit: "°",
        default: 1,
        min: 0.01,
        max: 179,
        step: 0.5,
        help: "Direction change that counts as disturbed.",
      },
      {
        key: "seabed_half_width",
        label: "Seabed corridor",
        type: "text",
        unit: "m",
        default: "",
        help: "Half-width either side of the cable. Blank: automatic.",
      },
      {
        key: "surface_half_width",
        label: "Surface corridor",
        type: "text",
        unit: "m",
        default: "",
        help: "Half-width at the sea surface. Blank: automatic.",
      },
      { key: "date", label: "Date", type: "date", unit: "DD/MM/YYYY", default: "", help: "Defaults to the cable file date." },
    ],
  },
  {
    id: "bathymetry-map",
    basic: true,
    label: "Bathymetry map",
    description: "Seabed and land elevation over the area, from the built-in world bathymetry.",
    accepts: (input) => input.kind === "file" && input.file.category === "bathymetry",
    endpointLabel: "/api/bathymetry/patch",
    method:
      "Samples the built-in world relief model, NOAA's ETOPO 2022 at 60 arc seconds (about 1.8 km), on a regular longitude/latitude grid over the file's area, bilinearly between the model's nodes. It returns the elevation as a map — negative below sea level — with the lowest and highest points, the share of the area under the sea and the mean water depth.",
    assumptions: [
      "The model's own resolution limits what can be seen: features smaller than about 2 km, and the steepness of short slopes, are smoothed out. Finer grids do not add detail beyond it.",
      "Elevations are relative to mean sea level (the EGM2008 geoid) and rounded to whole metres. Tides are not modelled.",
    ],
    references: [
      {
        text: "NOAA National Centers for Environmental Information (2022), ETOPO 2022 Global Relief Model, doi:10.25921/fd45-gt74 (public domain).",
      },
      modelsDoc("§7"),
    ],
    options: [
      {
        key: "max_nodes",
        label: "Grid",
        type: "select",
        default: "256",
        options: [
          { value: "128", label: "Coarse (128)" },
          { value: "256", label: "Standard (256)" },
          { value: "512", label: "Fine (512)" },
        ],
        help: "Points along each side.",
      },
    ],
  },
  {
    id: "wmm-grid-map",
    basic: true,
    label: "Geomagnetic grid map",
    description: "F, H, D and I heatmaps over the grid bounding box.",
    accepts: isFileOf("wmm", "grid"),
    endpointLabel: "/api/wmm/grid",
    method:
      "Evaluates the World Magnetic Model, through the pygeomag package, on a regular latitude/longitude grid covering the file's bounding box at the chosen resolution and date. It returns heatmaps of total field intensity F, horizontal intensity H, declination D and inclination I. No cable is involved: this is the undisturbed Earth field.",
    assumptions: WMM_ASSUMPTIONS,
    references: [...WMM_REFERENCES, modelsDoc("§4")],
    options: [
      { key: "resolution", label: "Resolution", type: "select", unit: "°", default: "0.5", options: WMM_RESOLUTIONS },
      { key: "date", label: "Date", type: "date", unit: "DD/MM/YYYY", default: "" },
    ],
  },
  {
    id: "wmm-line-profile",
    basic: true,
    label: "Geomagnetic route profile",
    description: "F, H and D along the interpolated transect.",
    accepts: isFileOf("wmm", "line"),
    endpointLabel: "/api/wmm/line",
    method:
      "The same World Magnetic Model evaluation as the grid map, taken along a transect instead of a grid: the waypoint polyline is resampled to n_points (200 by default), each point is looked up, and F, H and D are plotted against haversine distance along the line.",
    assumptions: [
      ...WMM_ASSUMPTIONS,
      "Waypoints are joined by linear interpolation in latitude and longitude — a rhumb-like path, not a great circle. Over the leg lengths this tool is used for the difference is small, but it is not a geodesic.",
      "Distances are horizontal, spherical-Earth haversine.",
    ],
    references: [...WMM_REFERENCES, modelsDoc("§4, §5")],
    options: [
      { key: "n_points", label: "Points along the line", type: "number", default: 200, min: 2, max: 2000, step: 10 },
      { key: "date", label: "Date", type: "date", unit: "DD/MM/YYYY", default: "" },
    ],
  },
  {
    id: "batch-sweep",
    label: "Batch field sweep",
    description: "Runs every file in the batch and collects peak field values.",
    accepts: (input) => input.kind === "batch",
    endpointLabel: "/api/local-projects/{project_id}/runs",
    method:
      "Not a physics model of its own: an orchestration of one of the analyses above over every file in a batch folder. For each generated file it runs the underlying calculator, records the peak B and peak E, and builds summary charts of peak value against each swept parameter. A location batch additionally sweeps position and date, producing one series per date.",
    assumptions: [
      "Exactly the assumptions of whichever model the batch is built on — the HVAC cross-section (with or without armour), or the DC cross-section.",
      "Each run is independent: no interaction between cables is modelled across a sweep, and a location sweep does not accumulate exposure along the route.",
      "Peak values are maxima over the plotting window actually used, so two runs are only comparable when their windows match. The peaks barely depend on the mesh (HVAC: the cable surface is always sampled; DC: evaluated exactly on the conductor surfaces). The provenance record of each run holds the window and the mesh.",
    ],
    references: [
      {
        text: "No external reference is needed for the sweep itself.",
      },
      modelsDoc("§6"),
    ],
    options: [
      meshField("standard"),
      {
        key: "subset",
        label: "Subset",
        type: "select",
        default: "all",
        options: [{ value: "all", label: "All runs" }],
        help: "Select runs in the batch explorer first.",
      },
    ],
  },
];

/*
 * The options basic mode shows, per analysis. Every other option keeps its
 * default there and is still sent with the run. An analysis absent from this
 * table shows no options in basic mode.
 */
const BASIC_OPTION_KEYS: Partial<Record<AnalysisId, readonly string[]>> = {
  "hvac-cross-section": ["x_min", "x_max", "y_min", "y_max", "levels_uT", "water_depth"],
  "dc-cross-section": ["x_min", "x_max", "y_min", "y_max", "levels_uT", "water_depth"],
  "wmm-grid-map": ["resolution", "date"],
  "wmm-line-profile": ["n_points", "date"],
};

// Copies, not edits: the option fragments are shared between analyses.
for (const def of ANALYSES) {
  const keys = BASIC_OPTION_KEYS[def.id];
  if (!keys) continue;
  def.options = def.options.map((f) => (keys.includes(f.key) ? { ...f, basic: true } : f));
}

/* ── Lookups ── */

export interface ModeFilter {
  /** False in basic mode: only analyses and options marked `basic` are offered. */
  advanced: boolean;
}

/**
 * Analyses that accept this input, in catalogue order. In basic mode
 * (`{ advanced: false }`) only the analyses marked `basic` are listed.
 */
export function analysesFor(
  input: RunInputRef | null | undefined,
  mode: ModeFilter = { advanced: true },
): AnalysisDef[] {
  if (!input) return [];
  return ANALYSES.filter((a) => a.accepts(input) && (mode.advanced || a.basic === true));
}

/** The option fields shown for an analysis in a mode. */
export function visibleOptionFields(
  def: AnalysisDef | null | undefined,
  mode: ModeFilter = { advanced: true },
): OptionField[] {
  if (!def) return [];
  return mode.advanced ? def.options : def.options.filter((f) => f.basic === true);
}

/** True when the input is a DC cable file that leaves the background field out. */
export function inputLeavesOutEarth(snapshot: RunSnapshot | null | undefined): boolean {
  if (!snapshot) return false;
  if (isBatchSnapshot(snapshot)) {
    // Older batch snapshots may hold the base params as a raw JSON string.
    const base: unknown = snapshot.base_params;
    const params = base && typeof base === "object" ? (base as Record<string, unknown>) : null;
    return snapshot.cable_model_type === "dc_bipole" && !includesEarthField(params);
  }
  return snapshot.category === "cable" && snapshot.sub_type === "dc_bipole" && !includesEarthField(snapshot.params);
}

/**
 * Option fields that apply to this input: the Earth-field options of a DC
 * cross-section are left out when the cable leaves the field out.
 */
export function applicableOptionFields(
  fields: readonly OptionField[],
  snapshot: RunSnapshot | null | undefined,
): OptionField[] {
  if (!inputLeavesOutEarth(snapshot)) return [...fields];
  return fields.filter((f) => !f.earthOnly);
}

/**
 * Why an analysis cannot run on this input, or null when it can. Shown in
 * the analysis list instead of letting the run fail after Run.
 */
export function analysisUnavailableReason(
  def: AnalysisDef | null | undefined,
  snapshot: RunSnapshot | null | undefined,
): string | null {
  if (!def?.needsEarthField) return null;
  return inputLeavesOutEarth(snapshot) ? EARTH_FIELD_REQUIRED : null;
}

/** True when the analysis can be offered in basic mode. */
export function isBasicAnalysis(id: AnalysisId | null | undefined): boolean {
  return getAnalysis(id)?.basic === true;
}

export function getAnalysis(id: AnalysisId | null | undefined): AnalysisDef | null {
  if (!id) return null;
  return ANALYSES.find((a) => a.id === id) ?? null;
}

/* ── Defaults ── */

/**
 * Per-analysis fallbacks: option key -> snapshot param keys tried in order.
 * Used so dates, point counts and a cross-section's water depth default to
 * whatever the file already stores.
 */
const SNAPSHOT_FALLBACKS: Partial<Record<AnalysisId, Record<string, string[]>>> = {
  "dc-route-profile": { date: ["wmm_date", "date"] },
  "dc-area-map": { date: ["wmm_date", "date"] },
  "wmm-grid-map": { date: ["date"] },
  "wmm-line-profile": { date: ["date_line", "date"], n_points: ["n_points"] },
  "hvac-cross-section": { water_depth: ["water_depth"] },
  "dc-cross-section": { water_depth: ["water_depth"] },
};

/** Option keys whose snapshot fallback is taken only when it is a positive number. */
const POSITIVE_FALLBACKS = new Set(["water_depth"]);

/**
 * Default option values for an analysis, falling back to snapshot params where defined.
 *
 * A `text` field whose default is `""` is emitted as `""`, not as a number:
 * `run_engine.forward_options` treats a blank as "not supplied", so the
 * backend sees `None` and applies its own default (`z_pos` → `p_c/2`,
 * `pole_spacing` → `2 × r_DC`).
 */
export function defaultOptions(
  def: AnalysisDef | null | undefined,
  snapshot?: RunSnapshot | null,
): RunOptions {
  if (!def) return {};
  const fallbacks = SNAPSHOT_FALLBACKS[def.id] ?? {};
  const params = snapshot && !isBatchSnapshot(snapshot) ? snapshot.params : undefined;

  const out: RunOptions = {};
  for (const field of def.options) {
    let value: string | number = field.default;
    const keys = fallbacks[field.key];
    if (params && keys) {
      for (const key of keys) {
        const raw = params[key];
        if (raw !== undefined && raw !== "") {
          if (POSITIVE_FALLBACKS.has(field.key) && !(Number(raw) > 0)) continue;
          const parsed = field.type === "number" ? Number(raw) : raw;
          if (field.type !== "number" || Number.isFinite(parsed as number)) {
            value = parsed;
            break;
          }
        }
      }
    }
    if (field.type === "select") value = String(value);
    out[field.key] = value;
  }
  return out;
}

/* ── WMM lookup estimate ── */

function num(value: string | undefined): number | null {
  if (value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Number of WMM point lookups a grid run would perform.
 * Mirrors the backend `np.arange(lon0, lon1, resolution)` (end-exclusive).
 * Returns 0 when the bounding box is not readable.
 */
export function estimateWmmLookups(
  snapshot: RunSnapshot | null | undefined,
  resolution: number | string,
): number {
  if (!snapshot || isBatchSnapshot(snapshot)) return 0;
  const res = typeof resolution === "number" ? resolution : Number(resolution);
  if (!Number.isFinite(res) || res <= 0) return 0;

  const lon0 = num(snapshot.params.lon0);
  const lon1 = num(snapshot.params.lon1);
  const lat0 = num(snapshot.params.lat0);
  const lat1 = num(snapshot.params.lat1);
  if (lon0 === null || lon1 === null || lat0 === null || lat1 === null) return 0;

  const nLon = Math.max(0, Math.ceil((lon1 - lon0) / res));
  const nLat = Math.max(0, Math.ceil((lat1 - lat0) / res));
  return nLon * nLat;
}
