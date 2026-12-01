/**
 * The units field values are read in.
 *
 * Runs store the backend's units, which stay the record: µT for the cable's
 * magnetic flux density, V/m for the electric field, and nT for the Earth's
 * field and quantities compared with it (the anomaly, the cable's field at the
 * sea surface, the WMM maps). The viewer may prefer others; every place that
 * shows a value converts it on the way out, so changing a preference redraws
 * what is on screen without loading anything again:
 *
 *   magnetic flux density   µT (default), mT, mG, G, nT, or A/m — the field
 *                           strength H = B / µ₀ that corresponds to it
 *   electric field          V/m (default), mV/m, µV/m
 *   Earth's field           nT (default), µT
 *
 * A value's stored unit is read from its label ("|B| (µT)") or its result
 * key's definition (`lib/units.ts`). Derived-view recipes keep their levels in
 * the stored unit, so a saved threshold means the same thing in any unit.
 *
 * The preferences live in localStorage (guarded: private windows and blocked
 * storage fall back to the defaults) and follow changes made in another
 * window, so a plot pop-out stays in step.
 */

import type { PlotData } from "@/components/plot/types";

export type FluxUnit = "µT" | "mT" | "mG" | "G" | "nT" | "A/m";
export type ElectricUnit = "V/m" | "mV/m" | "µV/m";
export type EarthUnit = "nT" | "µT";

export interface UnitPrefs {
  /** Magnetic flux density of the cable's field (stored in µT). */
  flux: FluxUnit;
  /** Electric field (stored in V/m). */
  electric: ElectricUnit;
  /** The Earth's field and fields compared with it (stored in nT). */
  earth: EarthUnit;
}

export const DEFAULT_UNIT_PREFS: UnitPrefs = Object.freeze({ flux: "µT", electric: "V/m", earth: "nT" });

export const FLUX_UNITS: readonly FluxUnit[] = ["µT", "mT", "mG", "G", "nT", "A/m"];
export const ELECTRIC_UNITS: readonly ElectricUnit[] = ["V/m", "mV/m", "µV/m"];
export const EARTH_UNITS: readonly EarthUnit[] = ["nT", "µT"];

/** Permeability of free space (H/m). */
export const MU_0 = 4e-7 * Math.PI;

/** How many of each unit make one microtesla. 1 µT = 0.001 mT = 10 mG = 0.01 G = 1000 nT = 0.795775 A/m. */
export const PER_MICROTESLA: Readonly<Record<FluxUnit, number>> = {
  "µT": 1,
  mT: 1e-3,
  mG: 10,
  G: 0.01,
  nT: 1000,
  "A/m": 1e-6 / MU_0,
};

/** How many of each unit make one volt per metre. */
export const PER_VOLT_PER_METRE: Readonly<Record<ElectricUnit, number>> = {
  "V/m": 1,
  "mV/m": 1e3,
  "µV/m": 1e6,
};

/** How many of each unit make one nanotesla. */
export const PER_NANOTESLA: Readonly<Record<EarthUnit, number>> = {
  nT: 1,
  "µT": 1e-3,
};

/** The units a stored value can carry. */
export type StoredUnit = "µT" | "nT" | "V/m";

/** The stored unit a label's unit text names, or null when it is not one ("m", "°", "A"). */
export function storedUnit(unit: string | null | undefined): StoredUnit | null {
  // The Greek mu (U+03BC) and the micro sign (U+00B5) look alike; both mean micro.
  const u = (unit ?? "").trim().replace("μ", "µ");
  if (u === "µT" || u === "uT") return "µT";
  if (u === "nT") return "nT";
  if (u === "V/m") return "V/m";
  return null;
}

export interface UnitConversion {
  from: StoredUnit;
  /** Display value = stored value × factor. */
  factor: number;
  /** The unit to show. */
  unit: string;
}

/** How a value in `unit` is shown under `prefs`, or null when `unit` is not converted. */
export function unitConversion(unit: string | null | undefined, prefs: UnitPrefs = getUnitPrefs()): UnitConversion | null {
  const from = storedUnit(unit);
  if (!from) return null;
  if (from === "µT") return { from, factor: PER_MICROTESLA[prefs.flux], unit: prefs.flux };
  if (from === "nT") return { from, factor: PER_NANOTESLA[prefs.earth], unit: prefs.earth };
  return { from, factor: PER_VOLT_PER_METRE[prefs.electric], unit: prefs.electric };
}

/** True when the conversion changes nothing. */
function isIdentity(c: UnitConversion | null): boolean {
  return !c || (c.factor === 1 && c.unit === c.from);
}

/** A value with its unit, as shown. Units that are not converted pass through. */
export function displayValue(value: number, unit: string, prefs: UnitPrefs = getUnitPrefs()): { value: number; unit: string } {
  const c = unitConversion(unit, prefs);
  return c ? { value: value * c.factor, unit: c.unit } : { value, unit };
}

/** A shown value back in its stored unit (a level typed in the viewer's unit). */
export function storedValue(shown: number, unit: string, prefs: UnitPrefs = getUnitPrefs()): number {
  const c = unitConversion(unit, prefs);
  return c ? shown / c.factor : shown;
}

/** "|B| (µT)" → "|B| (mG)": every bracketed stored unit in a label replaced. */
export function convertLabel(label: string, prefs?: UnitPrefs): string;
export function convertLabel(label: string | undefined, prefs?: UnitPrefs): string | undefined;
export function convertLabel(label: string | undefined, prefs: UnitPrefs = getUnitPrefs()): string | undefined {
  if (!label) return label;
  return label.replace(/\(\s*([^()]+?)\s*\)/g, (whole, inner: string) => {
    const c = unitConversion(inner, prefs);
    return c ? `(${c.unit})` : whole;
  });
}

/**
 * A level line's label, "10 µT", in the viewer's unit ("100 mG"). A label
 * that is not a number and a stored unit is left as it is.
 */
export function convertLevelLabel(label: string | undefined, prefs: UnitPrefs = getUnitPrefs()): string | undefined {
  const m = /^\s*(-?\d+(?:\.\d+)?(?:e[-+]?\d+)?)\s*([^\d\s].*?)\s*$/i.exec(label ?? "");
  if (!m) return label;
  const c = unitConversion(m[2], prefs);
  if (!c || isIdentity(c)) return label;
  return `${Number((Number(m[1]) * c.factor).toPrecision(6))} ${c.unit}`;
}

/** The unit in a label's trailing brackets: "|B| (µT)" → "µT". */
function labelUnit(label: string | undefined): string {
  const m = /\(([^()]*)\)\s*$/.exec((label ?? "").trim());
  return m ? m[1].trim() : "";
}

const scale = (values: (number | null)[] | undefined, k: number) =>
  values?.map((v) => (typeof v === "number" ? v * k : v));

const scaleGrid = (grid: (number | null)[][] | undefined, k: number) => grid?.map((row) => scale(row, k) ?? row);

/** The factor applied to a plot's own values (z, y or r) under `prefs`; 1 when they are not converted. */
export function plotValueFactor(plot: PlotData, prefs: UnitPrefs = getUnitPrefs()): number {
  if (plot.displayUnits) return 1;
  const label = plot.type === "heatmap" ? plot.zlabel : plot.type === "polar" ? (plot.rlabel ?? plot.ylabel) : plot.ylabel;
  return unitConversion(labelUnit(label), prefs)?.factor ?? 1;
}

/**
 * A plot with its values and labels in the viewer's units: a map's z (and its
 * colour range, contour levels and middle), a line plot's y (and x when that
 * is a field too), a polar plot's radial values. Positions, angles and
 * isolines (which carry their own values and level) are left as they are.
 *
 * Returns the same object when nothing changes, and a converted plot is marked
 * (`displayUnits`) so converting it again leaves it alone.
 */
export function convertPlotUnits<P extends PlotData>(plot: P, prefs: UnitPrefs = getUnitPrefs()): P {
  if (!plot || plot.displayUnits) return plot;

  if (plot.type === "heatmap") {
    const c = unitConversion(labelUnit(plot.zlabel), prefs);
    if (isIdentity(c)) return plot;
    const k = c!.factor;
    const mul = (v: number | undefined) => (typeof v === "number" ? v * k : v);
    return {
      ...plot,
      displayUnits: true,
      z: scaleGrid(plot.z, k),
      zmin: mul(plot.zmin),
      zmax: mul(plot.zmax),
      zmid: mul(plot.zmid),
      contour_levels: plot.contour_levels?.map((v) => v * k),
      zlabel: convertLabel(plot.zlabel, prefs),
    };
  }

  if (plot.type === "polar") {
    const c = unitConversion(labelUnit(plot.rlabel ?? plot.ylabel), prefs);
    if (isIdentity(c)) return plot;
    const k = c!.factor;
    return {
      ...plot,
      displayUnits: true,
      r: scale(plot.r, k),
      polarSeries: plot.polarSeries?.map((s) => ({ ...s, r: scale(s.r, k) ?? s.r, label: convertLabel(s.label, prefs) })),
      rlabel: convertLabel(plot.rlabel, prefs),
      ylabel: convertLabel(plot.ylabel, prefs),
    };
  }

  // line and multi_line: y, and x when the x axis is a field too.
  const cy = unitConversion(labelUnit(plot.ylabel), prefs);
  const cx = unitConversion(labelUnit(plot.xlabel), prefs);
  if (isIdentity(cy) && isIdentity(cx)) return plot;
  const ky = cy ? cy.factor : 1;
  const kx = cx ? cx.factor : 1;
  return {
    ...plot,
    displayUnits: true,
    x: kx === 1 ? plot.x : (scale(plot.x, kx) as number[] | undefined),
    y: scale(plot.y, ky),
    y_range: plot.y_range ? ([plot.y_range[0] * ky, plot.y_range[1] * ky] as [number, number]) : plot.y_range,
    series: plot.series?.map((s) => ({
      ...s,
      x: kx === 1 ? s.x : (scale(s.x, kx) as number[]),
      y: scale(s.y, ky) ?? s.y,
      label: convertLabel(s.label, prefs),
    })),
    // A level line across a profile is a value of its y quantity too.
    shapes:
      ky === 1
        ? plot.shapes
        : plot.shapes?.map((s) => (s.type === "hline" ? { ...s, y: s.y * ky, label: convertLevelLabel(s.label, prefs) } : s)),
    xlabel: convertLabel(plot.xlabel, prefs),
    ylabel: convertLabel(plot.ylabel, prefs),
  };
}

/** A unit as a CSV column-name suffix: "µT" → "uT", "A/m" → "Am", "mV/m" → "mVm". */
export function unitTag(unit: string): string {
  return unit.replace(/[µμ]/g, "u").replace(/\//g, "");
}

/* ── The stored preferences ─────────────────────────────────────────────── */

const STORAGE_KEY = "em_unit_prefs";

/** Whatever was stored, made valid: unknown or missing entries take the default. */
export function sanitiseUnitPrefs(raw: unknown): UnitPrefs {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
    typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
  return {
    flux: pick(r.flux, FLUX_UNITS, DEFAULT_UNIT_PREFS.flux),
    electric: pick(r.electric, ELECTRIC_UNITS, DEFAULT_UNIT_PREFS.electric),
    earth: pick(r.earth, EARTH_UNITS, DEFAULT_UNIT_PREFS.earth),
  };
}

function load(): UnitPrefs {
  try {
    if (typeof localStorage === "undefined") return DEFAULT_UNIT_PREFS;
    const text = localStorage.getItem(STORAGE_KEY);
    return text ? sanitiseUnitPrefs(JSON.parse(text)) : DEFAULT_UNIT_PREFS;
  } catch {
    return DEFAULT_UNIT_PREFS;
  }
}

let current: UnitPrefs = load();
const listeners = new Set<() => void>();

function same(a: UnitPrefs, b: UnitPrefs): boolean {
  return a.flux === b.flux && a.electric === b.electric && a.earth === b.earth;
}

function publish(next: UnitPrefs) {
  if (same(next, current)) return;
  current = next;
  listeners.forEach((fn) => fn());
}

/** The current preferences. The same object until they change. */
export function getUnitPrefs(): UnitPrefs {
  return current;
}

/** Change some preferences; saved at once, and everything showing values redraws. */
export function setUnitPrefs(patch: Partial<UnitPrefs>): void {
  const next = sanitiseUnitPrefs({ ...current, ...patch });
  try {
    if (typeof localStorage !== "undefined") {
      if (same(next, DEFAULT_UNIT_PREFS)) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    /* storage blocked: the change still applies to this window */
  }
  publish(next);
}

/** Back to µT, V/m and nT. */
export function resetUnitPrefs(): void {
  setUnitPrefs(DEFAULT_UNIT_PREFS);
}

/** Called whenever the preferences change. Returns the unsubscribe. */
export function subscribeUnitPrefs(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/* Another window (a plot pop-out) changed them. */
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (e) => {
    if (e.key === STORAGE_KEY || e.key === null) publish(load());
  });
}

/** True when every preference is the default. */
export function isDefaultUnitPrefs(prefs: UnitPrefs = getUnitPrefs()): boolean {
  return same(prefs, DEFAULT_UNIT_PREFS);
}
