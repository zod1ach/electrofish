/**
 * Values at points: the list of points a user pastes, and the table of exact
 * values that comes back (`POST /runs/{id}/points`) as CSV.
 *
 * A list is one point per line, `x, y` in metres in the map's own frame. The
 * separator may be a comma, a tab (a column pair copied from a spreadsheet), a
 * semicolon (where a comma is the decimal mark, `0,5; 1,25`) or spaces. A
 * first line of words (`x (m), y (m)`) is taken as a header and skipped;
 * blank lines and lines starting with `#` are ignored.
 */

import { shownColumns, type PointValues } from "@/lib/runs";
import { getUnitPrefs, type UnitPrefs } from "@/lib/unit-prefs";

/** Most points one request may ask for (backend `run_engine.POINTS_MAX`). */
export const POINTS_MAX = 5000;

export interface PointProblem {
  /** 1-based line number in the pasted text. */
  line: number;
  text: string;
  reason: string;
}

export interface ParsedPoints {
  points: [number, number][];
  problems: PointProblem[];
  /** True when the first line was a header and was skipped. */
  header: boolean;
}

const DECIMAL = /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i;
const DECIMAL_COMMA = /^[-+]?\d+,\d+(e[-+]?\d+)?$/i;

/** One field as a number, or null. `−` is a minus; a comma may be the decimal mark. */
function parseNumber(field: string, decimalComma: boolean): number | null {
  let text = field.trim().replace(/−/g, "-");
  if (decimalComma && DECIMAL_COMMA.test(text)) text = text.replace(",", ".");
  if (!DECIMAL.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

/** Fields of a line split on `separator`, without the empty ones a trailing separator leaves. */
function fieldsOf(line: string, separator: RegExp): string[] {
  const fields = line.split(separator).map((f) => f.trim());
  while (fields.length > 0 && fields[fields.length - 1] === "") fields.pop();
  return fields;
}

/** The ways a line may be split, most specific first. */
function splits(line: string): { fields: string[]; decimalComma: boolean }[] {
  const out: { fields: string[]; decimalComma: boolean }[] = [];
  if (/[\t;]/.test(line)) out.push({ fields: fieldsOf(line, /[\t;]/), decimalComma: true });
  if (line.includes(",")) out.push({ fields: fieldsOf(line, /,/), decimalComma: false });
  out.push({ fields: fieldsOf(line, /\s+/), decimalComma: true });
  return out;
}

/** The point on a line, or why there is none. */
function readLine(line: string): { point: [number, number] } | { reason: string; words: boolean } {
  const candidates = splits(line);
  for (const { fields, decimalComma } of candidates) {
    if (fields.length !== 2) continue;
    const x = parseNumber(fields[0], decimalComma);
    const y = parseNumber(fields[1], decimalComma);
    if (x !== null && y !== null) return { point: [x, y] };
  }
  const first = candidates[0].fields;
  const words = /[a-z]/i.test(line.replace(/e[-+]?\d/gi, ""));
  if (first.length > 2) return { reason: `Found ${first.length} values; expected two, x and y`, words };
  if (first.length < 2) return { reason: "Expected two numbers, x and y", words };
  return { reason: "Both values must be numbers", words };
}

export function parsePointList(text: string): ParsedPoints {
  const points: [number, number][] = [];
  const problems: PointProblem[] = [];
  let header = false;
  let seenContent = false;
  const lines = text.split(/\r\n|\r|\n/);
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const read = readLine(line);
    if ("point" in read) {
      points.push(read.point);
    } else if (!seenContent && read.words) {
      header = true;
    } else {
      problems.push({ line: i + 1, text: line, reason: read.reason });
    }
    seenContent = true;
  });
  return { points, problems, header };
}

/** Why a parsed list cannot be sent, or null. */
export function pointsProblem(parsed: ParsedPoints): string | null {
  if (parsed.problems.length > 0) {
    const first = parsed.problems[0];
    const more = parsed.problems.length - 1;
    return `Line ${first.line}: ${first.reason}${more > 0 ? ` (and ${more} more ${more === 1 ? "line" : "lines"})` : ""}.`;
  }
  if (parsed.points.length === 0) return "Add at least one point, x and y in metres.";
  if (parsed.points.length > POINTS_MAX) {
    return `At most ${POINTS_MAX.toLocaleString("en-GB")} points at once; the list has ${parsed.points.length.toLocaleString("en-GB")}.`;
  }
  return null;
}

/** A coordinate written for the point list: enough digits, no float noise. */
export function formatCoordinate(value: number): string {
  if (!Number.isFinite(value)) return "";
  const rounded = Number(value.toPrecision(8));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/** Points (a plot's probe pins) as the text of a point list. */
export function pointsToText(points: readonly { x: number; y: number }[]): string {
  return points.map((p) => `${formatCoordinate(p.x)}, ${formatCoordinate(p.y)}`).join("\n");
}

/** What the CSV and the table say about a point inside a conductor. */
export const INSIDE_NOTE = "Inside a conductor: no field is computed there";

/** Column heading with its unit: `|B| (µT)`. */
export function columnHeading(column: { label: string; unit: string }): string {
  return column.unit ? `${column.label} (${column.unit})` : column.label;
}

/** CSV of the values at points: number, position, one column per quantity (in the viewer's units), then a note. */
export function pointValuesToCsv(values: PointValues, prefs: UnitPrefs = getUnitPrefs()): string {
  const columns = shownColumns(values.columns, prefs);
  const field = (text: string) => (/[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
  const num = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? String(v) : "");
  const header = ["point", "x (m)", "y (m)", ...columns.map(columnHeading), "note"].map(field);
  const rows = [header.join(",")];
  for (let i = 0; i < values.count; i++) {
    rows.push(
      [
        String(i + 1),
        num(values.x_m[i]),
        num(values.y_m[i]),
        ...columns.map((c) => num(c.values[i])),
        values.inside[i] ? field(INSIDE_NOTE) : "",
      ].join(","),
    );
  }
  return rows.join("\n");
}
