/**
 * Shared parameter definitions used across forms and batch wizard.
 * Single source of truth for param key, label, unit, and default value.
 */

export interface ParamDef {
  key: string;
  label: string;
  unit: string;
  default: number | string;
  /**
   * `true` when the form may be saved with this field left blank. Used by the
   * model forms so a param with an empty default (a date the backend resolves
   * for itself) does not block saving a brand-new file.
   */
  optional?: boolean;
  /**
   * The only values the parameter may take. The model forms draw a
   * segmented control instead of a number box: the supply frequency is 50 or
   * 60 Hz, a DC cable is a bipole, a monopole or a monopole with a return.
   */
  choices?: readonly (number | string)[];
  /** `"toggle"`: a yes/no switch stored as the string "true" / "false". */
  kind?: "toggle";
  /**
   * Usual values, in the stored unit. The form shows them under the field and
   * gives a caution (never an error) for a value outside. Falls back to
   * `TYPICAL_RANGES[key]`.
   */
  typical?: { min: number; max: number };
}

/**
 * Typical ranges by parameter key, used when a definition carries no
 * `typical` of its own. Values are in the parameter's stored unit (the `unit`
 * of its definition: metres, amperes, nanotesla and so on). Empty until the
 * ranges are supplied.
 */
export const TYPICAL_RANGES: Record<string, { min: number; max: number }> = {};

/** The typical range for a parameter: its own, else the table's, else none. */
export function typicalRangeOf(param: Pick<ParamDef, "key" | "typical">): { min: number; max: number } | undefined {
  return param.typical ?? TYPICAL_RANGES[param.key];
}

/* ── HVAC Parameters ── */

// The number of harmonics is not a parameter (fixed at 10 in the backend), the
// helix radius is derived from the conductor spacing (helixRadius), the
// frequency is a 50/60 Hz choice, and burial depth is measured from the seabed
// down to the cable centre. The defaults are CIGRE case 8, a 220 kV export
// cable (HVAC_PRESETS).
export const HVAC_CORE_PARAMS: readonly ParamDef[] = [
  { key: "p_c", label: "Conductor Lay Length", unit: "m", default: 2.75 },
  { key: "r_AC", label: "Cable Radius", unit: "m", default: 0.1225 },
  { key: "d_s", label: "Sheath Diameter", unit: "m", default: 0.0958 },
  { key: "R_s", label: "Sheath Resistance", unit: "Ω/m", default: 2.3981512577e-4 },
  { key: "f", label: "Frequency", unit: "Hz", default: 50, choices: [50, 60] },
  { key: "I_AC", label: "Current", unit: "A", default: 1135 },
  { key: "s", label: "Conductor Spacing", unit: "m", default: 0.1046 },
  { key: "buried", label: "Buried", unit: "", default: "false", kind: "toggle" },
  { key: "burial_depth", label: "Burial Depth", unit: "m", default: 1 },
  { key: "water_depth", label: "Water Depth", unit: "m", default: "", optional: true },
] as const;

export const HVAC_MAGNETIC_PARAMS: readonly ParamDef[] = [
  { key: "N", label: "Armour Wires", unit: "", default: 110 },
  { key: "d_f", label: "Wire Diameter", unit: "m", default: 0.0056 },
  { key: "d_A", label: "Armour Diameter", unit: "m", default: 0.2056 },
  { key: "p_A", label: "Armour Lay Length", unit: "m", default: 3.084 },
  { key: "lay_factor", label: "Lay Factor", unit: "", default: -1 },
  { key: "mu_r_real", label: "μr (Real)", unit: "", default: 100 },
  { key: "mu_r_imag", label: "μr (Imag)", unit: "", default: -50 },
  { key: "sigma", label: "Armour Electrical Conductivity", unit: "S/m", default: 4.03e6 },
  // There is no armour thickness parameter (t): the equivalent armour
  // thickness is derived from the wire geometry (see equivalentArmourThickness).
] as const;

/* ── DC Bipole Parameters ── */

// Bipole, monopole and monopole-with-return configurations, the bipole pole
// spacing on the cable itself, and burial. A blank optional length means
// "automatic": touching poles, a return cable of half the main radius, and a
// return cable touching the main one.
export const DC_CABLE_PARAMS: readonly ParamDef[] = [
  { key: "cable_config", label: "Cable Configuration", unit: "", default: "bipole", choices: ["bipole", "monopole", "monopole_return"] },
  { key: "r_DC", label: "Cable Radius", unit: "m", default: 0.0617 },
  { key: "pole_spacing", label: "Pole Spacing", unit: "m", default: "", optional: true },
  { key: "circuit_separation", label: "Circuit Separation", unit: "m", default: "", optional: true },
  { key: "circuit_polarity", label: "Second Circuit Polarity", unit: "", default: "opposite", choices: ["opposite", "same"] },
  { key: "return_radius", label: "Return Cable Radius", unit: "m", default: "", optional: true },
  { key: "return_spacing", label: "Return Cable Spacing", unit: "m", default: "", optional: true },
  { key: "cable_angle", label: "Cable Azimuth (α)", unit: "°", default: 15.119 },
  { key: "cable_slope", label: "Cable Inclination (β)", unit: "°", default: 0 },
  { key: "I_DC", label: "Current", unit: "A", default: 2046 },
  { key: "buried", label: "Buried", unit: "", default: "false", kind: "toggle" },
  { key: "burial_depth", label: "Burial Depth", unit: "m", default: 1 },
  { key: "water_depth", label: "Water Depth", unit: "m", default: "", optional: true },
  // Off: the cable's own field alone. A file without the key includes it
  // (includesEarthField); a new file follows the project mode (dcNewFileValues).
  { key: "include_earth", label: "Include Background Geomagnetic Field", unit: "", default: "true", kind: "toggle" },
] as const;

export const DC_EARTH_PARAMS: readonly ParamDef[] = [
  { key: "B_earth_X", label: "B_EARTH X", unit: "nT", default: 9578 },
  { key: "B_earth_Y", label: "B_EARTH Y", unit: "nT", default: 2588 },
  { key: "B_earth_Z", label: "B_EARTH Z", unit: "nT", default: 53601 },
  // Optional: blank means "let the backend resolve the date", and the Earth
  // field can equally come from the map pin. Never required to save a file.
  { key: "wmm_date", label: "Date", unit: "DD/MM/YYYY", default: "", optional: true },
] as const;

/* ── Helpers ── */

/** Labels for choice values, where the raw value is not already readable. */
export const CHOICE_LABELS: Record<string, string> = {
  "50": "50 Hz",
  "60": "60 Hz",
  bipole: "Bipole",
  monopole: "Monopole",
  monopole_return: "Monopole with return",
  opposite: "Opposite",
  same: "Same",
};

/**
 * What each parameter is, in plain words: its meaning in the model, its unit
 * and a typical value. Shown from the info button next to a field's label.
 * Kept apart from the definitions above so each of those stays on one line.
 */
export const PARAM_HELP: Readonly<Record<string, string>> = {
  /* HVAC cable */
  p_c:
    "Conductor lay length: the length along the cable over which the three helical power cores make one full turn. The field pattern turns with the cores and repeats every lay length, and the maps are drawn at the plane half a lay length along. In metres, typically a few metres (2.75 m by default).",
  r_AC:
    "Outer radius of the whole cable. The maps and profiles start at this surface, and the electric field's boundary condition is applied there. In metres, around 0.1 to 0.15 m for a large three-core cable (122.5 mm by default).",
  d_s:
    "Mean diameter of each core's metallic sheath. It is used only in the sheath reduction factor, through the sheath reactance X_s = 4πf × 10⁻⁷ ln(2s / d_s). In metres (95.8 mm by default).",
  R_s:
    "Electrical resistance of the sheath per metre of cable at its operating temperature. With the sheath reactance it sets the sheath reduction factor R_s / (R_s + jX_s) that scales the phase currents. In ohms per metre, of the order of 10⁻⁴ Ω/m (2.398 × 10⁻⁴ Ω/m by default).",
  f: "Supply frequency: 50 or 60 Hz. It sets the sheath reactance, the eddy currents in a steel armour and the induced electric field.",
  I_AC:
    "Current in each phase conductor. The three phases are balanced, 120° apart, and the fields scale in proportion to it. In amperes, typically several hundred to about 1500 A (1135 A by default).",
  s: "Conductor spacing s: the distance between the axes of adjacent power cores. It is used to compute the helix radius, a = s / √3, the distance from the cable axis to the centre of each core, and the sheath reduction factor, through the sheath reactance X_s = 4πf × 10⁻⁷ ln(2s / d_s). In metres (104.6 mm by default).",
  buried:
    "Whether the cable lies below the seabed. When it does, the seabed is drawn on every cross-section and the field along it is reported. Burial is geometry only: the sediment is given no electrical or magnetic properties.",
  burial_depth:
    "Depth from the seabed down to the cable centre, not to the top of the cable. The seabed line is drawn at this height above the cable. In metres, typically 1 to 3 m for a buried subsea cable (1 m by default).",
  water_depth:
    "Depth of water above the seabed at the cable. Used to draw the sea surface and as the default water depth for a run. Leave blank if it is not known. In metres.",

  /* HVAC armour */
  N: "Number of steel wires in the armour layer. With the wire diameter, the armour diameter and the armour lay length it sets the spacing of the wires and the equivalent armour thickness. Typically around 100 (110 by default).",
  d_f: "Diameter of one armour wire. In metres, typically 4 to 8 mm (5.6 mm by default).",
  d_A: "Mean diameter of the armour layer, through the centres of the wires. In metres. It lies inside the cable's outer diameter (205.6 mm by default).",
  p_A: "Armour lay length: the length along the cable over which each armour wire makes one full turn. It sets the lay angle of the wires. In metres, typically a few metres (3.084 m by default).",
  lay_factor:
    "Direction of the armour lay relative to the power cores: −1 for unilay (the same direction) or +1 for counterlay (the opposite direction). It enters the armour lay angle β = atan(π d_A / p_A) + lay factor × atan(π d_A / p_c).",
  mu_r_real:
    "Real part of the armour steel's relative permeability µr, a pure number: how much more readily the steel carries magnetic flux than free space. Tens to hundreds for armour steel (100 by default).",
  mu_r_imag:
    "Imaginary part of the armour steel's relative permeability, which carries magnetic loss in the steel. It is negative for a lossy steel in this model's sign convention (−50 by default).",
  sigma:
    "Armour electrical conductivity: the electrical conductivity of the armour steel, which sets the eddy currents in the wires. In siemens per metre, a few million S/m for steel (4.03 × 10⁶ S/m by default).",

  /* DC cable */
  cable_config:
    "Bipole: two cables carrying the current out and back (+I and −I). Monopole: one cable, with the current returning through the sea or an electrode, which is not a source of field in this model. Monopole with return: the main cable and a separate, usually smaller, return cable carrying −I.",
  r_DC: "Radius of each cable (of the main cable when there is a separate return cable). The field is evaluated outside it, and touching cables have their centres two radii apart. In metres (60 mm by default).",
  pole_spacing:
    "Centre-to-centre distance between the two cables of a bipole. Blank or 0: touching cables, twice the cable radius apart. In metres, from touching to tens of metres for cables laid apart.",
  circuit_separation:
    "Centre-to-centre distance between two bipole circuits laid side by side. Blank or 0: a single circuit. In metres.",
  circuit_polarity:
    "Pole order of the second circuit relative to the first. Opposite mirrors it, so the two positive poles are the outermost cables. Same repeats it. Used only when there is a second circuit.",
  return_radius: "Radius of the separate return cable. Blank: half the main cable's radius. In metres.",
  return_spacing:
    "Centre-to-centre distance between the main cable and the return cable. Blank: touching, the sum of the two radii. In metres.",
  cable_angle:
    "Cable azimuth α: the compass bearing of the cable axis, measured clockwise from true north (towards east), in degrees from 0 to 360. It sets how the Earth's field lines up with the cable (15.119° by default). In a route profile and an area map it is not typed: the azimuth comes from the route (or the chosen heading) at every point, unless the run is set to use the file's value. The typed value is used by the cross-section.",
  cable_slope:
    "Cable inclination β: the tilt of the cable axis from the horizontal, in degrees. Positive: the cable rises along its azimuth. Usually within a few degrees of level (0° by default). In a route profile and an area map it is not typed: a route profile takes the inclination from the seabed slope at every point, and an area map lays the cable level. The typed value is used by the cross-section.",
  include_earth:
    "On: the cable's field is added to the Earth's field at a location, giving the perturbation, the compass deviation and the anomaly outputs. Off: only the cable's own field is computed, and the location, the Earth field and the cable direction are not needed.",
  I_DC: "Current carried by the cable. Each conductor carries it with the sign of its pole, and the cable's own field scales in proportion. In amperes, typically 1000 to 2500 A for an HVDC link (1000 A by default).",

  /* Earth's field */
  B_earth_X:
    "North component (X) of the Earth's field at the cable, in nanotesla. Fill it from the World Magnetic Model with Look up, or type it. From near 0 at the magnetic poles to about 40 000 nT near the equator.",
  B_earth_Y:
    "East component (Y) of the Earth's field at the cable, in nanotesla. A few thousand nanotesla either way in most places.",
  B_earth_Z:
    "Down component (Z) of the Earth's field at the cable, in nanotesla: positive in the northern hemisphere, where the field dips downwards. About 40 000 to 55 000 nT around north-west Europe.",
  wmm_date:
    "Date the World Magnetic Model is evaluated for, as DD/MM/YYYY, within 01/01/2025 to 31/12/2029. Blank: today's date.",
};

/** The help text for a parameter, or undefined when it has none. */
export function paramHelp(key: string): string | undefined {
  return PARAM_HELP[key];
}

/** True for a parameter whose value is a number typed into a box. */
export function isNumericParam(param: ParamDef): boolean {
  if (param.kind === "toggle") return false;
  if (param.choices && param.choices.some((c) => typeof c === "string")) return false;
  return param.unit !== "DD/MM/YYYY";
}

/** Parameters that only apply to some DC cable configurations. */
export const DC_CONFIG_ONLY: Record<string, readonly string[]> = {
  pole_spacing: ["bipole"],
  circuit_separation: ["bipole"],
  circuit_polarity: ["bipole"],
  return_radius: ["monopole_return"],
  return_spacing: ["monopole_return"],
};

/** Installation keys drawn in their own form section, not the parameter grid. */
export const BURIAL_KEYS: readonly string[] = ["buried", "burial_depth", "water_depth"];

/**
 * Equivalent armour thickness (m), as main_code_field_plots.m lines 433-434
 * compute it — mirrors `calculations/armour.equivalent_armour_thickness`.
 * NaN when an input is missing or not a positive number.
 */
export function equivalentArmourThickness(N: number, d_f: number, d_A: number, p_A: number): number {
  if (![N, d_f, d_A, p_A].every((v) => Number.isFinite(v) && v > 0)) return NaN;
  const r_A = d_A / 2;
  const s_f = (Math.PI * d_A) / (N * Math.sqrt(1 + ((2 * Math.PI * r_A) / p_A) ** 2));
  const ratio = d_f / s_f;
  return (-0.8375 * ratio ** 2 + 1.7125 * ratio) * d_f;
}

/**
 * Helix radius (m) of the three power cores, a = s / √3 = (√3 / 3) s, from the
 * conductor spacing s — mirrors `api/hvac_common.helix_radius`. NaN when s is
 * missing or not a positive number.
 */
export function helixRadius(s: number): number {
  if (!Number.isFinite(s) || s <= 0) return NaN;
  return (Math.sqrt(3) / 3) * s;
}

/** A starting cable for the HVAC form: every cable value and the armour switch. */
export interface HvacPreset {
  id: string;
  label: string;
  /** One sentence for the picker. */
  description: string;
  magnetic: boolean;
  /** Stored values by key, in the stored unit. */
  values: Readonly<Record<string, number>>;
}

/** The armour values the parameter table starts from. */
const ARMOUR_DEFAULTS: Readonly<Record<string, number>> = {
  N: 110,
  d_f: 0.0056,
  d_A: 0.2056,
  p_A: 3.084,
  lay_factor: -1,
  mu_r_real: 100,
  mu_r_imag: -50,
  sigma: 4.03e6,
};

/**
 * Starting cables for the HVAC form. Choosing one fills every cable value and
 * the magnetic armour switch; the name, tag and installation stay as they are.
 * A preset without magnetic armour carries the table's armour values, so the
 * armour fields go back to them.
 */
export const HVAC_PRESETS: readonly HvacPreset[] = [
  {
    id: "cigre_8",
    label: "CIGRE case 8, 220 kV export cable",
    description: "No magnetic armour. The default values.",
    magnetic: false,
    values: {
      p_c: 2.75,
      r_AC: 0.1225,
      d_s: 0.0958,
      R_s: 2.3981512577e-4,
      f: 50,
      I_AC: 1135,
      s: 0.1046,
      ...ARMOUR_DEFAULTS,
    },
  },
  {
    id: "cigre_2",
    label: "CIGRE case 2, 30 kV array cable",
    description: "With magnetic steel-wire armour.",
    magnetic: true,
    values: {
      p_c: 2.152,
      r_AC: 0.0756,
      d_s: 0.0548,
      R_s: 6.7338684906e-4,
      f: 50,
      I_AC: 838,
      s: 0.0621,
      N: 71,
      d_f: 0.006,
      d_A: 0.1433,
      p_A: 1.785,
      lay_factor: -1,
      mu_r_real: 600,
      mu_r_imag: -350,
      sigma: 4.03e6,
    },
  },
];

/** Keys a preset is compared on: the cable values, and the armour's when it has one. */
function presetKeys(preset: HvacPreset): string[] {
  const armour = new Set(Object.keys(ARMOUR_DEFAULTS));
  return Object.keys(preset.values).filter((k) => preset.magnetic || !armour.has(k));
}

/**
 * The preset the form's values equal, or null for a custom cable. Values are
 * compared as numbers (to a relative 1e-9), so "0.10460" and
 * "0.1046" match; a cable without magnetic armour ignores the armour fields.
 */
export function matchingHvacPreset(
  values: Readonly<Record<string, string | undefined>>,
  magnetic: boolean,
): HvacPreset | null {
  return (
    HVAC_PRESETS.find((preset) => {
      if (preset.magnetic !== magnetic) return false;
      return presetKeys(preset).every((key) => {
        const raw = values[key];
        if (raw === undefined || raw.trim() === "") return false;
        const n = Number(raw);
        const want = preset.values[key];
        return Number.isFinite(n) && Math.abs(n - want) <= 1e-9 * Math.abs(want);
      });
    }) ?? null
  );
}

/** The form values a preset sets, as strings. */
export function hvacPresetValues(preset: HvacPreset): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(preset.values)) out[key] = String(value);
  return out;
}

/** All HVAC params (core + magnetic armour) */
export const ALL_HVAC_PARAMS: readonly ParamDef[] = [
  ...HVAC_CORE_PARAMS,
  ...HVAC_MAGNETIC_PARAMS,
];

/** All DC Bipole params (cable + earth) */
export const ALL_DC_PARAMS: readonly ParamDef[] = [
  ...DC_CABLE_PARAMS,
  ...DC_EARTH_PARAMS,
];

/** Average file sizes in bytes for batch size estimation */
export const AVG_FILE_SIZES: Record<string, number> = {
  hvac_non_magnetic: 10_000,
  hvac_magnetic: 14_000,
  dc_cable: 11_000,
  dc_location: 12_000,
};

/** Batch cap thresholds */
export const BATCH_CAP = {
  GREEN: 100,
  AMBER: 250,
  MAX: 500,
} as const;
