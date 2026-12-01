/**
 * The glossary: the terms the app's plots, results and forms use, each with
 * its unit and a definition written from what the code computes (see
 * `docs/models.md`). Opened from Help in the app bar.
 *
 * Pure: no DOM.
 */

export interface GlossaryEntry {
  /** The term as the app writes it. */
  term: string;
  /** Its unit, or "" for a dimensionless quantity or a name. */
  unit: string;
  definition: string;
  /** Other names and symbols it is searched by. */
  aliases?: string[];
}

export const GLOSSARY: readonly GlossaryEntry[] = [
  {
    term: "|B|",
    unit: "µT",
    aliases: ["magnetic flux density", "magnetic field", "B field", "flux density"],
    definition:
      "The size of the magnetic flux density. For a DC cable it is the length of the static field vector. For an AC cable it is the phasor norm: an RMS-like magnitude of a field that changes through each cycle. One microtesla is 10 mG, and the Earth's field is about 50 µT.",
  },
  {
    term: "|E|",
    unit: "V/m",
    aliases: ["electric field", "E field", "induced electric field"],
    definition:
      "The size of the electric field around an AC cable, E = −∇V − jωA: the field induced by the alternating current (−jωA, from the vector potential A) plus the gradient of a scalar potential V whose coefficients are set at the cable surface. Like |B| it is a phasor norm. A DC cable induces no electric field in this model.",
  },
  {
    term: "Phasor norm",
    unit: "µT",
    aliases: ["RMS-like magnitude", "RMS", "resultant", "phasor"],
    definition:
      "For an AC field each component (B_r, B_φ, B_z) is a complex phasor, and the phasor norm is √(|B_r|² + |B_φ|² + |B_z|²), computed from the same currents you enter. It is what the app reports as |B| for an AC cable. It equals √(a² + b²) of the polarisation ellipse, so it is never below the instantaneous peak a, and up to √2 (about 41 %) above it where the field is circularly polarised.",
  },
  {
    term: "Instantaneous peak",
    unit: "µT",
    aliases: ["max instantaneous |B|", "true peak", "semi-major axis"],
    definition:
      "The largest |B| the AC field reaches at any instant of the cycle: the semi-major axis a of the polarisation ellipse. Reported as the maximum instantaneous |B| next to the phasor norm.",
  },
  {
    term: "Polarisation ellipse",
    unit: "µT",
    aliases: ["ellipticity", "semi-minor axis", "circular polarisation", "linear polarisation"],
    definition:
      "Over one AC cycle the field vector at a point traces an ellipse. Its semi-axes are a² = (|B|² + |B·B|) / 2 and b² = (|B|² − |B·B|) / 2, from the phasors' conjugated and unconjugated sums. The semi-major axis a is the instantaneous peak, and the ellipticity b / a is 0 for a field that only swings back and forth (linear) and 1 for one that only turns (circular).",
  },
  {
    term: "Conductor lay length",
    unit: "m",
    aliases: ["lay length", "p_c", "pitch", "helix pitch", "core lay"],
    definition:
      "The axial length over which the three helical power cores of an AC cable make one full turn (p_c). Every term of the field depends on the plane z through Ωz with Ω = 2π / p_c, so the field pattern turns with the cores along the cable and repeats every lay length. The maps are drawn at z = p_c / 2. The armour lay length (p_A) is the same length for the armour wires.",
  },
  {
    term: "Helix radius",
    unit: "m",
    aliases: ["R_h", "helix", "conductor spacing"],
    definition:
      "The distance from the cable axis to the centre of each power core of an AC cable, the radius of the helices the three phase currents follow. It is not an input: the cores' axes form an equilateral triangle whose side is the conductor spacing s, so the helix radius is a = s / √3.",
  },
  {
    term: "Sheath reduction factor",
    unit: "",
    aliases: ["sheath factor", "sheath", "R_s", "X_s"],
    definition:
      "Scales the three phase currents for the currents induced in the cores' metallic sheaths: the complex factor R_s / (R_s + jX_s), with X_s = 4πf × 10⁻⁷ ln(2s / d_s) Ω/m. Its magnitude, between 0 and 1, is reported, and 1 would mean no reduction.",
  },
  {
    term: "Armour reduction factor",
    unit: "",
    aliases: ["armour factor", "armour", "screening"],
    definition:
      "For a cable with steel-wire armour, a complex factor for each harmonic of the field by which the armour layer reduces it outside. It follows from the wire spacing and the equivalent armour thickness, the steel's complex permeability and electrical conductivity, and the lay angle of the wires relative to the cores.",
  },
  {
    term: "Relative permeability",
    unit: "",
    aliases: ["μr", "µr", "mu_r", "permeability"],
    definition:
      "How much more readily a material carries magnetic flux than free space: µ = µr µ₀. The armour steel's is complex, µr′ + jµr″, and the imaginary part carries magnetic loss. Outside the cable the model uses µ₀, the permeability of free space, which sea water and most sediments are very close to.",
  },
  {
    term: "Burial depth",
    unit: "m",
    aliases: ["buried", "seabed line", "depth of burial"],
    definition:
      "The depth from the seabed down to the cable centre, not to the top of the cable. The seabed is drawn at that height above the cable on every cross-section, and the field along it is reported. Burial is geometry only: the sediment has no electrical or magnetic properties in the model.",
  },
  {
    term: "Earth's field",
    unit: "nT",
    aliases: ["geomagnetic field", "B_earth", "background field", "ambient field", "background geomagnetic field"],
    definition:
      "The geomagnetic field at the cable, given as north (X), east (Y) and down (Z) components. Its total strength at the surface is roughly 25 000 to 65 000 nT. A DC cable's own field adds to it, so the cable changes the field's strength and direction near it. A DC cable file can leave it out (Include background geomagnetic field off): only the cable's own field is then computed, without a location, a cable direction or any of the outputs that compare the two fields.",
  },
  {
    term: "WMM",
    unit: "nT",
    aliases: ["World Magnetic Model", "WMM2025", "pygeomag"],
    definition:
      "The World Magnetic Model 2025 (NOAA and the British Geological Survey): the Earth's main field and its slow change, valid from 2025 to the end of 2029. The app evaluates it at sea level. It leaves out crustal anomalies and short-term variation such as daily cycles and magnetic storms.",
  },
  {
    term: "Declination",
    unit: "°",
    aliases: ["D", "magnetic variation"],
    definition:
      "The angle in the horizontal plane from true north to the horizontal field, positive towards east: how far a compass needle points away from true north.",
  },
  {
    term: "Inclination",
    unit: "°",
    aliases: ["I", "dip"],
    definition:
      "The angle of the field below the horizontal, also called the dip: positive when the field points down, as in the northern hemisphere (around 70° over the North Sea).",
  },
  {
    term: "Cable azimuth (α)",
    unit: "°",
    aliases: ["azimuth", "α", "alpha", "cable angle", "cable bearing", "cable_angle"],
    definition:
      "The compass bearing of a DC cable's axis, measured clockwise from true north. With the Earth's field it sets how the field lines up with the cable. In a route profile and an area map it is not typed: the azimuth comes from the route, or the chosen heading, at every point. The typed value is used by the cross-section.",
  },
  {
    term: "Cable inclination (β)",
    unit: "°",
    aliases: ["β", "beta", "cable slope", "tilt", "cable_slope"],
    definition:
      "The tilt of a DC cable's axis from the horizontal, positive when the cable rises along its azimuth. In a route profile and an area map it is not typed: a route profile takes it from the seabed slope at every point, and an area map lays the cable level. The typed value is used by the cross-section.",
  },
  {
    term: "Field direction change",
    unit: "°",
    aliases: ["angle perturbation", "direction perturbation", "angle"],
    definition:
      "The angle between the total field (the Earth's plus the cable's) and the undisturbed Earth's field, from 0 to 180°: how far the cable turns the field at a point. It is the full 3-D angle, not split into changes of declination and inclination.",
  },
  {
    term: "Compass deviation",
    unit: "°",
    aliases: ["deviation", "compass error"],
    definition:
      "At the sea surface above the cable, the turn of the horizontal field caused by the cable, positive towards east: what a vessel's magnetic compass would show.",
  },
  {
    term: "Disturbed width",
    unit: "m",
    aliases: ["disturbed seabed width", "threshold width", "corridor"],
    definition:
      "The width across the cable, at the seabed, over which the field direction change exceeds the threshold (1° unless set), at each sample of a route.",
  },
  {
    term: "Field strength change",
    unit: "",
    aliases: ["log10 ratio", "magnitude perturbation", "perturbation", "log ratio"],
    definition:
      "log₁₀(|B_total| / |B_earth|): 0 where the cable leaves the field's strength as it was, +1 where the field is ten times stronger, and negative where the cable's field partly cancels the Earth's.",
  },
  {
    term: "Cable's own field",
    unit: "µT",
    aliases: ["cable field", "|B_cable|", "|ΔB|", "anomaly"],
    definition:
      "The field of the cable's conductors alone, without the Earth's. For a DC cable it is the sum of µ₀I / (2πρ) from each conductor. It is shown in nT where it is compared with the Earth's field (the anomaly map, the field at the sea surface), since |B_total − B_earth| is exactly the cable's own field.",
  },
  {
    term: "Scalar anomaly ΔF",
    unit: "nT",
    aliases: ["total-field anomaly", "ΔF", "delta F", "magnetometer"],
    definition:
      "The change in the field's total strength, |B_total| − |B_earth|: what a total-field magnetometer records. It is not the size of the cable's own field, |B_total − B_earth|: where the cable's field lies across the Earth's, ΔF is much smaller than it.",
  },
  {
    term: "Graded polar mesh",
    unit: "",
    aliases: ["mesh", "standard", "fine", "ultra", "rings", "spokes"],
    definition:
      "The points a cross-section map is evaluated on: rings around the cable, finest at its surface (for an AC cable 1, 0.25 or 0.05 mm apart on the standard, fine and ultra meshes) and growing outwards, with evenly spaced spokes. The field changes fastest next to the cable, so this resolves it there without a heavy far field. The maps are drawn from the mesh at screen resolution.",
  },
  {
    term: "ETOPO bathymetry",
    unit: "m",
    aliases: ["ETOPO 2022", "relief", "seabed elevation", "NOAA"],
    definition:
      "NOAA's ETOPO 2022 global relief model at 60 arc seconds (about 1.8 km), built into the app. It gives the seabed elevation along a route and over a bathymetry area, relative to mean sea level. Features smaller than its spacing are smoothed out.",
  },
  {
    term: "Water depth",
    unit: "m",
    aliases: ["depth", "sea surface"],
    definition:
      "The depth of the sea above the seabed at a route sample, from the ETOPO elevation: mean sea level down to the seabed, with tides ignored. With the burial depth it sets how far the sea surface is above the cable.",
  },
  {
    term: "Installation",
    unit: "m",
    aliases: ["buried", "surface-laid", "surface laid", "rock berm", "berm", "cover", "stretch"],
    definition:
      "How the cable lies on a stretch of a route: buried at a depth below the seabed, laid on the seabed, or laid on the seabed under a rock berm of a given height. The seabed values of a route are measured at the seabed, or at the top of the rock over a berm. Stretches not listed take the cable file's own burial.",
  },
  {
    term: "Sensor level",
    unit: "m",
    aliases: ["magnetometer", "AUV", "towed sensor", "survey height", "third level"],
    definition:
      "An optional third level for a route profile, a height above the seabed or a depth below the sea surface, at which the same corridor and route results are recorded: the field a survey sensor or a vehicle at that height would see.",
  },
  {
    term: "Worst heading",
    unit: "°",
    aliases: ["heading rose", "cable heading", "bearing", "orientation"],
    definition:
      "The bearing of the cable, from true north, that gives the largest effect at a place. The field the cable adds depends on the angle between the cable and the Earth's field, so the same cable turns a compass most when laid along one bearing and least along another. The heading rose shows the effect for every bearing.",
  },
  {
    term: "Area map",
    unit: "",
    aliases: ["siting", "grid", "worst case map", "dc area map"],
    definition:
      "A DC cable placed at every point of a WMM grid's area, each point treated as one sample of a route: maps of the disturbed seabed width, the compass deviation at the sea surface and the cable's field, for the file's own heading or the worst one at each point. For siting a route before its line is drawn.",
  },
  {
    term: "ICNIRP reference level",
    unit: "µT",
    aliases: ["ICNIRP", "exposure limit", "reference level", "guideline"],
    definition:
      "Published limits for people's exposure to magnetic fields, offered as threshold levels: 200 µT for the general public and 1000 µT for workers at 50 Hz (ICNIRP 2010), and 400 mT for a static field (ICNIRP 2009). They are limits for people, not sensitivity thresholds for marine species.",
  },
  {
    term: "Derived view",
    unit: "",
    aliases: ["slice", "threshold", "compare", "difference", "overlay"],
    definition:
      "A slice, threshold or comparison made from one of a run's plots. Only its recipe is saved with the run, and it is computed again from the stored plots whenever the run is opened.",
  },
];

/** Lower case, without accents, so "Declinación" matches "declinacion". */
function fold(text: string): string {
  return text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/**
 * The entries matching `query`: every word must appear in the term, its
 * unit, its aliases or its definition. Terms that match by name come first.
 */
export function searchGlossary(query: string, entries: readonly GlossaryEntry[] = GLOSSARY): GlossaryEntry[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...entries];
  const scored: { entry: GlossaryEntry; rank: number; index: number }[] = [];
  entries.forEach((entry, index) => {
    const name = fold([entry.term, ...(entry.aliases ?? [])].join(" "));
    const all = `${name} ${fold(entry.unit)} ${fold(entry.definition)}`;
    if (!words.every((w) => all.includes(w))) return;
    const rank = fold(entry.term).startsWith(words[0]) ? 0 : words.every((w) => name.includes(w)) ? 1 : 2;
    scored.push({ entry, rank, index });
  });
  return scored.sort((a, b) => a.rank - b.rank || a.index - b.index).map((s) => s.entry);
}
