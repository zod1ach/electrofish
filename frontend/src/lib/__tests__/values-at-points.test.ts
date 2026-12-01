/**
 * Values at points: reading a pasted point list, and the CSV of the values
 * the backend returns for it.
 */

import { describe, expect, it } from "vitest";
import {
  INSIDE_NOTE,
  POINTS_MAX,
  columnHeading,
  formatCoordinate,
  parsePointList,
  pointValuesToCsv,
  pointsProblem,
  pointsToText,
} from "@/lib/report/points";
import type { PointValues } from "@/lib/runs";

describe("a pasted point list", () => {
  it("reads comma, tab, semicolon and space separated pairs", () => {
    const parsed = parsePointList("0.5, 0\n1\t0.25\n-2;3\n4 5\n1e-3, -2.5e1");
    expect(parsed.points).toEqual([
      [0.5, 0],
      [1, 0.25],
      [-2, 3],
      [4, 5],
      [0.001, -25],
    ]);
    expect(parsed.problems).toEqual([]);
    expect(parsed.header).toBe(false);
  });

  it("takes a comma as the decimal mark where semicolons, tabs or spaces separate", () => {
    expect(parsePointList("0,5; 1,25\n2,5\t-0,75\n3,5 4,5").points).toEqual([
      [0.5, 1.25],
      [2.5, -0.75],
      [3.5, 4.5],
    ]);
    // With no other separator a comma separates.
    expect(parsePointList("1,2").points).toEqual([[1, 2]]);
  });

  it("skips a header line, blank lines, comments and a trailing separator", () => {
    const parsed = parsePointList("x (m), y (m)\n\n# the seabed line\n0.5, 0,\r\n 1 ;2; \n");
    expect(parsed.header).toBe(true);
    expect(parsed.points).toEqual([
      [0.5, 0],
      [1, 2],
    ]);
    expect(parsed.problems).toEqual([]);
  });

  it("reads a typographic minus", () => {
    expect(parsePointList("−0.5, −1").points).toEqual([[-0.5, -1]]);
  });

  it("names each line it cannot read, with its number", () => {
    const parsed = parsePointList("0, 0\n1, 2, 3\nabc, 1\n7\n0x10, 1");
    expect(parsed.points).toEqual([[0, 0]]);
    expect(parsed.problems.map((p) => p.line)).toEqual([2, 3, 4, 5]);
    expect(parsed.problems[0].reason).toBe("Found 3 values; expected two, x and y");
    expect(parsed.problems[1].reason).toBe("Both values must be numbers");
    expect(parsed.problems[2].reason).toBe("Expected two numbers, x and y");
    // Only the first line of content can be a header.
    expect(parsed.header).toBe(false);
  });

  it("says why a list cannot be sent", () => {
    expect(pointsProblem(parsePointList(""))).toBe("Add at least one point, x and y in metres.");
    expect(pointsProblem(parsePointList("1, 2\n3"))).toBe("Line 2: Expected two numbers, x and y.");
    expect(pointsProblem(parsePointList("1, 2\n3\nfoo"))).toBe(
      "Line 2: Expected two numbers, x and y (and 1 more line).",
    );
    const many = Array.from({ length: POINTS_MAX + 1 }, (_, i) => `${i}, 0`).join("\n");
    expect(pointsProblem(parsePointList(many))).toBe("At most 5,000 points at once; the list has 5,001.");
    expect(pointsProblem(parsePointList("1, 2"))).toBeNull();
  });
});

describe("pins as a point list", () => {
  it("writes coordinates without float noise and reads back the same points", () => {
    expect(formatCoordinate(0.30000000000000004)).toBe("0.3");
    expect(formatCoordinate(-0)).toBe("0");
    const text = pointsToText([
      { x: 0.1 + 0.2, y: -1.25 },
      { x: 12.5, y: 1e-7 },
    ]);
    expect(text).toBe("0.3, -1.25\n12.5, 1e-7");
    expect(parsePointList(text).points).toEqual([
      [0.3, -1.25],
      [12.5, 1e-7],
    ]);
  });
});

describe("the values as CSV", () => {
  const values: PointValues = {
    analysis: "dc-cross-section",
    count: 2,
    x_m: [0.06, 0.5],
    y_m: [0, 1],
    inside: [true, false],
    columns: [
      { key: "B", label: "|B| cable", unit: "µT", values: [null, 12.5] },
      { key: "log_ratio", label: "log10(|B_total| / |B_earth|)", unit: "", values: [null, -0.25] },
      { key: "angle", label: "Earth-field direction change", unit: "°", values: [null, 3] },
    ],
  };

  it("has a heading per quantity with its unit, and notes a point inside a conductor", () => {
    const lines = pointValuesToCsv(values).split("\n");
    expect(lines[0]).toBe(
      "point,x (m),y (m),|B| cable (µT),log10(|B_total| / |B_earth|),Earth-field direction change (°),note",
    );
    expect(lines[1]).toBe(`1,0.06,0,,,,${INSIDE_NOTE}`);
    expect(lines[2]).toBe("2,0.5,1,12.5,-0.25,3,");
    expect(lines).toHaveLength(3);
  });

  it("quotes a heading that carries a comma", () => {
    expect(columnHeading({ label: "|B|, total", unit: "nT" })).toBe("|B|, total (nT)");
    const csv = pointValuesToCsv({ ...values, columns: [{ key: "t", label: "|B|, total", unit: "nT", values: [1, 2] }] });
    expect(csv.split("\n")[0]).toBe('point,x (m),y (m),"|B|, total (nT)",note');
  });
});
