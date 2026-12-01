/**
 * A methods paragraph for a run: what was computed, with which model, on
 * which mesh, from which data, by which version of the software — in prose a
 * report's methods section can take as it is.
 *
 * Everything comes from the run itself: the stored input snapshot (the file
 * as it was when the run started), the options, and the provenance record
 * (version, the WMM model and date actually used, the window after defaults).
 * The model descriptions are condensed from the analysis catalogue
 * (`lib/analyses.ts`, `method`); an analysis without a condensed form here
 * falls back to the opening of that text.
 */

import { getAnalysis } from "@/lib/analyses";
import { SOFTWARE_CITATION, VERSION_PLACEHOLDER } from "@/lib/citation";
import { fmtNum } from "@/lib/plot-ops";
import { isFileSnapshot } from "@/lib/run-snapshot";
import { CHOICE_LABELS, helixRadius } from "@/lib/shared-param-defs";
import type { BatchSnapshot, FileSnapshot, Run, RunOptionValue, SingleRunResults } from "@/types/runs";
import { earthFieldLeftOut, includesEarthField } from "@/lib/earth-field";

/** Harmonics every HVAC calculation sums (backend `hvac_common.HARMONICS`). */
export const HVAC_HARMONICS = 10;

/** The world relief model the route profile and the bathymetry map sample (as cited in `lib/analyses.ts`). */
export const RELIEF_SOURCE =
  "the NOAA ETOPO 2022 Global Relief Model at 60 arc seconds (NOAA National Centers for Environmental Information, 2022, doi:10.25921/fd45-gt74)";

interface MeshPreset {
  /** Ring spacing at the cable or conductor surface, mm. */
  h0mm: number;
  spokes: number;
}

/** The graded polar mesh presets (backend `calculations/mesh.py`). */
export const MESH_PRESETS: Record<"hvac" | "dc", Record<string, MeshPreset>> = {
  hvac: {
    standard: { h0mm: 1, spokes: 360 },
    fine: { h0mm: 0.25, spokes: 720 },
    ultra: { h0mm: 0.05, spokes: 1440 },
  },
  dc: {
    standard: { h0mm: 2, spokes: 360 },
    fine: { h0mm: 0.5, spokes: 480 },
    ultra: { h0mm: 0.1, spokes: 720 },
  },
};

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** `"13/10/2026"` → `"13 October 2026"`, which no reader can take for 10 December. */
export function dateInWords(text: string | null | undefined): string | null {
  const raw = (text ?? "").trim();
  if (!raw) return null;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);
  if (!m) return raw;
  const [day, month, year] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (month < 1 || month > 12 || day < 1 || day > 31) return raw;
  return `${day} ${MONTHS[month - 1]} ${year}`;
}

/** A stored parameter as written, or null when it is blank or absent. */
function paramOf(snapshot: FileSnapshot | null, key: string): string | null {
  const value = snapshot?.params?.[key];
  return value === undefined || value === null || String(value).trim() === "" ? null : String(value).trim();
}

/** A number for prose: a stored string kept as typed, a computed one rounded. */
function numText(value: unknown, precision = 4): string | null {
  if (typeof value === "number") return Number.isFinite(value) ? fmtNum(value, precision) : null;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return value.trim();
  return null;
}

function option(run: Run, key: string): RunOptionValue | undefined {
  return run.options?.[key];
}

/** A typographic minus for a number in prose. */
const minus = (text: string) => text.replace(/^-/, "−");

/** ` “name”` after a noun, or nothing when there is no name. */
function named(name: string | null | undefined): string {
  const text = (name ?? "").trim();
  return text ? ` “${text}”` : "";
}

function versionOf(run: Run, fallback?: string | null): string {
  return run.provenance?.app_version?.trim() || fallback?.trim() || VERSION_PLACEHOLDER;
}

function meshName(run: Run): string | null {
  const fromWindow = run.provenance?.resolved_window?.mesh;
  const fromOptions = option(run, "mesh");
  const mesh = (fromWindow || (typeof fromOptions === "string" ? fromOptions : "") || "").trim().toLowerCase();
  return mesh || null;
}

/** "the fine graded polar mesh (0.25 mm between rings at the cable surface, 720 spokes)". */
function meshClause(run: Run, kind: "hvac" | "dc"): string | null {
  const name = meshName(run);
  if (!name) {
    const grid = run.provenance?.resolved_window?.grid_size;
    return grid ? `a uniform ${grid} × ${grid} grid` : null;
  }
  const preset = MESH_PRESETS[kind][name];
  const where = kind === "hvac" ? "the cable surface" : "each conductor surface";
  return preset
    ? `the ${name} graded polar mesh (${fmtNum(preset.h0mm)} mm between rings at ${where}, ${preset.spokes} spokes)`
    : `the ${name} graded polar mesh`;
}

/** "over x from −1 to 1 m and y from −1 to 1 m". */
function windowClause(run: Run): string | null {
  const w = run.provenance?.resolved_window;
  const pick = (key: "x_min" | "x_max" | "y_min" | "y_max") => numText(w?.[key] ?? option(run, key));
  const [x0, x1, y0, y1] = [pick("x_min"), pick("x_max"), pick("y_min"), pick("y_max")];
  if (!x0 || !x1 || !y0 || !y1) return null;
  return `over x from ${minus(x0)} to ${minus(x1)} m and y from ${minus(y0)} to ${minus(y1)} m`;
}

function wmmName(run: Run): string {
  const wmm = run.provenance?.wmm;
  const model = wmm?.model?.trim();
  return model && model !== "unavailable" && !wmm?.error
    ? `the World Magnetic Model (${model}, through the pygeomag package)`
    : "the World Magnetic Model (through the pygeomag package)";
}

/** The WMM date actually used (provenance), else the date option. */
function wmmDate(run: Run): string | null {
  const date = option(run, "date");
  return dateInWords(run.provenance?.resolved_date || (typeof date === "string" ? date : null));
}

function softwareSentence(version: string): string {
  return `The calculations were made with ${SOFTWARE_CITATION.title}, version ${version}, developed by the ${SOFTWARE_CITATION.institution}.`;
}

/* ── Per analysis ── */

/**
 * The helix radius the calculation used: as the run recorded it, else derived
 * from the conductor spacing (a = s / √3). A helix radius stored on the file is
 * not an input and is never read.
 */
function helixUsed(run: Run, s: FileSnapshot | null): number | null {
  const recorded = run.provenance?.resolved_inputs?.R_h;
  if (typeof recorded === "number" && Number.isFinite(recorded)) return recorded;
  const spacing = Number(paramOf(s, "s"));
  const a = helixRadius(spacing);
  return Number.isFinite(a) ? a : null;
}

function hvacSentences(run: Run, s: FileSnapshot | null): string[] {
  const current = numText(paramOf(s, "I_AC"));
  const freq = paramOf(s, "f");
  const lay = numText(paramOf(s, "p_c"));
  const spacing = numText(paramOf(s, "s"));
  const helix = numText(helixUsed(run, s));
  const geometry = [
    helix && `of radius ${helix} m${spacing ? ` (s / √3 for a conductor spacing s of ${spacing} m)` : ""}`,
    lay && `with a conductor lay length of ${lay} m`,
  ].filter(Boolean).join(" ");
  const drive = [current && `${current} A`, freq && `at ${freq} Hz`].filter(Boolean).join(" ");
  const out = [
    `The magnetic and electric fields of the three-core HVAC cable${named(s?.name)} were computed over a cross-section of the cable.`,
    `The three cores were modelled as current-carrying helices${geometry ? ` ${geometry}` : ""}, carrying balanced three-phase currents${drive ? ` of ${drive}` : ""} reduced by the complex sheath reduction factor. The magnetic field was summed over ${HVAC_HARMONICS} harmonics of a modified Bessel function series, and the electric field was taken as E = −∇V − jωA.`,
  ];
  if (s?.magnetic) {
    const wires = numText(paramOf(s, "N"));
    const re = numText(paramOf(s, "mu_r_real"));
    const im = numText(paramOf(s, "mu_r_imag"));
    const mu = re && im ? ` with a complex relative permeability µr = ${re} ${im.startsWith("-") ? "−" : "+"} ${im.replace(/^[-+]/, "")}j` : "";
    out.push(
      `The magnetic armour${wires ? ` of ${wires} wires` : ""} was represented by a per-harmonic armour reduction factor${mu}, independent of field strength.`,
    );
  }
  out.push("The cable was taken as infinite and straight in free space: no screening or attenuation by the sea or seabed was modelled.");
  const mesh = meshClause(run, "hvac");
  const win = windowClause(run);
  const z = numText(run.provenance?.resolved_window?.z_pos ?? undefined);
  if (mesh || win || z) {
    out.push(`The field maps were evaluated${z ? ` at the axial plane z = ${minus(z)} m` : ""}${mesh ? ` on ${mesh}` : ""}${win ? ` ${win}` : ""}.`);
  }
  return out;
}

const DC_CONFIG_WORDS: Record<string, string> = {
  bipole: "a bipole, two conductors carrying ±I",
  monopole: "a monopole, one conductor whose return path through the sea carries no field in the model",
  monopole_return: "a monopole with a separate return cable carrying −I",
};

function dcConfigWords(s: FileSnapshot | null): string {
  const config = paramOf(s, "cable_config") ?? "bipole";
  return DC_CONFIG_WORDS[config] ?? (CHOICE_LABELS[config] ?? config).toLowerCase();
}

function dcSentences(run: Run, s: FileSnapshot | null): string[] {
  const current = numText(paramOf(s, "I_DC"));
  const radius = numText(paramOf(s, "r_DC"));
  const [bx, by, bz] = ["B_earth_X", "B_earth_Y", "B_earth_Z"].map((k) => numText(paramOf(s, k)));
  const angle = numText(paramOf(s, "cable_angle"));
  const slope = numText(paramOf(s, "cable_slope"));
  const frame = [angle && `an azimuth of ${minus(angle)}°`, slope && `an inclination of ${minus(slope)}°`].filter(Boolean).join(" and ");
  const cableModel = `The cable was modelled as ${dcConfigWords(s)}${current ? `, with I = ${current} A` : ""}${radius ? ` and a conductor radius of ${radius} m` : ""}. Each conductor is an infinite straight line source, B = µ₀I/(2πρ) outside it, and the fields of all conductors were superposed.`;
  if (earthFieldLeftOut(run.results as Record<string, unknown> | null | undefined)) {
    const own = [
      `The static magnetic field of the DC cable${named(s?.name)} was computed over a cross-section of the cable, on its own: the background geomagnetic field was not included.`,
      cableModel,
      "Nothing is induced in the sea or seabed.",
    ];
    const mesh = meshClause(run, "dc");
    const win = windowClause(run);
    if (mesh || win) own.push(`The field maps were evaluated${mesh ? ` on ${mesh}` : ""}${win ? ` ${win}` : ""}.`);
    return own;
  }
  const out = [
    `The static magnetic field of the DC cable${named(s?.name)} and its effect on the Earth’s field were computed over a cross-section of the cable.`,
    cableModel,
    `The Earth’s field${bx && by && bz ? `, (X, Y, Z) = (${minus(bx)}, ${minus(by)}, ${minus(bz)}) nT as stored on the cable file,` : ""} was rotated into the cable frame${frame ? ` for ${frame}` : ""} and added to the cable’s field. Nothing is induced in the sea or seabed.`,
  ];
  const mesh = meshClause(run, "dc");
  const win = windowClause(run);
  if (mesh || win) out.push(`The field maps were evaluated${mesh ? ` on ${mesh}` : ""}${win ? ` ${win}` : ""}.`);
  return out;
}

function routeSentences(run: Run, s: FileSnapshot | null): string[] {
  const step = numText(option(run, "step_size"));
  const date = wmmDate(run);
  const bearing = option(run, "bearing_mode") === "fixed" ? "the cable file’s fixed azimuth" : "the local direction of the route";
  const results = (run.results ?? {}) as SingleRunResults;
  const explorer = results.explorer as { relief?: unknown } | undefined;
  const usedRelief = option(run, "bathymetry") !== "none" && !!explorer?.relief;
  const depth = numText(option(run, "water_depth"));
  const seabed = usedRelief
    ? `the seabed elevation, water depth and cable inclination came from ${RELIEF_SOURCE}`
    : depth
      ? `the water depth was fixed at ${depth} m`
      : "no seabed depth was used";
  const current = numText(paramOf(s, "I_DC"));
  const threshold = numText(option(run, "angle_threshold"));
  const out = [
    `The DC cable${named(s?.name)} was followed along the route${named(run.secondary_snapshot?.name)}${step ? `, resampled every ${step} m along great circles` : ""}.`,
    `At each sample, ${wmmName(run)} gave the Earth’s field${date ? ` for ${date}` : ""}, the cable bearing was taken from ${bearing}, and ${seabed}.`,
    `Each sample was then treated as a DC cross-section with those inputs, the cable being ${dcConfigWords(s)}${current ? ` with I = ${current} A` : ""}, and the change in the field’s direction and strength across the cable was recorded at the seabed and at the sea surface${threshold ? `, the disturbed width being where the direction changes by more than ${threshold}°` : ""}.`,
  ];
  const km = (v: unknown) => (typeof v === "number" && v > 0 ? `${Number(v.toPrecision(4))} km` : null);
  const stretches = [
    km(results.buried_km) && `${km(results.buried_km)} buried`,
    km(results.surface_laid_km) && `${km(results.surface_laid_km)} laid on the seabed`,
    km(results.berm_km) && `${km(results.berm_km)} under a rock berm`,
  ].filter((t): t is string => !!t);
  if (String(option(run, "cover_segments") ?? "").trim() && stretches.length) {
    const list = stretches.length > 1 ? `${stretches.slice(0, -1).join(", ")} and ${stretches[stretches.length - 1]}` : stretches[0];
    out.push(`The installation changed along the route, ${list}, and on each stretch the seabed line followed the seabed or the top of the rock.`);
  }
  if (typeof results.sensor_level === "string" && results.sensor_level) {
    out.push(`The same quantities were also recorded at a sensor level ${results.sensor_level}.`);
  }
  return out;
}

function areaMapSentences(run: Run, s: FileSnapshot | null): string[] {
  const res = numText(option(run, "resolution"));
  const date = wmmDate(run);
  const results = (run.results ?? {}) as SingleRunResults;
  const missingRelief = typeof results.bathymetry === "string" && /not installed/i.test(results.bathymetry);
  const depth = numText(option(run, "water_depth"));
  const seabed =
    option(run, "bathymetry") === "none"
      ? depth
        ? `the water depth was fixed at ${depth} m`
        : "no water depth was used"
      : missingRelief
        ? "no water depth was available"
        : `${RELIEF_SOURCE} gave the water depth`;
  const step = numText(option(run, "heading_step"));
  const heading =
    option(run, "heading_mode") === "fixed"
      ? "at the cable file’s own heading"
      : `at the worst of the bearings tried${step ? ` every ${step}°` : ""} from 0 to 360°`;
  const current = numText(paramOf(s, "I_DC"));
  const threshold = numText(option(run, "angle_threshold"));
  return [
    `The DC cable${named(s?.name)} was laid level on the seabed at every point of a longitude/latitude grid${res ? ` at ${res}° resolution` : ""} over the area${named(run.secondary_snapshot?.name)}.`,
    `At each point, ${wmmName(run)} gave the Earth’s field${date ? ` for ${date}` : ""} and ${seabed}.`,
    `Each point was treated as one sample of a route profile, the cable being ${dcConfigWords(s)}${current ? ` with I = ${current} A` : ""} ${heading}: across the cable, the largest change in the field’s direction and the width of seabed where it passes ${threshold ? `${threshold}°` : "the threshold"} were recorded, and at the sea surface the largest compass deviation, the cable’s own field and the largest change of the total-field intensity.`,
  ];
}

function bathymetrySentences(run: Run, s: FileSnapshot | null): string[] {
  const nodes = numText(option(run, "max_nodes"));
  return [
    `Seabed and land elevation over the area${named(s?.name)} was sampled from ${RELIEF_SOURCE}, bilinearly on a regular longitude/latitude grid${nodes ? ` of ${nodes} points a side` : ""}.`,
  ];
}

function wmmGridSentences(run: Run, s: FileSnapshot | null): string[] {
  const res = numText(option(run, "resolution"));
  const date = wmmDate(run);
  return [
    `The undisturbed geomagnetic field over the area${named(s?.name)} was evaluated with ${wmmName(run)}${date ? ` for ${date}` : ""}, on a regular latitude/longitude grid${res ? ` at ${res}° resolution` : ""} at sea level, giving the total intensity F, the horizontal intensity H, the declination D and the inclination I.`,
  ];
}

function wmmLineSentences(run: Run, s: FileSnapshot | null): string[] {
  const n = numText(option(run, "n_points"));
  const date = wmmDate(run);
  return [
    `The undisturbed geomagnetic field along the transect${named(s?.name)} was evaluated with ${wmmName(run)}${date ? ` for ${date}` : ""} at sea level${n ? `, at ${n} points interpolated linearly between the waypoints` : ""}, giving F, H and D against the haversine distance along the line.`,
  ];
}

function batchSentences(run: Run, b: BatchSnapshot): string[] {
  const dc = b.cable_model_type === "dc_bipole";
  const mesh = meshName(run);
  const base: unknown = b.base_params;
  const earth = !dc || includesEarthField(base && typeof base === "object" ? (base as Record<string, unknown>) : null);
  return [
    `Every file of the batch${named(b.name)} was computed with the ${dc ? "DC" : "HVAC"} cable cross-section model${mesh ? ` on the ${mesh} graded polar mesh` : ""}, and the peak |B| and |E| of each were collected against the swept parameters.`,
    dc
      ? earth
        ? "Each run treats the cable as infinite straight line sources superposed with a uniform Earth’s field."
        : "Each run treats the cable as infinite straight line sources, on their own: the background geomagnetic field was not included."
      : `Each run treats the cores as current-carrying helices in free space, with the field summed over ${HVAC_HARMONICS} harmonics.`,
  ];
}

/** The opening of the catalogue's `method` text: its first two sentences. */
function catalogueSentences(run: Run, s: FileSnapshot | null): string[] {
  const def = getAnalysis(run.analysis);
  const label = (def?.label ?? run.analysis).toLowerCase();
  const out = [`The ${label} analysis was run on the file${named(s?.name)}.`];
  const method = def?.method?.trim();
  if (method) {
    const sentences = method.match(/[^.!?]+[.!?]+(\s|$)/g) ?? [method];
    out.push(sentences.slice(0, 2).join("").trim());
  }
  return out;
}

/** The methods paragraph for `run`. `version` is used when the run recorded none. */
export function methodsParagraph(run: Run, version?: string | null): string {
  const snapshot = run.input_snapshot;
  const file = isFileSnapshot(snapshot) ? snapshot : null;
  let body: string[];
  if (snapshot && !isFileSnapshot(snapshot)) {
    body = batchSentences(run, snapshot);
  } else {
    switch (run.analysis) {
      case "hvac-cross-section":
        body = hvacSentences(run, file);
        break;
      case "dc-cross-section":
        body = dcSentences(run, file);
        break;
      case "dc-route-profile":
        body = routeSentences(run, file);
        break;
      case "dc-area-map":
        body = areaMapSentences(run, file);
        break;
      case "bathymetry-map":
        body = bathymetrySentences(run, file);
        break;
      case "wmm-grid-map":
        body = wmmGridSentences(run, file);
        break;
      case "wmm-line-profile":
        body = wmmLineSentences(run, file);
        break;
      default:
        body = catalogueSentences(run, file);
    }
  }
  return [...body, softwareSentence(versionOf(run, version))].join(" ").replace(/\s{2,}/g, " ");
}
