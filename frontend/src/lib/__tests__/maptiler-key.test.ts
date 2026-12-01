import { describe, expect, it } from "vitest";
import { mapLoadProblem } from "@/lib/maptiler-key";

describe("mapLoadProblem", () => {
  it("names a rejected key, before or after the style loaded", () => {
    const rejected = { status: 403, url: "https://api.maptiler.com/maps/dataviz-dark/style.json?key=x" };
    expect(mapLoadProblem(rejected, true)).toMatch(/did not accept this map key/);
    expect(mapLoadProblem({ ...rejected, status: 401 }, false)).toMatch(/did not accept/);
  });

  it("reports any failure before the basemap loads as no basemap", () => {
    expect(mapLoadProblem(new TypeError("Failed to fetch"), true)).toMatch(/internet connection/);
  });

  it("ignores a single missing tile once the map is up", () => {
    expect(mapLoadProblem({ status: 404, url: "https://api.maptiler.com/tiles/v3/1/2/3.pbf" }, false)).toBeNull();
    expect(mapLoadProblem(new TypeError("Failed to fetch"), false)).toBeNull();
  });
});
