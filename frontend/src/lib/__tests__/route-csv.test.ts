import { describe, expect, it } from "vitest";
import {
  MAX_ROUTE_POINTS,
  badRowsText,
  columnName,
  detectDelimiter,
  douglasPeucker,
  dropThresholds,
  parseCoordinate,
  parseRouteCsv,
  roundUp2,
  routeCsvNotes,
  routeLengthKm,
  routeToCsv,
  segmentDistanceM,
  simplifyToFit,
  splitRow,
  type RoutePoint,
} from "../route-csv";

const BOM = String.fromCharCode(0xfeff);

describe("columnName", () => {
  it("drops case, quotes, units and degree suffixes", () => {
    expect(columnName("Latitude")).toBe("latitude");
    expect(columnName('"LON"')).toBe("lon");
    expect(columnName("Latitude (°)")).toBe("latitude");
    expect(columnName("lon [deg]")).toBe("lon");
    expect(columnName("lat_deg")).toBe("lat");
    expect(columnName("Longitude_WGS84")).toBe("longitude");
  });
});

describe("splitRow", () => {
  it("honours quotes and doubled quotes", () => {
    expect(splitRow('"a,b",2, 3 ', ",")).toEqual(["a,b", "2", "3"]);
    expect(splitRow('"say ""hi""";1', ";")).toEqual(['say "hi"', "1"]);
  });
  it("splits on runs of whitespace", () => {
    expect(splitRow("  50.1   -1.2 ", " ")).toEqual(["50.1", "-1.2"]);
  });
});

describe("parseCoordinate", () => {
  it("reads plain, signed, exponent, unicode minus and degree forms", () => {
    expect(parseCoordinate("50.91", false)).toBe(50.91);
    expect(parseCoordinate("-1.4", false)).toBe(-1.4);
    expect(parseCoordinate("−1.4", false)).toBe(-1.4);
    expect(parseCoordinate("5.091e1", false)).toBe(50.91);
    expect(parseCoordinate("50.9°", false)).toBe(50.9);
    expect(parseCoordinate('"12.5"', false)).toBe(12.5);
  });
  it("reads a decimal comma only when asked", () => {
    expect(parseCoordinate("50,91", true)).toBe(50.91);
    expect(parseCoordinate("50,91", false)).toBeNull();
  });
  it("rejects text", () => {
    expect(parseCoordinate("abc", false)).toBeNull();
    expect(parseCoordinate("", false)).toBeNull();
    expect(parseCoordinate("1.2.3", false)).toBeNull();
  });
});

describe("detectDelimiter", () => {
  it("finds comma, semicolon and tab", () => {
    expect(detectDelimiter(["50.1,-1.2", "50.2,-1.3"])).toBe(",");
    expect(detectDelimiter(["50.1;-1.2", "50.2;-1.3"])).toBe(";");
    expect(detectDelimiter(["50.1\t-1.2", "50.2\t-1.3"])).toBe("\t");
  });
  it("prefers the semicolon when commas are decimal commas", () => {
    expect(detectDelimiter(["50,1;-1,2", "50,2;-1,3"])).toBe(";");
  });
  it("falls back to whitespace", () => {
    expect(detectDelimiter(["50.1 -1.2", "50.2 -1.3"])).toBe(" ");
  });
});

describe("parseRouteCsv", () => {
  it("reads a header with the columns in any order", () => {
    const r = parseRouteCsv("Longitude,Name,Latitude\n-1.40,A,50.91\n-1.30,B,51.00\n");
    expect(r.error).toBeNull();
    expect(r.header).toEqual({ lat: "Latitude", lon: "Longitude" });
    expect(r.points).toEqual([
      { lat: 50.91, lng: -1.4 },
      { lat: 51, lng: -1.3 },
    ]);
  });

  it("accepts the short names, in any case", () => {
    for (const [lat, lon] of [
      ["lat", "lon"],
      ["LAT", "LONG"],
      ["latitude", "lng"],
      ["Y", "X"],
    ]) {
      const r = parseRouteCsv(`${lon},${lat}\n2,50\n3,51`);
      expect(r.error).toBeNull();
      expect(r.points[0]).toEqual({ lat: 50, lng: 2 });
    }
  });

  it("assumes latitude, longitude without a header", () => {
    const r = parseRouteCsv("50.91,-1.40\n51.00,-1.30");
    expect(r.header).toBeNull();
    expect(r.swapped).toBe(false);
    expect(r.points[0]).toEqual({ lat: 50.91, lng: -1.4 });
  });

  it("swaps columns when the first cannot be latitudes", () => {
    const r = parseRouteCsv("120.5,30.1\n121.0,30.4\n-170,10");
    expect(r.swapped).toBe(true);
    expect(r.points).toEqual([
      { lat: 30.1, lng: 120.5 },
      { lat: 30.4, lng: 121 },
      { lat: 10, lng: -170 },
    ]);
    expect(routeCsvNotes(r).some((n) => n.includes("swapped"))).toBe(true);
  });

  it("does not swap when only some first values are beyond ±90", () => {
    const r = parseRouteCsv("50,100\n120,10");
    expect(r.swapped).toBe(false);
    expect(r.badRows).toEqual([{ line: 2, reason: "Latitude outside −90° to 90°" }]);
  });

  it("reads semicolons with decimal commas", () => {
    const r = parseRouteCsv("lat;lon\n50,91;-1,40\n51,00;-1,30");
    expect(r.delimiter).toBe(";");
    expect(r.points).toEqual([
      { lat: 50.91, lng: -1.4 },
      { lat: 51, lng: -1.3 },
    ]);
  });

  it("reads tabs", () => {
    const r = parseRouteCsv("latitude\tlongitude\n50.91\t-1.40\n51.00\t-1.30");
    expect(r.delimiter).toBe("\t");
    expect(r.points).toHaveLength(2);
  });

  it("strips a byte-order mark and handles CRLF and CR line ends", () => {
    const crlf = parseRouteCsv(`${BOM}lat,lon\r\n50.9,-1.4\r\n51.0,-1.3\r\n`);
    expect(crlf.error).toBeNull();
    expect(crlf.header).toEqual({ lat: "lat", lon: "lon" });
    expect(crlf.points).toHaveLength(2);
    const cr = parseRouteCsv("50.9,-1.4\r51.0,-1.3");
    expect(cr.points).toHaveLength(2);
  });

  it("skips blank and comment lines and reports bad rows by line number", () => {
    const text = [
      "# exported route",
      "lat,lon",
      "",
      "50.9,-1.4",
      "abc,-1.3",
      "// note",
      "51.0",
      "95,1",
      "51.1,200",
      "51.15,400",
      "51.2,-1.2",
    ].join("\n");
    const r = parseRouteCsv(text);
    expect(r.error).toBeNull();
    expect(r.points).toHaveLength(3);
    expect(r.badRows).toEqual([
      { line: 5, reason: 'Not a number: "abc"' },
      { line: 7, reason: "A cell is missing" },
      { line: 8, reason: "Latitude outside −90° to 90°" },
      { line: 10, reason: "Longitude outside −180° to 180°" },
    ]);
    expect(r.wrapped).toBe(1);
    expect(r.points[1]).toEqual({ lat: 51.1, lng: -160 });
    expect(r.points[2]).toEqual({ lat: 51.2, lng: -1.2 });
    const notes = routeCsvNotes(r);
    expect(notes.some((n) => n.startsWith("Rows that could not be read were left out: line 5"))).toBe(true);
  });

  it("wraps longitudes between 180 and 360 to the west", () => {
    const r = parseRouteCsv("10,350\n11,355");
    expect(r.wrapped).toBe(2);
    expect(r.points[0].lng).toBeCloseTo(-10, 12);
  });

  it("drops consecutive repeats only", () => {
    const r = parseRouteCsv("50,1\n50,1\n51,1\n50,1");
    expect(r.duplicatesDropped).toBe(1);
    expect(r.points).toHaveLength(3);
  });

  it("needs at least two different points", () => {
    expect(parseRouteCsv("50,1").error).toMatch(/at least two/);
    expect(parseRouteCsv("50,1\n50,1").error).toMatch(/at least two/);
    expect(parseRouteCsv("").error).toMatch(/no rows/);
    expect(parseRouteCsv("lat,lon\nx,y").error).toMatch(/No row could be read/);
  });

  it("says when a header has no coordinate columns", () => {
    const r = parseRouteCsv("Easting,Northing\n450000,100000");
    expect(r.error).toMatch(/no latitude and longitude columns/);
  });

  it("does not take a bad first data row for a header", () => {
    const r = parseRouteCsv("50.1,abc\n50.2,-1\n50.3,-1.1");
    expect(r.header).toBeNull();
    expect(r.badRows).toEqual([{ line: 1, reason: 'Not a number: "abc"' }]);
    expect(r.points).toHaveLength(2);
  });

  it("simplifies a long route to the limit and states the tolerance", () => {
    // A gently wiggling line with 6000 points along 60 km.
    const lines = ["lat,lon"];
    for (let i = 0; i < 6000; i++) {
      const lng = -1 + i * 0.0001;
      const lat = 50 + 0.0005 * Math.sin(i / 7);
      lines.push(`${lat},${lng}`);
    }
    const r = parseRouteCsv(lines.join("\n"));
    expect(r.error).toBeNull();
    expect(r.simplified).not.toBeNull();
    expect(r.points.length).toBeLessThanOrEqual(MAX_ROUTE_POINTS);
    expect(r.simplified!.from).toBe(6000);
    expect(r.simplified!.to).toBe(r.points.length);
    expect(r.simplified!.toleranceM).toBeGreaterThan(0);
    expect(r.points[0]).toEqual({ lat: 50, lng: -1 });
    expect(routeCsvNotes(r).some((n) => n.startsWith("Simplified from 6,000"))).toBe(true);
  });
});

describe("simplification", () => {
  const straight: RoutePoint[] = Array.from({ length: 11 }, (_, i) => ({ lat: 50, lng: i * 0.01 }));

  it("measures the distance from a segment in metres", () => {
    const d = segmentDistanceM({ lat: 50.001, lng: 0.05 }, { lat: 50, lng: 0 }, { lat: 50, lng: 0.1 });
    expect(d).toBeGreaterThan(110);
    expect(d).toBeLessThan(112);
  });

  it("keeps only the ends of a straight line", () => {
    expect(douglasPeucker(straight, 1)).toEqual([straight[0], straight[10]]);
  });

  it("keeps a corner larger than the tolerance", () => {
    const corner = [{ lat: 50, lng: 0 }, { lat: 50.01, lng: 0.005 }, { lat: 50, lng: 0.01 }];
    expect(douglasPeucker(corner, 100)).toHaveLength(3);
    expect(douglasPeucker(corner, 5000)).toHaveLength(2);
  });

  it("every dropped point lies within the stated tolerance", () => {
    const pts: RoutePoint[] = Array.from({ length: 3000 }, (_, i) => ({
      lat: 50 + 0.01 * Math.sin(i / 50),
      lng: i * 0.001,
    }));
    const { points, toleranceM } = simplifyToFit(pts, 200);
    expect(points.length).toBeLessThanOrEqual(200);
    // Each dropped point is within the tolerance of the segment that spans it.
    let k = 0;
    for (let i = 0; i < pts.length; i++) {
      if (pts[i] === points[k]) {
        k++;
        continue;
      }
      expect(segmentDistanceM(pts[i], points[k - 1], points[k])).toBeLessThanOrEqual(toleranceM + 1e-6);
    }
  });

  it("drop thresholds agree with Douglas–Peucker at every tolerance", () => {
    const pts: RoutePoint[] = Array.from({ length: 400 }, (_, i) => ({
      lat: 50 + 0.02 * Math.sin(i / 13) + 0.005 * Math.cos(i / 3),
      lng: i * 0.002,
    }));
    const keepAbove = dropThresholds(pts);
    for (const tol of [0, 1, 10, 50, 200, 1000, 5000]) {
      const viaThresholds = pts.filter((_, i) => keepAbove[i] > tol);
      expect(viaThresholds).toEqual(douglasPeucker(pts, tol));
    }
  });

  it("rounds a tolerance up to two significant figures", () => {
    expect(roundUp2(12.01)).toBeCloseTo(13, 9);
    expect(roundUp2(12)).toBeCloseTo(12, 9);
    expect(roundUp2(0.0341)).toBeCloseTo(0.035, 9);
    expect(roundUp2(0)).toBe(0);
  });
});

describe("summary and export", () => {
  it("lists the first bad rows and counts the rest", () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({ line: i + 2, reason: "Expected two numbers" }));
    expect(badRowsText(rows)).toBe(
      "line 2 (expected two numbers), line 3 (expected two numbers), line 4 (expected two numbers), line 5 (expected two numbers), line 6 (expected two numbers) and 2 more",
    );
  });

  it("measures the route in km", () => {
    const km = routeLengthKm([
      { lat: 0, lng: 0 },
      { lat: 0, lng: 1 },
    ]);
    expect(km).toBeGreaterThan(111);
    expect(km).toBeLessThan(111.4);
  });

  it("writes latitude then longitude and reads back the same route", () => {
    const pts = [
      { lat: 50.9105, lng: -1.4049 },
      { lat: 51.1234567, lng: 2.5 },
    ];
    const text = routeToCsv(pts);
    expect(text.split("\n")[0]).toBe("latitude,longitude");
    expect(text.split("\n")[2]).toBe("51.123457,2.5");
    const back = parseRouteCsv(text);
    expect(back.points[0]).toEqual(pts[0]);
    expect(back.points[1].lat).toBeCloseTo(51.123457, 9);
  });
});
