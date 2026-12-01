/**
 * The geometry of the live cross-section diagram on the HVAC and DC cable
 * forms, laid out by the same rules the backend uses, and framed to scale.
 *
 * HVAC (`api/hvac_common.py`, `field_analysis.ac_core_shapes`): the cable
 * outline at r_AC; the three cores on the helix radius R_h = s / √3 (from the
 * conductor spacing s) where they cross the plane half a lay length along — the plane the maps are drawn at, so
 * core k sits at φ0_k + Ωz = φ0_k + π whatever the lay length — at the radius
 * the backend draws them (the largest that fits; not a model input); each
 * core's sheath at the sheath diameter; the armour as N wires of diameter d_f
 * on the armour diameter, over the equivalent-thickness layer the model uses.
 *
 * DC (`field_analysis.dc_layout` / `dc_conductors`): a bipole's two poles,
 * +I on the left, touching unless a pole spacing is given, with an optional
 * second circuit; a monopole at the origin; a monopole and its return cable
 * symmetric about the origin, touching unless a spacing is given. Blank, zero
 * or negative optional lengths mean "automatic", as in `run_engine`.
 *
 * The surroundings are always drawn: sediment below the seabed, water above
 * it and, when a water depth is set, the sea surface with air above. A buried
 * cable has the seabed the burial depth above its centre; a surface-laid one
 * rests on the seabed, which is then at the cable's lowest point (for several
 * DC conductors, their common base), as `hvac_common` and `dc_bipole` take it.
 *
 * Model coordinates are metres with y up and the cable (group) at the origin.
 * `frameDiagram` lays the drawing out in pixels, keeping fixed bands for the
 * labels of the air, water and sediment so they never cover the cable, and
 * returns every label's position so tests can check none overlap.
 *
 * Pure: no DOM.
 */

import { equivalentArmourThickness, helixRadius } from "./shared-param-defs";

export interface Circle {
  cx: number;
  cy: number;
  r: number;
}

export interface DiagramConductor extends Circle {
  /** Core label (L1, L2, L3) for an AC cable. */
  label?: string;
  /** Sign of a DC conductor's current: +1 or −1. */
  sign?: 1 | -1;
  /** A DC return cable. */
  isReturn?: boolean;
}

export interface DiagramDim {
  label: string;
  value: string;
}

export interface CableDiagram {
  kind: "hvac" | "dc";
  /** The cable's outer surface (AC). */
  outline: Circle | null;
  /** The helix the cores follow (AC), drawn dashed. */
  helix: Circle | null;
  conductors: DiagramConductor[];
  /** Each core's sheath (AC). */
  sheaths: Circle[];
  /** The armour layer (AC with armour): its equivalent layer and its wires. */
  armour: { inner: number; outer: number; mean: number; wires: Circle[] } | null;
  /** y of the seabed (m): the burial depth above the centre, or the cable's base. */
  seabed: number;
  /** The cable lies below the seabed at `burialDepth`. */
  buried: boolean;
  /** Seabed down to the cable centre (m), when buried. */
  burialDepth: number | null;
  /** Seabed up to the sea surface (m), when set. */
  waterDepth: number | null;
  /** y of the sea surface (m), when a water depth is set. */
  surface: number | null;
  /** Rows for the legend beside the drawing. */
  dims: DiagramDim[];
  /** Caveats, one sentence each. */
  notes: string[];
}

/** A field's number, or null when blank or not a finite number. */
function num(values: Record<string, string | undefined>, key: string): number | null {
  const raw = values[key];
  if (raw === undefined || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/** An optional length: null when blank, zero or negative ("automatic"). */
function optionalLength(values: Record<string, string | undefined>, key: string): number | null {
  const n = num(values, key);
  return n !== null && n > 0 ? n : null;
}

/** "60.39 mm", "2.75 m", "350 µm". */
export function formatLength(m: number): string {
  if (!Number.isFinite(m)) return "—";
  const a = Math.abs(m);
  if (a >= 1) return `${Number(m.toPrecision(4))} m`;
  if (a >= 1e-3 || a === 0) return `${Number((m * 1e3).toPrecision(4))} mm`;
  return `${Number((m * 1e6).toPrecision(3))} µm`;
}

/** The burial depth and its legend row, or null when the cable is not buried. */
function burial(values: Record<string, string | undefined>, dims: DiagramDim[], notes: string[]): number | null {
  if (values.buried !== "true") return null;
  const depth = num(values, "burial_depth");
  if (depth === null || depth <= 0) {
    notes.push("Enter a burial depth greater than 0 to draw the seabed at its depth. Until then the cable is drawn on the seabed.");
    return null;
  }
  dims.push({ label: "Burial depth, seabed to cable centre", value: formatLength(depth) });
  return depth;
}

/**
 * The seabed, the water depth and the sea surface round a cable whose drawn
 * shapes span `bottom` to `top` (m) and whose seabed, when it lies on it, is
 * at `base`.
 */
function environment(
  values: Record<string, string | undefined>,
  dims: DiagramDim[],
  notes: string[],
  base: number,
  top: number,
): Pick<CableDiagram, "seabed" | "buried" | "burialDepth" | "waterDepth" | "surface"> {
  const burialDepth = burial(values, dims, notes);
  const seabed = burialDepth ?? base;
  const raw = num(values, "water_depth");
  const waterDepth = raw !== null && raw > 0 ? raw : null;
  if (waterDepth !== null) {
    dims.push({ label: "Water depth", value: formatLength(waterDepth) });
    if (seabed + waterDepth <= top) notes.push("The water depth leaves the top of the cable above the sea surface.");
  } else {
    if (values.water_depth?.trim()) notes.push("Enter a water depth greater than 0 to draw the sea surface.");
    notes.push("Sea surface not drawn: no water depth set.");
  }
  if (burialDepth !== null && burialDepth < top) {
    notes.push("The burial depth is less than the height of the cable above its centre: the top of the cable is above the seabed.");
  }
  return {
    seabed,
    buried: burialDepth !== null,
    burialDepth,
    waterDepth,
    surface: waterDepth !== null ? seabed + waterDepth : null,
  };
}

/** Core radius as the backend draws it (`ac_core_shapes`): the largest that fits. */
export function coreRadius(R_h: number, r_AC: number, s: number | null): number {
  const candidates = [R_h * (Math.sqrt(3) / 2) * 0.98, (r_AC - R_h) * 0.95];
  if (s !== null && s > 0) candidates.push(s / 2);
  return Math.max(Math.min(...candidates), R_h * 0.1);
}

/** The phase angles φ0 of the three cores. */
const PHI0 = [0, (2 * Math.PI) / 3, (4 * Math.PI) / 3];
const CORE_LABELS = ["L1", "L2", "L3"];

/** The HVAC cable, or null with the reason when it cannot be drawn yet. */
export function hvacDiagram(
  values: Record<string, string | undefined>,
  magnetic: boolean,
): CableDiagram | { missing: string } {
  const r_AC = num(values, "r_AC");
  const s = num(values, "s");
  // The helix radius is not an input: it follows from the conductor spacing.
  const R_h = s !== null ? helixRadius(s) : NaN;
  if (r_AC === null || r_AC <= 0 || !Number.isFinite(R_h)) {
    return { missing: "Enter the cable radius and the conductor spacing to draw the cable." };
  }
  const d_s = num(values, "d_s");
  const notes: string[] = [];
  const dims: DiagramDim[] = [
    { label: "Cable radius", value: formatLength(r_AC) },
    { label: "Conductor spacing", value: formatLength(s as number) },
    { label: "Helix radius, s / √3", value: formatLength(R_h) },
  ];

  if (d_s !== null && d_s > 0) dims.push({ label: "Sheath diameter, each core", value: formatLength(d_s) });

  let armour: CableDiagram["armour"] = null;
  if (magnetic) {
    const d_A = num(values, "d_A");
    const d_f = num(values, "d_f");
    const N = num(values, "N");
    const p_A = num(values, "p_A");
    if (d_A !== null && d_A > 0) {
      const mean = d_A / 2;
      const t = equivalentArmourThickness(N ?? NaN, d_f ?? NaN, d_A, p_A ?? NaN);
      const half = Number.isFinite(t) ? t / 2 : d_f !== null && d_f > 0 ? d_f / 2 : 0;
      const wires: Circle[] = [];
      if (N !== null && Number.isInteger(N) && N >= 1 && N <= 400 && d_f !== null && d_f > 0) {
        for (let i = 0; i < N; i++) {
          const a = (2 * Math.PI * i) / N;
          wires.push({ cx: mean * Math.cos(a), cy: mean * Math.sin(a), r: d_f / 2 });
        }
      }
      armour = { inner: mean - half, outer: mean + half, mean, wires };
      dims.push({ label: "Armour diameter", value: formatLength(d_A) });
      if (N !== null && d_f !== null) dims.push({ label: "Armour wires", value: `${N} × ${formatLength(d_f)}` });
      if (d_A >= 2 * r_AC) notes.push("The armour diameter is at least the cable diameter.");
    } else {
      notes.push("Enter the armour diameter to draw the armour.");
    }
  }

  /* The cores and their sheaths lie inside the armour. When the sheath
     diameter as given would carry them into it, they are drawn at the largest
     size that stays clear of its inner edge, and a note gives the true reach. */
  const gap = 0.015 * r_AC;
  const room = armour && armour.inner - gap > R_h ? armour.inner - gap - R_h : null;
  const sheathGiven = d_s !== null && d_s > 0 ? d_s / 2 : null;
  const sheathDrawn = sheathGiven !== null && room !== null ? Math.min(sheathGiven, room) : sheathGiven;
  const fitted = sheathGiven !== null && sheathDrawn !== null && sheathDrawn < sheathGiven;

  // Half a lay length along, Ωz = π: core k is at φ0_k + π.
  let rc = coreRadius(R_h, r_AC, s);
  if (sheathDrawn !== null && fitted) rc = Math.min(rc, sheathDrawn * 0.85);
  else if (room !== null) rc = Math.min(rc, room);
  const conductors: DiagramConductor[] = PHI0.map((p0, k) => ({
    cx: R_h * Math.cos(p0 + Math.PI),
    cy: R_h * Math.sin(p0 + Math.PI),
    r: rc,
    label: CORE_LABELS[k],
  }));

  const sheaths: Circle[] = sheathDrawn !== null ? conductors.map((c) => ({ cx: c.cx, cy: c.cy, r: sheathDrawn })) : [];

  if (R_h >= r_AC) notes.push("The helix radius is not inside the cable radius.");
  else if (s !== null && R_h + s / 2 >= r_AC) {
    notes.push("The helix radius plus half the conductor spacing reaches the cable radius: the cores do not fit inside the cable.");
  }
  if (d_s !== null && d_s >= 2 * r_AC) notes.push("The sheath diameter is at least the cable diameter.");
  else if (d_s !== null && d_s > 0) {
    // The sheaths are drawn at the sheath diameter round the drawn cores; the
    // model uses d_s only in the sheath reduction factor, so say what crosses.
    const reach = R_h + d_s / 2;
    if (fitted && armour) {
      notes.push(
        `The sheaths are drawn smaller than the sheath diameter so that the cores sit inside the armour. At the sheath diameter they would reach ${formatLength(reach)} from the axis, past the armour's inner edge at ${formatLength(armour.inner)}. The sheath diameter only enters the sheath reduction factor.`,
      );
    } else {
      const crossings = [
        R_h * Math.sqrt(3) < d_s ? "overlap each other" : null,
        reach > r_AC ? "reach outside the cable" : armour && reach > armour.inner ? "reach into the armour layer" : null,
      ].filter(Boolean);
      if (crossings.length) {
        notes.push(
          `Drawn at the sheath diameter round the cores, the sheaths ${crossings.join(" and ")}. The sheath diameter only enters the sheath reduction factor.`,
        );
      }
    }
  }

  // The backend puts the seabed of a surface-laid cable at −r_AC.
  const top = Math.max(r_AC, armour ? armour.outer : 0, ...sheaths.map((c) => c.cy + c.r));
  const env = environment(values, dims, notes, -r_AC, top);
  return {
    kind: "hvac",
    outline: { cx: 0, cy: 0, r: r_AC },
    helix: { cx: 0, cy: 0, r: R_h },
    conductors,
    sheaths,
    armour,
    ...env,
    dims,
    notes,
  };
}

/** DC conductors as `field_analysis.dc_layout` places them. */
export function dcConductors(values: Record<string, string | undefined>): DiagramConductor[] | null {
  const r = num(values, "r_DC");
  if (r === null || r <= 0) return null;
  const config = values.cable_config === "monopole" || values.cable_config === "monopole_return" ? values.cable_config : "bipole";
  if (config === "monopole") return [{ cx: 0, cy: 0, r, sign: 1 }];
  if (config === "monopole_return") {
    const rr = optionalLength(values, "return_radius") ?? r * 0.5;
    const spacing = optionalLength(values, "return_spacing") ?? r + rr;
    return [
      { cx: -spacing / 2, cy: 0, r, sign: 1 },
      { cx: spacing / 2, cy: 0, r: rr, sign: -1, isReturn: true },
    ];
  }
  const half = (optionalLength(values, "pole_spacing") ?? 2 * r) / 2;
  const sep = optionalLength(values, "circuit_separation") ?? 0;
  const same = values.circuit_polarity === "same";
  const circuits: [number, 1 | -1][] = sep > 0 ? [[-sep / 2, 1], [sep / 2, same ? 1 : -1]] : [[0, 1]];
  const out: DiagramConductor[] = [];
  for (const [centre, flip] of circuits) {
    out.push({ cx: centre - half, cy: 0, r, sign: flip });
    out.push({ cx: centre + half, cy: 0, r, sign: (-flip) as 1 | -1 });
  }
  return out;
}

/** True when two conductors overlap (touching is fine). */
function overlapping(conductors: DiagramConductor[]): boolean {
  for (let i = 0; i < conductors.length; i++) {
    for (let j = i + 1; j < conductors.length; j++) {
      const a = conductors[i];
      const b = conductors[j];
      if (Math.hypot(a.cx - b.cx, a.cy - b.cy) < (a.r + b.r) * (1 - 1e-9)) return true;
    }
  }
  return false;
}

/** The DC cable, or null with the reason when it cannot be drawn yet. */
export function dcDiagram(values: Record<string, string | undefined>): CableDiagram | { missing: string } {
  const conductors = dcConductors(values);
  if (!conductors) return { missing: "Enter the cable radius to draw the cable." };
  const r = conductors[0].r;
  const notes: string[] = [];
  const dims: DiagramDim[] = [];
  const config = conductors.some((c) => c.isReturn) ? "monopole_return" : conductors.length === 1 ? "monopole" : "bipole";

  if (config === "monopole") {
    dims.push({ label: "Cable radius", value: formatLength(r) });
    notes.push("The current returns through the sea or an electrode, which is not a source of field in the model.");
  } else if (config === "monopole_return") {
    const [main, ret] = conductors;
    dims.push({ label: "Main cable radius", value: formatLength(main.r) });
    dims.push({
      label: "Return cable radius",
      value: `${formatLength(ret.r)}${optionalLength(values, "return_radius") === null ? ", half the main" : ""}`,
    });
    dims.push({
      label: "Return cable spacing",
      value: `${formatLength(ret.cx - main.cx)}${optionalLength(values, "return_spacing") === null ? ", touching" : ""}`,
    });
  } else {
    dims.push({ label: "Cable radius", value: formatLength(r) });
    const spacing = conductors[1].cx - conductors[0].cx;
    dims.push({
      label: "Pole spacing",
      value: `${formatLength(spacing)}${optionalLength(values, "pole_spacing") === null ? ", touching" : ""}`,
    });
    if (conductors.length === 4) {
      const sep = (conductors[2].cx + conductors[3].cx) / 2 - (conductors[0].cx + conductors[1].cx) / 2;
      dims.push({ label: "Circuit separation", value: formatLength(sep) });
      dims.push({ label: "Second circuit", value: values.circuit_polarity === "same" ? "Same pole order" : "Opposite pole order" });
    }
  }
  if (overlapping(conductors)) notes.push("The cables overlap: their spacing is less than the sum of their radii.");

  const current = num(values, "I_DC");
  if (current !== null) dims.push({ label: "Current", value: `${Number(current.toPrecision(6))} A` });

  // A surface-laid group rests on its common base, as `dc_bipole` takes it.
  const base = Math.min(...conductors.map((c) => c.cy - c.r));
  const top = Math.max(...conductors.map((c) => c.cy + c.r));
  const env = environment(values, dims, notes, base, top);
  return { kind: "dc", outline: null, helix: null, conductors, sheaths: [], armour: null, ...env, dims, notes };
}

/* ── Framing ─────────────────────────────────────────────────────────────── */

export interface Extent {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Everything drawn of the cable itself (not the seabed or the sea surface). */
export function diagramExtent(d: CableDiagram): Extent {
  const circles: Circle[] = [...d.conductors, ...d.sheaths, ...(d.armour?.wires ?? [])];
  if (d.outline) circles.push(d.outline);
  if (d.armour) circles.push({ cx: 0, cy: 0, r: Math.max(d.armour.outer, d.armour.mean) });
  const e: Extent = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (const c of circles) {
    e.x0 = Math.min(e.x0, c.cx - c.r);
    e.x1 = Math.max(e.x1, c.cx + c.r);
    e.y0 = Math.min(e.y0, c.cy - c.r);
    e.y1 = Math.max(e.y1, c.cy + c.r);
  }
  return e;
}

/** The drawing's size in px. */
export const DIAGRAM_W = 320;
export const DIAGRAM_H = 300;
/** Conductors are drawn at least this radius (px) so they stay visible. */
export const MIN_R = 3;
/** Below this drawn radius (px) a DC conductor's sign goes above it, not inside. */
export const SIGN_INSIDE_R = 7;

/* Fixed bands (px). Every label sits in one of them, clear of the cable. */
/** Above the sea surface: the "Air" and "Sea surface" rows. */
const AIR_BAND = 32;
/** Under the sea surface (or the top of the frame): the "Water" row. */
const WATER_ROW = 22;
/** Above a buried cable's seabed: the "Seabed" row. */
const SEABED_ROW = 20;
/** Room for the break symbol on a water depth that is not to scale. */
const BREAK_ROOM = 14;
/** Seabed to cable when the burial depth is not to scale. */
const SEABED_GAP = 28;
/** The least gap (px) that holds the burial depth's text when it is to scale. */
const BURIAL_TEXT_MIN = 16;
/** Below a surface-laid cable: the "Seabed" and "Sediment" rows. */
const SEDIMENT_LAID = 34;
/** Below a buried cable: the "Sediment" row. */
const SEDIMENT_BURIED = 24;
/** Above DC conductors whose signs are drawn above them. */
const SIGN_ROOM = 14;
/** Under the drawing: the scale bar, and each DC spacing dimension. */
const SCALE_ROW = 22;
const DIM_ROW = 26;
/** Left edge of the layer labels; gap between a dimension line and its text. */
const LABEL_X = 6;
const DIM_TEXT_GAP = 10;

/** About this many px a character at 11 px, generous so boxes are not too small. */
export const CHAR_W = 6.6;
export const LABEL_H = 13;

export type LabelTone = "line" | "layer" | "dim";

export interface DiagramLabel {
  /** air, sea-surface, water, seabed, sediment, water-depth, burial-depth, radius, spacing, separation, scale */
  id: string;
  text: string;
  x: number;
  y: number;
  anchor: "start" | "middle" | "end";
  tone: LabelTone;
}

/** A dimension line (px), dashed with a break symbol when not to scale. */
export interface DiagramDimLine {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  toScale: boolean;
  /** Where the break symbol goes, when not to scale. */
  breakAt: { x: number; y: number } | null;
}

export interface DiagramFrame {
  width: number;
  height: number;
  /** Pixels per metre. */
  scale: number;
  /** Pixel position of model x = 0 and y = 0. */
  ox: number;
  oy: number;
  /** The seabed's pixel row, and whether it is at its true distance from the cable. */
  seabed: { py: number; toScale: boolean };
  /** The sea surface's pixel row and whether it is at its true distance, when a water depth is set. */
  surface: { py: number; toScale: boolean } | null;
  /** Top of the water fill (px): the sea surface, or the top of the frame. */
  waterTop: number;
  /** The scale the cable would have with no surroundings (px per metre). */
  plainScale: number;
  /** DC signs drawn above conductors too small to hold them. */
  signsAbove: boolean;
  waterDim: DiagramDimLine | null;
  burialDim: DiagramDimLine | null;
  /** Dashed leader from the cable to the burial depth's dimension line. */
  leader: { x0: number; x1: number; y: number } | null;
  /** Radius dimension (HVAC r_AC, DC monopole), down to the right. */
  radiusDim: DiagramDimLine | null;
  /** DC spacing dimensions under the drawing. */
  spacingDims: DiagramDimLine[];
  scaleBar: { metres: number; px: number; label: string; x: number; y: number };
  labels: DiagramLabel[];
}

/** The largest 1-2-5 length not above `max`. */
export function niceLength(max: number): number {
  if (!(max > 0)) return 0;
  const p = 10 ** Math.floor(Math.log10(max));
  for (const m of [5, 2, 1]) if (m * p <= max) return m * p;
  return p;
}

/** Rows under the drawing: the scale bar and any DC spacing dimensions. */
function reserveOf(d: CableDiagram): number {
  const rows = d.kind === "dc" && d.conductors.length >= 2 ? (d.conductors.length === 4 ? 2 : 1) : 0;
  return SCALE_ROW + rows * DIM_ROW;
}

/** A label's box (px), from its anchor and an estimate of its width. */
export function labelBox(l: DiagramLabel): Extent {
  const w = l.text.length * CHAR_W;
  const x0 = l.anchor === "start" ? l.x : l.anchor === "end" ? l.x - w : l.x - w / 2;
  return { x0, x1: x0 + w, y0: l.y - LABEL_H / 2, y1: l.y + LABEL_H / 2 };
}

interface Plan {
  scale: number;
  water: number;
  burialGap: number;
  waterToScale: boolean;
  burialToScale: boolean;
  total: number;
}

/**
 * Fit the drawing into `width` × `height` px. The cable keeps at least 40 %
 * of the size it would have alone: the air, water and sediment take fixed
 * bands, and the water depth and burial depth are at their true distances only
 * when that rule still holds and their labels fit. Otherwise they are drawn
 * shorter, dashed, with a break symbol, and their text says "not to scale".
 */
export function frameDiagram(d: CableDiagram, width = DIAGRAM_W, height = DIAGRAM_H, pad = 18): DiagramFrame {
  const e = diagramExtent(d);
  const ew = Math.max(e.x1 - e.x0, 1e-12);
  const eh = Math.max(e.y1 - e.y0, 1e-12);
  const avail = height - reserveOf(d);
  const widthScale = (width - 2 * pad) / ew;
  const plainScale = Math.min(widthScale, (avail - 2 * pad) / eh);

  const hasSurface = d.surface !== null;
  // The seabed above the top of the cable, with a gap between them.
  const gB = d.seabed - e.y1;
  const seabedAbove = d.buried && gB > 0;
  const gW = d.surface !== null ? d.surface - (seabedAbove ? d.seabed : e.y1) : 0;
  const sediment = d.buried ? SEDIMENT_BURIED : SEDIMENT_LAID;

  const plan = (waterToScale: boolean, burialToScale: boolean, signRoom: number): Plan | null => {
    // Fixed px, and metres drawn at the scale, from the top of the frame down.
    let fixed = (hasSurface ? AIR_BAND : 0) + sediment;
    let metres = eh;
    const waterLabels = WATER_ROW + (d.buried ? SEABED_ROW : 0) + (seabedAbove ? 0 : signRoom);
    const waterFixed = waterLabels + (hasSurface ? BREAK_ROOM : 0);
    if (waterToScale) metres += gW;
    else fixed += waterFixed;
    const gapFixed = SEABED_GAP + signRoom;
    if (seabedAbove) {
      if (burialToScale) metres += gB;
      else fixed += gapFixed;
    }
    const scale = Math.min(widthScale, (avail - fixed) / metres);
    if (!(scale > 0)) return null;
    if (waterToScale && scale * gW < waterLabels) return null;
    if (seabedAbove && burialToScale && scale * gB < BURIAL_TEXT_MIN + signRoom) return null;
    if ((waterToScale || burialToScale) && scale < plainScale * 0.4) return null;
    return {
      scale,
      water: waterToScale ? scale * gW : waterFixed,
      burialGap: seabedAbove ? (burialToScale ? scale * gB : gapFixed) : 0,
      waterToScale,
      burialToScale,
      total: fixed + metres * scale,
    };
  };

  const choose = (signRoom: number): Plan => {
    const options: [boolean, boolean][] = [];
    for (const w of hasSurface && gW > 0 ? [true, false] : [false]) {
      for (const b of seabedAbove ? [true, false] : [false]) options.push([w, b]);
    }
    // The burial depth to scale before the water depth: it is the shorter.
    options.sort((a, b) => Number(b[1]) - Number(a[1]) || Number(b[0]) - Number(a[0]));
    for (const [w, b] of options) {
      const p = plan(w, b, signRoom);
      if (p) return p;
    }
    return plan(false, false, signRoom)!;
  };

  let signRoom = 0;
  let p = choose(0);
  const tooSmall = (scale: number) =>
    d.kind === "dc" && d.conductors.some((c) => Math.max(c.r * scale, MIN_R) < SIGN_INSIDE_R);
  if (tooSmall(p.scale)) {
    signRoom = SIGN_ROOM;
    p = choose(signRoom);
  }

  // Spare height goes into the water band when it is not to scale, else into the sediment.
  const spare = Math.max(0, avail - p.total);
  const water = p.water + (p.waterToScale ? 0 : spare);

  const surfacePy = hasSurface ? AIR_BAND : null;
  const waterTop = surfacePy ?? 0;
  const scale = p.scale;
  // The top of the cable's extent, in px.
  const topPx = waterTop + water + p.burialGap;
  const oy = topPx + e.y1 * scale;
  const ox = width / 2 - ((e.x0 + e.x1) / 2) * scale;
  const seabedPy = seabedAbove ? waterTop + water : oy - d.seabed * scale;
  const bottomPx = oy - e.y0 * scale;
  const dimX = width - 8;

  const labels: DiagramLabel[] = [];
  const label = (id: string, text: string, x: number, y: number, anchor: DiagramLabel["anchor"], tone: LabelTone) => {
    labels.push({ id, text, x, y, anchor, tone });
  };

  if (surfacePy !== null) {
    label("air", "Air", LABEL_X, surfacePy - 23, "start", "layer");
    label("sea-surface", "Sea surface", LABEL_X, surfacePy - 9, "start", "line");
  }
  label("water", "Water", LABEL_X, waterTop + 11, "start", "layer");
  // Where the cable's own marks start (DC signs above small conductors).
  const clearTop = topPx - signRoom;
  if (d.buried) {
    // Above the seabed line, or above the cable when its top is not under the seabed.
    label("seabed", "Seabed", LABEL_X, (seabedAbove ? seabedPy : clearTop) - 10, "start", "line");
    label("sediment", "Sediment", LABEL_X, bottomPx + 12, "start", "layer");
  } else {
    label("seabed", "Seabed", LABEL_X, seabedPy + 10, "start", "line");
    label("sediment", "Sediment", LABEL_X, seabedPy + 24, "start", "layer");
  }

  let waterDim: DiagramDimLine | null = null;
  if (surfacePy !== null && d.waterDepth !== null) {
    waterDim = {
      x0: dimX,
      y0: surfacePy,
      x1: dimX,
      y1: seabedPy,
      toScale: p.waterToScale,
      breakAt: p.waterToScale ? null : { x: dimX, y: waterTop + WATER_ROW + BREAK_ROOM / 2 },
    };
    const text = `${formatLength(d.waterDepth)}${p.waterToScale ? "" : ", not to scale"}`;
    label("water-depth", text, dimX - DIM_TEXT_GAP, waterTop + 11, "end", "dim");
  }

  let burialDim: DiagramDimLine | null = null;
  let leader: DiagramFrame["leader"] = null;
  if (d.buried && d.burialDepth !== null) {
    const toScale = !seabedAbove || p.burialToScale;
    const textY = seabedAbove ? (seabedPy + clearTop) / 2 : clearTop - 10;
    burialDim = {
      x0: dimX,
      y0: seabedPy,
      x1: dimX,
      y1: oy,
      toScale,
      breakAt: toScale ? null : { x: dimX, y: textY },
    };
    const text = `${formatLength(d.burialDepth)}${toScale ? "" : ", not to scale"}`;
    label("burial-depth", text, dimX - DIM_TEXT_GAP, textY, "end", "dim");
    leader = { x0: ox + e.x1 * scale + 3, x1: dimX - 3, y: oy };
  }

  // The radius, down to the right, for the HVAC cable and a DC monopole.
  let radiusDim: DiagramDimLine | null = null;
  const radiusOf = d.outline ?? (d.conductors.length === 1 ? d.conductors[0] : null);
  if (radiusOf) {
    const a = (35 * Math.PI) / 180;
    const r = Math.max(radiusOf.r * scale, MIN_R);
    const cx = ox + radiusOf.cx * scale;
    const cy = oy - radiusOf.cy * scale;
    const x1 = cx + r * Math.cos(a);
    const y1 = cy + r * Math.sin(a);
    radiusDim = { x0: cx, y0: cy, x1, y1, toScale: true, breakAt: null };
    label("radius", d.outline ? "r_AC" : formatLength(radiusOf.r), x1 + 6, y1 + 6, "start", "dim");
  }

  // DC spacing dimensions, in the rows under the drawing.
  const spacingDims: DiagramDimLine[] = [];
  const cs = d.conductors;
  // A centred label near an edge is moved in until the whole of it shows.
  const centred = (text: string, x: number) => {
    const half = (text.length * CHAR_W) / 2;
    return Math.max(half + 2, Math.min(width - half - 2, x));
  };
  if (d.kind === "dc" && cs.length >= 2) {
    const y = avail + 6;
    const xa = ox + cs[0].cx * scale;
    const xb = ox + cs[1].cx * scale;
    spacingDims.push({ x0: xa, y0: y, x1: xb, y1: y, toScale: true, breakAt: null });
    const spacingText = formatLength(cs[1].cx - cs[0].cx);
    label("spacing", spacingText, centred(spacingText, (xa + xb) / 2), y + 11, "middle", "dim");
    if (cs.length === 4) {
      const y2 = y + DIM_ROW;
      const ma = (cs[0].cx + cs[1].cx) / 2;
      const mb = (cs[2].cx + cs[3].cx) / 2;
      spacingDims.push({ x0: ox + ma * scale, y0: y2, x1: ox + mb * scale, y1: y2, toScale: true, breakAt: null });
      const separationText = formatLength(mb - ma);
      label("separation", separationText, centred(separationText, ox + ((ma + mb) / 2) * scale), y2 + 11, "middle", "dim");
    }
  }

  const metres = niceLength(((width - 2 * pad) * 0.3) / scale);
  const scaleBar = { metres, px: metres * scale, label: formatLength(metres), x: 10, y: height - 10 };
  if (scaleBar.px > 0) label("scale", scaleBar.label, scaleBar.x + scaleBar.px + 6, scaleBar.y - 1, "start", "dim");

  return {
    width,
    height,
    scale,
    ox,
    oy,
    seabed: { py: seabedPy, toScale: !seabedAbove || p.burialToScale },
    surface: surfacePy !== null ? { py: surfacePy, toScale: p.waterToScale } : null,
    waterTop,
    plainScale,
    signsAbove: signRoom > 0,
    waterDim,
    burialDim,
    leader,
    radiusDim,
    spacingDims,
    scaleBar,
    labels,
  };
}
