/**
 * Installation stretches along a route, as the route profile's
 * `cover_segments` option stores them: one `from_km, to_km, kind, depth_m`
 * per line (`backend/api/cable_3d.py parse_cover_segments` reads the same).
 *
 * - `buried`: depth from the seabed down to the cable centre;
 * - `surface`: laid on the seabed, no depth;
 * - `berm`: on the seabed under rock reaching `depth` above it.
 */

export type CoverKind = "buried" | "surface" | "berm";

export interface CoverSegment {
  fromKm: string;
  toKm: string;
  kind: CoverKind;
  depthM: string;
}

export const COVER_KIND_LABELS: Record<CoverKind, string> = {
  buried: "Buried",
  surface: "Surface-laid",
  berm: "Rock berm",
};

const KIND_WORDS: Record<string, CoverKind> = {
  buried: "buried",
  burial: "buried",
  trenched: "buried",
  surface: "surface",
  "surface-laid": "surface",
  "surface laid": "surface",
  exposed: "surface",
  laid: "surface",
  berm: "berm",
  rock: "berm",
  "rock berm": "berm",
  "rock-berm": "berm",
  "rock placement": "berm",
  protected: "berm",
};

/** The stored text as rows; lines it cannot read are kept as best it can. */
export function parseCoverSegments(text: string | number | null | undefined): CoverSegment[] {
  if (text === null || text === undefined) return [];
  const rows: CoverSegment[] = [];
  for (const line of String(text).replace(/;/g, "\n").split(/\r?\n/)) {
    const body = line.split("#")[0].trim();
    if (!body) continue;
    const parts = body
      .replace(/\t/g, ",")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    rows.push({
      fromKm: parts[0] ?? "",
      toKm: parts[1] ?? "",
      kind: KIND_WORDS[(parts[2] ?? "").toLowerCase()] ?? "buried",
      depthM: parts[3] ?? "",
    });
  }
  return rows;
}

/** Rows back to the stored text. */
export function serialiseCoverSegments(rows: CoverSegment[]): string {
  return rows
    .map((r) => [r.fromKm.trim(), r.toKm.trim(), r.kind, r.kind === "surface" ? "" : r.depthM.trim()].filter((v, i) => i < 3 || v !== "").join(", "))
    .join("\n");
}

/** What is wrong with a row, if anything, in words. */
export function segmentProblem(row: CoverSegment): string | null {
  const from = Number(row.fromKm);
  const to = Number(row.toKm);
  if (row.fromKm.trim() === "" || row.toKm.trim() === "" || !Number.isFinite(from) || !Number.isFinite(to)) {
    return "Give the stretch's start and end in km";
  }
  if (from < 0 || to <= from) return "The end must be further along than the start";
  if (row.kind !== "surface") {
    const depth = Number(row.depthM);
    if (row.depthM.trim() === "" || !Number.isFinite(depth) || depth <= 0) {
      return row.kind === "buried" ? "Give the burial depth in m" : "Give the rock berm height in m";
    }
  }
  return null;
}

/** Stretches that overlap an earlier one: the later row wins there, which is rarely meant. */
export function overlappingRows(rows: CoverSegment[]): number[] {
  const out: number[] = [];
  rows.forEach((r, i) => {
    const a0 = Number(r.fromKm);
    const a1 = Number(r.toKm);
    if (!(a1 > a0)) return;
    for (let j = 0; j < i; j++) {
      const b0 = Number(rows[j].fromKm);
      const b1 = Number(rows[j].toKm);
      if (b1 > b0 && a0 < b1 && b0 < a1) {
        out.push(i);
        return;
      }
    }
  });
  return out;
}
