/**
 * Where a map's contour values are written: one label per level, on the
 * longest stretch of that level's line inside the frame, turned to run along
 * it, and left out when it would overlap a label already placed.
 *
 * Pure geometry in output units (screen pixels, or points in a figure); the
 * screen and the figure renderer each draw the result their own way.
 */

import type * as d3 from "d3";

export type Pt = [number, number];

export interface FrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LevelLines {
  level: number;
  text: string;
  /** The level's lines, already projected to output units. */
  lines: Pt[][];
}

export interface PlacedLabel {
  level: number;
  text: string;
  /** Centre of the label. */
  x: number;
  y: number;
  /** Radians, kept within ±90° so the text never reads upside down. */
  angle: number;
}

/**
 * Join world-space segments `[x0, y0, x1, y1, …]` (a polar map's marching
 * squares output) into polylines through `project`, linking ends that meet.
 */
export function chainSegments(segs: number[], project: (x: number, y: number) => Pt): Pt[][] {
  const key = (p: Pt) => `${Math.round(p[0] * 100)},${Math.round(p[1] * 100)}`;
  const pieces: [Pt, Pt][] = [];
  for (let k = 0; k + 3 < segs.length; k += 4) {
    pieces.push([project(segs[k], segs[k + 1]), project(segs[k + 2], segs[k + 3])]);
  }
  const ends = new Map<string, number[]>();
  pieces.forEach(([a, b], i) => {
    for (const p of [a, b]) {
      const id = key(p);
      const list = ends.get(id);
      if (list) list.push(i);
      else ends.set(id, [i]);
    }
  });
  const used = new Uint8Array(pieces.length);
  const next = (p: Pt): Pt | null => {
    for (const i of ends.get(key(p)) ?? []) {
      if (used[i]) continue;
      used[i] = 1;
      const [a, b] = pieces[i];
      return key(a) === key(p) ? b : a;
    }
    return null;
  };
  const out: Pt[][] = [];
  for (let i = 0; i < pieces.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const line: Pt[] = [pieces[i][0], pieces[i][1]];
    for (let p = next(line[line.length - 1]); p; p = next(line[line.length - 1])) line.push(p);
    for (let p = next(line[0]); p; p = next(line[0])) line.unshift(p);
    out.push(line);
  }
  return out;
}

/**
 * The rings of a grid map's `d3.contours` polygon as polylines through
 * `project` (index space → output), split wherever a ring runs along the edge
 * of the grid: that part is the map's border, not a contour.
 */
export function gridContourLines(
  polygon: d3.ContourMultiPolygon,
  ncols: number,
  nrows: number,
  project: (col: number, row: number) => Pt,
): Pt[][] {
  const onEdge = (p: number[]) => p[0] <= 0 || p[0] >= ncols || p[1] <= 0 || p[1] >= nrows;
  const out: Pt[][] = [];
  for (const poly of polygon.coordinates) {
    for (const ring of poly) {
      let run: Pt[] = [];
      for (let i = 0; i < ring.length; i++) {
        if (onEdge(ring[i])) {
          if (run.length > 1) out.push(run);
          run = [];
          continue;
        }
        run.push(project(ring[i][0], ring[i][1]));
      }
      if (run.length > 1) out.push(run);
    }
  }
  return out;
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** Stretches of `line` whose points all lie inside `frame` shrunk by `inset`. */
function insideRuns(line: Pt[], frame: FrameRect, inset: number): Pt[][] {
  const inside = (p: Pt) =>
    p[0] >= frame.x + inset && p[0] <= frame.x + frame.w - inset && p[1] >= frame.y + inset && p[1] <= frame.y + frame.h - inset;
  const runs: Pt[][] = [];
  let run: Pt[] = [];
  for (const p of line) {
    if (inside(p)) run.push(p);
    else {
      if (run.length > 1) runs.push(run);
      run = [];
    }
  }
  if (run.length > 1) runs.push(run);
  return runs;
}

function lengthOf(run: Pt[]): number {
  let len = 0;
  for (let i = 1; i < run.length; i++) len += Math.hypot(run[i][0] - run[i - 1][0], run[i][1] - run[i - 1][1]);
  return len;
}

/** The point half way along `run`, and the direction of the line there. */
function midpoint(run: Pt[], len: number): { x: number; y: number; angle: number } {
  let left = len / 2;
  for (let i = 1; i < run.length; i++) {
    const [ax, ay] = run[i - 1];
    const [bx, by] = run[i];
    const d = Math.hypot(bx - ax, by - ay);
    if (d >= left && d > 0) {
      const t = left / d;
      // The direction over a few neighbours, so one kinked step does not tilt the text.
      const p0 = run[Math.max(0, i - 3)];
      const p1 = run[Math.min(run.length - 1, i + 2)];
      let angle = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
      if (angle > Math.PI / 2) angle -= Math.PI;
      else if (angle <= -Math.PI / 2) angle += Math.PI;
      return { x: ax + (bx - ax) * t, y: ay + (by - ay) * t, angle };
    }
    left -= d;
  }
  const last = run[run.length - 1];
  return { x: last[0], y: last[1], angle: 0 };
}

/**
 * One label per level. `measure` gives a text's width and `height` its line
 * height, in output units. A level whose longest stretch is too short to
 * carry its label, or whose label would overlap one already placed, gets
 * none; a few shorter stretches are tried before giving up.
 */
export function placeContourLabels(
  levels: LevelLines[],
  frame: FrameRect,
  measure: (text: string) => number,
  height: number,
): PlacedLabel[] {
  const placed: PlacedLabel[] = [];
  const boxes: Box[] = [];
  const pad = height * 0.3;
  for (const { level, text, lines } of levels) {
    const w = measure(text);
    const runs = lines
      .flatMap((line) => insideRuns(line, frame, height * 0.6))
      .map((run) => ({ run, len: lengthOf(run) }))
      .filter((r) => r.len >= w * 1.4)
      .sort((a, b) => b.len - a.len)
      .slice(0, 6);
    for (const { run, len } of runs) {
      const at = midpoint(run, len);
      // The turned label's bounding box.
      const c = Math.abs(Math.cos(at.angle));
      const s = Math.abs(Math.sin(at.angle));
      const hw = (w * c + height * s) / 2 + pad;
      const hh = (w * s + height * c) / 2 + pad;
      const box = { x0: at.x - hw, y0: at.y - hh, x1: at.x + hw, y1: at.y + hh };
      if (boxes.some((b) => overlaps(b, box))) continue;
      boxes.push(box);
      placed.push({ level, text, x: at.x, y: at.y, angle: at.angle });
      break;
    }
  }
  return placed;
}
