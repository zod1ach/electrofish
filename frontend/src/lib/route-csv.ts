/**
 * A cable route read from, and written to, a CSV of latitudes and longitudes.
 *
 *   latitude,longitude          lat;lon            50.91<TAB>-1.40
 *   50.9105,-1.4049             50,91;-1,40        50.95<TAB>-1.35
 *
 * - The delimiter is a comma, a semicolon or a tab (whitespace as a last
 *   resort). With a semicolon or a tab, a decimal comma ("50,91") is read as a
 *   decimal point.
 * - An optional header row names the columns in any order: lat / latitude / y
 *   and lon / long / longitude / lng / x, in any case, with or without a unit
 *   ("Latitude (°)", "lon_deg"). Without a header the columns are latitude
 *   then longitude; when every first value lies beyond ±90° and every second
 *   one within it, the columns were the other way round and are swapped.
 * - Blank lines and comment lines (# or //) are skipped. A row that cannot be
 *   read is reported with its line number and left out.
 * - Repeated consecutive points are dropped. More than `MAX_ROUTE_POINTS`
 *   points are simplified with Douglas–Peucker, at the smallest tolerance
 *   that fits, reported in metres.
 *
 * Pure: no DOM.
 */

import { totalLineKm } from "./geo-utils";

/** A route point, in the shape the WMM line form and map use. */
export interface RoutePoint {
  lat: number;
  lng: number;
}

/** The most points a route keeps; beyond it the route is simplified. */
export const MAX_ROUTE_POINTS = 2000;

/** Rows listed by line number before the rest are only counted. */
export const LISTED_BAD_ROWS = 5;

/** Mean Earth radius (m) for the simplification distances. */
const EARTH_RADIUS_M = 6_371_008.8;

export type RouteDelimiter = "," | ";" | "\t" | " ";

export interface BadRow {
  /** 1-based line number in the file. */
  line: number;
  reason: string;
}

export interface RouteCsvResult {
  /** The route to use: read, de-duplicated and, when needed, simplified. */
  points: RoutePoint[];
  /** Why the file cannot be used, or null when it can. */
  error: string | null;
  delimiter: RouteDelimiter;
  /** The header's column names for latitude and longitude, or null without a header. */
  header: { lat: string; lon: string } | null;
  /** No header and the columns were longitude, latitude: they were swapped. */
  swapped: boolean;
  /** Rows read as points, before de-duplication and simplification. */
  rowsRead: number;
  badRows: BadRow[];
  /** Consecutive repeats dropped. */
  duplicatesDropped: number;
  /** Longitudes given as 180–360° and wrapped to −180–180°. */
  wrapped: number;
  /** Set when the route was simplified to fit `MAX_ROUTE_POINTS`. */
  simplified: { from: number; to: number; toleranceM: number } | null;
}

/* ── Reading ─────────────────────────────────────────────────────────────── */

const LAT_NAMES = new Set(["lat", "latitude", "y"]);
const LON_NAMES = new Set(["lon", "long", "longitude", "lng", "x"]);

/** "Latitude (°)" → "latitude"; "LON_deg" → "lon"; quotes and units dropped. */
export function columnName(raw: string): string {
  return raw
    .trim()
    .replace(/^"(.*)"$/, "$1")
    .toLowerCase()
    .replace(/\(.*?\)|\[.*?\]/g, "")
    .replace(/[°\s]+/g, " ")
    .trim()
    .replace(/[\s_-]*(deg|degrees|dd|wgs84)$/, "")
    .trim();
}

/** One row split on `delimiter`, honouring double quotes. */
export function splitRow(line: string, delimiter: RouteDelimiter): string[] {
  if (delimiter === " ") return line.trim().split(/\s+/);
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === delimiter) {
      out.push(field);
      field = "";
    } else {
      field += ch;
    }
  }
  out.push(field);
  return out.map((f) => f.trim());
}

/** A coordinate typed into a cell: "−1.40", "50,91" (with a decimal comma), "50.9°". */
export function parseCoordinate(text: string, decimalComma: boolean): number | null {
  let t = text.trim().replace(/^"(.*)"$/, "$1").trim().replace(/[−–]/g, "-").replace(/°$/, "");
  if (decimalComma && /^[-+]?\d*,\d+$/.test(t)) t = t.replace(",", ".");
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** A byte-order mark at the start of the file (Excel writes one). */
const BOM = new RegExp(`^${String.fromCharCode(0xfeff)}`);

const isComment = (line: string) => /^\s*(#|\/\/)/.test(line);

/** The delimiter that splits the most rows into two or more fields (tab, then semicolon, then comma on ties). */
export function detectDelimiter(lines: string[]): RouteDelimiter {
  const sample = lines.slice(0, 50);
  let best: RouteDelimiter = ",";
  let bestCount = -1;
  for (const d of ["\t", ";", ","] as const) {
    const count = sample.filter((l) => splitRow(l, d).filter((f) => f !== "").length >= 2).length;
    if (count > bestCount) {
      best = d;
      bestCount = count;
    }
  }
  if (bestCount <= 0 && sample.some((l) => l.trim().split(/\s+/).length >= 2)) return " ";
  return best;
}

interface RawPoint {
  line: number;
  a: number;
  b: number;
}

/**
 * Read a route CSV. Never throws: a file that cannot be used comes back with
 * `error` set and whatever could be said about it.
 */
export function parseRouteCsv(text: string): RouteCsvResult {
  const result: RouteCsvResult = {
    points: [],
    error: null,
    delimiter: ",",
    header: null,
    swapped: false,
    rowsRead: 0,
    badRows: [],
    duplicatesDropped: 0,
    wrapped: 0,
    simplified: null,
  };

  const all = text.replace(BOM, "").split(/\r\n|\r|\n/);
  const content: { line: number; text: string }[] = [];
  all.forEach((t, i) => {
    if (t.trim() !== "" && !isComment(t)) content.push({ line: i + 1, text: t });
  });
  if (content.length === 0) {
    result.error = "The file has no rows to read.";
    return result;
  }

  const delimiter = detectDelimiter(content.map((c) => c.text));
  result.delimiter = delimiter;
  const decimalComma = delimiter !== ",";

  /* The first row is a header when it names a coordinate column, or when
   * none of its cells is a number. */
  let latCol = 0;
  let lonCol = 1;
  let rows = content;
  const first = splitRow(content[0].text, delimiter);
  const names = first.map(columnName);
  const namesColumn = names.some((n) => LAT_NAMES.has(n) || LON_NAMES.has(n));
  const noNumbers = first.every((f) => f === "" || parseCoordinate(f, decimalComma) === null);
  if (namesColumn || noNumbers) {
    const pick = (set: Set<string>, prefer: string[]) => {
      for (const name of prefer) {
        const i = names.indexOf(name);
        if (i >= 0) return i;
      }
      return names.findIndex((n) => set.has(n));
    };
    const la = pick(LAT_NAMES, ["latitude", "lat"]);
    const lo = pick(LON_NAMES, ["longitude", "lon", "long", "lng"]);
    if (la < 0 || lo < 0 || la === lo) {
      result.error =
        "The first row looks like a header, but it has no latitude and longitude columns. Name them lat and lon (or latitude and longitude), or leave the header out with latitude first.";
      return result;
    }
    latCol = la;
    lonCol = lo;
    result.header = { lat: first[la].replace(/^"(.*)"$/, "$1"), lon: first[lo].replace(/^"(.*)"$/, "$1") };
    rows = content.slice(1);
  }

  /* Read every row as two numbers. */
  const raw: RawPoint[] = [];
  const need = Math.max(latCol, lonCol) + 1;
  for (const row of rows) {
    const cells = splitRow(row.text, delimiter);
    if (cells.length < need || cells[latCol] === "" || cells[lonCol] === "") {
      result.badRows.push({ line: row.line, reason: result.header ? "A cell is missing" : "Expected two numbers" });
      continue;
    }
    const a = parseCoordinate(cells[latCol], decimalComma);
    const b = parseCoordinate(cells[lonCol], decimalComma);
    if (a === null || b === null) {
      const bad = a === null ? cells[latCol] : cells[lonCol];
      result.badRows.push({ line: row.line, reason: `Not a number: "${bad.slice(0, 24)}"` });
      continue;
    }
    raw.push({ line: row.line, a, b });
  }

  /* Without a header: longitude first when the first column cannot be latitudes. */
  if (!result.header && raw.length > 0) {
    const firstBeyond = raw.every((p) => Math.abs(p.a) > 90);
    const secondWithin = raw.every((p) => Math.abs(p.b) <= 90);
    if (firstBeyond && secondWithin) {
      result.swapped = true;
      for (const p of raw) [p.a, p.b] = [p.b, p.a];
    }
  }

  /* Range checks. */
  const read: RoutePoint[] = [];
  for (const p of raw) {
    let lng = p.b;
    if (Math.abs(p.a) > 90) {
      result.badRows.push({ line: p.line, reason: "Latitude outside −90° to 90°" });
      continue;
    }
    if (lng > 180 && lng <= 360) {
      lng -= 360;
      result.wrapped += 1;
    }
    if (lng < -180 || lng > 180) {
      result.badRows.push({ line: p.line, reason: "Longitude outside −180° to 180°" });
      continue;
    }
    read.push({ lat: p.a, lng });
  }
  result.badRows.sort((x, y) => x.line - y.line);
  result.rowsRead = read.length;

  /* Repeated consecutive points add nothing to a route. */
  const unique: RoutePoint[] = [];
  for (const p of read) {
    const last = unique[unique.length - 1];
    if (last && last.lat === p.lat && last.lng === p.lng) {
      result.duplicatesDropped += 1;
      continue;
    }
    unique.push(p);
  }

  if (unique.length < 2) {
    result.error =
      read.length === 0
        ? "No row could be read as a latitude and a longitude."
        : "A route needs at least two different points.";
    result.points = unique;
    return result;
  }

  if (unique.length > MAX_ROUTE_POINTS) {
    const { points, toleranceM } = simplifyToFit(unique, MAX_ROUTE_POINTS);
    result.simplified = { from: unique.length, to: points.length, toleranceM };
    result.points = points;
  } else {
    result.points = unique;
  }
  return result;
}

/* ── Douglas–Peucker ─────────────────────────────────────────────────────── */

/** Distance (m) from `p` to the segment a–b, on a plane local to the segment. */
export function segmentDistanceM(p: RoutePoint, a: RoutePoint, b: RoutePoint): number {
  const rad = Math.PI / 180;
  const k = Math.cos(((a.lat + b.lat) / 2) * rad);
  const dLon = (lng: number) => {
    let d = lng - a.lng;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    return d;
  };
  const bx = dLon(b.lng) * rad * k * EARTH_RADIUS_M;
  const by = (b.lat - a.lat) * rad * EARTH_RADIUS_M;
  const px = dLon(p.lng) * rad * k * EARTH_RADIUS_M;
  const py = (p.lat - a.lat) * rad * EARTH_RADIUS_M;
  const len2 = bx * bx + by * by;
  const t = len2 > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / len2)) : 0;
  return Math.hypot(px - t * bx, py - t * by);
}

/** Douglas–Peucker: the points kept at `toleranceM`, first and last always included. */
export function douglasPeucker(points: RoutePoint[], toleranceM: number): RoutePoint[] {
  const n = points.length;
  if (n <= 2) return points.slice();
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop()!;
    let worst = -1;
    let at = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const d = segmentDistanceM(points[i], points[i0], points[i1]);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at >= 0 && worst > toleranceM) {
      keep[at] = 1;
      stack.push([i0, at], [at, i1]);
    }
  }
  return points.filter((_, i) => keep[i] === 1);
}

/** Round up to two significant figures, so a stated tolerance is never below the one used. */
export function roundUp2(value: number): number {
  if (!(value > 0)) return 0;
  const step = 10 ** (Math.floor(Math.log10(value)) - 1);
  return Math.ceil(value / step - 1e-9) * step;
}

/**
 * The tolerance (m) above which Douglas–Peucker drops each point.
 *
 * Which point splits an interval does not depend on the tolerance (it is
 * always the furthest one); the tolerance only decides where the splitting
 * stops. So a point survives a tolerance τ exactly when its own split
 * distance and those of every split above it exceed τ: one full pass gives
 * every point's threshold. The two ends never drop (Infinity).
 */
export function dropThresholds(points: RoutePoint[]): Float64Array {
  const n = points.length;
  const keepAbove = new Float64Array(n);
  if (n === 0) return keepAbove;
  keepAbove[0] = Infinity;
  keepAbove[n - 1] = Infinity;
  const stack: [number, number, number][] = [[0, n - 1, Infinity]];
  while (stack.length) {
    const [i0, i1, cap] = stack.pop()!;
    let worst = -1;
    let at = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const d = segmentDistanceM(points[i], points[i0], points[i1]);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at < 0) continue;
    const threshold = Math.min(worst, cap);
    keepAbove[at] = threshold;
    stack.push([i0, at, threshold], [at, i1, threshold]);
  }
  return keepAbove;
}

/**
 * The route simplified to at most `max` points, at the smallest tolerance
 * that gets there. The tolerance is stated rounded up to two significant
 * figures, and the route is simplified at that stated value, so no dropped
 * point lies further than it from the simplified line.
 */
export function simplifyToFit(points: RoutePoint[], max: number): { points: RoutePoint[]; toleranceM: number } {
  if (points.length <= max) return { points: points.slice(), toleranceM: 0 };
  const keepAbove = dropThresholds(points);
  const inner = Array.from(keepAbove.subarray(1, points.length - 1)).sort((a, b) => b - a);
  // Keeping `max - 2` inner points: the tolerance is the next point's threshold.
  const needed = inner[Math.max(0, max - 2)] ?? 0;
  const stated = roundUp2(needed);
  return { points: points.filter((_, i) => keepAbove[i] > stated), toleranceM: stated };
}

/* ── Summary and writing ─────────────────────────────────────────────────── */

/** Route length in km along the points (haversine, as the form shows it). */
export function routeLengthKm(points: RoutePoint[]): number {
  return points.length >= 2 ? totalLineKm(points) : 0;
}

/** "line 4 (not a number), line 9 (…)" for the first rows, then a count. */
export function badRowsText(rows: BadRow[], listed = LISTED_BAD_ROWS): string {
  const shown = rows.slice(0, listed).map((r) => `line ${r.line} (${r.reason.charAt(0).toLowerCase()}${r.reason.slice(1)})`);
  const more = rows.length - shown.length;
  return more > 0 ? `${shown.join(", ")} and ${more} more` : shown.join(", ");
}

/** What the preview tells the user about the import, one sentence each. */
export function routeCsvNotes(result: RouteCsvResult): string[] {
  const notes: string[] = [];
  if (result.header) notes.push(`Columns read: latitude from "${result.header.lat}", longitude from "${result.header.lon}".`);
  if (result.swapped) {
    notes.push("The first column held values beyond ±90°, so it was read as longitude and the columns were swapped.");
  }
  if (result.badRows.length === 1) {
    notes.push(`One row could not be read and was left out: ${badRowsText(result.badRows)}.`);
  } else if (result.badRows.length > 1) {
    notes.push(`Rows that could not be read were left out: ${badRowsText(result.badRows)}.`);
  }
  if (result.wrapped) {
    notes.push(`Longitudes between 180° and 360° were wrapped to −180° to 0° (west of Greenwich): ${result.wrapped} of them.`);
  }
  if (result.duplicatesDropped) {
    notes.push(
      result.duplicatesDropped === 1
        ? "A repeated point was dropped."
        : `Repeated points dropped: ${result.duplicatesDropped}.`,
    );
  }
  if (result.simplified) {
    const s = result.simplified;
    notes.push(
      `Simplified from ${s.from.toLocaleString("en-GB")} to ${s.to.toLocaleString("en-GB")} points to fit the limit of ${MAX_ROUTE_POINTS.toLocaleString("en-GB")}: no dropped point is more than ${formatMetres(s.toleranceM)} from the route.`,
    );
  }
  return notes;
}

/** "12 m", "0.35 m", "1.2 km". */
export function formatMetres(m: number): string {
  if (m >= 1000) return `${Number((m / 1000).toPrecision(3))} km`;
  return `${Number(m.toPrecision(2))} m`;
}

/** CSV text of a route: a header row, then latitude and longitude per line. */
export function routeToCsv(points: RoutePoint[]): string {
  const num = (v: number) => String(Number(v.toFixed(6)));
  return ["latitude,longitude", ...points.map((p) => `${num(p.lat)},${num(p.lng)}`)].join("\n");
}
