/**
 * Bounds of a bathymetry area: validation and fitting around a route.
 * Pure, so `lib/__tests__/bathymetry-area.test.ts` can check them.
 */

export const BOUNDS = [
  { key: "lon0", label: "Min longitude" },
  { key: "lon1", label: "Max longitude" },
  { key: "lat0", label: "Min latitude" },
  { key: "lat1", label: "Max latitude" },
] as const;

export type BoundKey = (typeof BOUNDS)[number]["key"];

/** The widest area the form accepts, in degrees either way. */
export const MAX_SPAN_DEG = 90;
/** Preview grid nodes per side. */
export const PREVIEW_NODES = 160;

export function parseBound(value: string | undefined): number {
  const s = (value ?? "").trim();
  return s === "" ? NaN : Number(s);
}

/** What is wrong with each bound, if anything. */
export function boundProblems(values: Record<string, string>): Partial<Record<BoundKey, string>> {
  const out: Partial<Record<BoundKey, string>> = {};
  const v = {
    lon0: parseBound(values.lon0),
    lon1: parseBound(values.lon1),
    lat0: parseBound(values.lat0),
    lat1: parseBound(values.lat1),
  };
  for (const { key } of BOUNDS) {
    const raw = (values[key] ?? "").trim();
    if (raw !== "" && raw !== "-" && !Number.isFinite(v[key])) out[key] = "Enter a number";
  }
  for (const key of ["lat0", "lat1"] as const) {
    if (!out[key] && Number.isFinite(v[key]) && Math.abs(v[key]) > 90) out[key] = "Between -90° and 90°";
  }
  if (!out.lon1 && Number.isFinite(v.lon0) && Number.isFinite(v.lon1)) {
    if (v.lon1 <= v.lon0) out.lon1 = "Must be greater than the min longitude";
    else if (v.lon1 - v.lon0 > MAX_SPAN_DEG) out.lon1 = `At most ${MAX_SPAN_DEG}° wide`;
  }
  if (!out.lat1 && Number.isFinite(v.lat0) && Number.isFinite(v.lat1)) {
    if (v.lat1 <= v.lat0) out.lat1 = "Must be greater than the min latitude";
    else if (v.lat1 - v.lat0 > MAX_SPAN_DEG) out.lat1 = `At most ${MAX_SPAN_DEG}° tall`;
  }
  return out;
}

/** A box around a route, padded by a tenth of its size (at least 0.2°). */
export function boxAround(points: [number, number][]): Record<BoundKey, string> | null {
  const finite = points.filter(([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat));
  if (finite.length < 2) return null;
  const lons = finite.map((p) => p[0]);
  const lats = finite.map((p) => p[1]);
  const [lon0, lon1] = [Math.min(...lons), Math.max(...lons)];
  const [lat0, lat1] = [Math.min(...lats), Math.max(...lats)];
  const padLon = Math.max(0.2, 0.1 * (lon1 - lon0));
  const padLat = Math.max(0.2, 0.1 * (lat1 - lat0));
  const fix = (v: number) => String(Number(v.toFixed(3)));
  return {
    lon0: fix(lon0 - padLon),
    lon1: fix(lon1 + padLon),
    lat0: fix(Math.max(-90, lat0 - padLat)),
    lat1: fix(Math.min(90, lat1 + padLat)),
  };
}

