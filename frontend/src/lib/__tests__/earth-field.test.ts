/**
 * The background geomagnetic field switch of a DC cable (`include_earth`):
 * what a missing key means, the new-file default by project mode, which
 * analyses and options stay available, which parameters a batch may vary and
 * how a file's parameters are listed.
 */

import { describe, expect, it } from "vitest";

import {
  createInitialRunBuilderState,
  runBuilderReducer,
  validate,
} from "@/hooks/use-run-builder";
import {
  analysesFor,
  analysisUnavailableReason,
  applicableOptionFields,
  getAnalysis,
  inputLeavesOutEarth,
} from "@/lib/analyses";
import { basicPlotKeys } from "@/lib/basic-plots";
import { locationBatchProblem, sweepableParams } from "@/lib/batch-params";
import {
  dcNewFileValues,
  EARTH_FIELD_REQUIRED,
  earthFieldLeftOut,
  includesEarthField,
  isEarthOnlyKey,
} from "@/lib/earth-field";
import { buildFileSnapshot, labelledParams } from "@/lib/run-snapshot";
import { ALL_DC_PARAMS } from "@/lib/shared-param-defs";
import type { ProjectFile } from "@/types/project-files";
import type { FileSnapshot, RunPlots } from "@/types/runs";

const DC_FILE: ProjectFile = {
  id: "dc-1",
  project_id: "proj-1",
  category: "cable",
  sub_type: "dc_bipole",
  name: "Link",
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-01T00:00:00Z",
};

function dcParams(over: Record<string, string> = {}): Record<string, string> {
  const params: Record<string, string> = {};
  for (const p of ALL_DC_PARAMS) params[p.key] = String(p.default);
  delete params.include_earth;
  return { ...params, lat: "56.4", lng: "5.2", ...over };
}

function dcSnapshot(over: Record<string, string> = {}): FileSnapshot {
  return buildFileSnapshot(DC_FILE, { name: "Link", tag: "link", params: dcParams(over) });
}

describe("includesEarthField", () => {
  it("is on for a file without the key, and off only when switched off", () => {
    expect(includesEarthField({})).toBe(true);
    expect(includesEarthField(null)).toBe(true);
    expect(includesEarthField({ include_earth: "" })).toBe(true);
    expect(includesEarthField({ include_earth: "true" })).toBe(true);
    expect(includesEarthField({ include_earth: "false" })).toBe(false);
    expect(includesEarthField({ include_earth: false })).toBe(false);
  });

  it("names the parameters only the Earth field uses", () => {
    for (const key of ["cable_angle", "cable_slope", "B_earth_X", "B_earth_Y", "B_earth_Z", "wmm_date", "lat", "lng"]) {
      expect(isEarthOnlyKey(key)).toBe(true);
    }
    for (const key of ["I_DC", "r_DC", "buried", "burial_depth", "cable_config"]) {
      expect(isEarthOnlyKey(key)).toBe(false);
    }
  });

  it("reads the flag a run without the field returns", () => {
    expect(earthFieldLeftOut({ earth_field_included: false })).toBe(true);
    expect(earthFieldLeftOut({ max_cable_uT: 1 })).toBe(false);
    expect(earthFieldLeftOut(null)).toBe(false);
  });
});

describe("a new DC file", () => {
  it("leaves the field out in a Basic project and includes it in an Advanced one", () => {
    expect(dcNewFileValues("basic").include_earth).toBe("false");
    expect(dcNewFileValues("advanced").include_earth).toBe("true");
    expect(includesEarthField(dcNewFileValues("basic"))).toBe(false);
  });

  it("starts from the table's defaults otherwise", () => {
    const values = dcNewFileValues("basic");
    expect(values.I_DC).toBe("2046");
    expect(values.cable_angle).toBe("15.119");
    expect(values.B_earth_Z).toBe("53601");
  });
});

describe("the run builder", () => {
  const on = dcSnapshot();
  const off = dcSnapshot({ include_earth: "false" });

  it("marks the route profile and the area map unavailable without the field", () => {
    expect(inputLeavesOutEarth(off)).toBe(true);
    expect(inputLeavesOutEarth(on)).toBe(false);
    for (const id of ["dc-route-profile", "dc-area-map"] as const) {
      expect(analysisUnavailableReason(getAnalysis(id), off)).toBe(EARTH_FIELD_REQUIRED);
      expect(analysisUnavailableReason(getAnalysis(id), on)).toBeNull();
    }
    expect(analysisUnavailableReason(getAnalysis("dc-cross-section"), off)).toBeNull();
    // They are still listed, so the reason can be shown beside them.
    const listed = analysesFor({ kind: "file", file: DC_FILE }).map((a) => a.id);
    expect(listed).toContain("dc-route-profile");
  });

  it("refuses to run an unavailable analysis, naming the reason", () => {
    let state = createInitialRunBuilderState({ input: { kind: "file", file: DC_FILE }, inputSnapshot: off });
    state = runBuilderReducer(state, { type: "SET_ANALYSIS", analysisId: "dc-route-profile" });
    expect(validate(state)).toEqual([EARTH_FIELD_REQUIRED]);

    let withField = createInitialRunBuilderState({ input: { kind: "file", file: DC_FILE }, inputSnapshot: on });
    withField = runBuilderReducer(withField, { type: "SET_ANALYSIS", analysisId: "dc-route-profile" });
    expect(validate(withField)).not.toContain(EARTH_FIELD_REQUIRED);
  });

  it("hides the cross-section's Earth-field options without the field", () => {
    const fields = getAnalysis("dc-cross-section")!.options;
    const keys = (snapshot: FileSnapshot) => applicableOptionFields(fields, snapshot).map((f) => f.key);
    expect(keys(on)).toContain("anomaly_levels_nT");
    expect(keys(on)).toContain("angle_threshold");
    expect(keys(off)).not.toContain("anomaly_levels_nT");
    expect(keys(off)).not.toContain("angle_threshold");
    expect(keys(off)).toContain("levels_uT");
    expect(keys(off).length).toBe(fields.length - 2);
  });
});

describe("batches", () => {
  it("does not offer the cable direction of a cable without the field", () => {
    const on = sweepableParams("dc_bipole", "cable", dcParams()).map((p) => p.key);
    const off = sweepableParams("dc_bipole", "cable", dcParams({ include_earth: "false" })).map((p) => p.key);
    expect(on).toContain("cable_angle");
    expect(on).toContain("cable_slope");
    expect(off).not.toContain("cable_angle");
    expect(off).not.toContain("cable_slope");
    expect(off).toContain("I_DC");
    expect(off).not.toContain("include_earth");
    expect(on).not.toContain("include_earth");
  });

  it("needs the field for a location transect", () => {
    expect(locationBatchProblem("dc_bipole", dcParams())).toBeNull();
    expect(locationBatchProblem("dc_bipole", dcParams({ include_earth: "false" }))).toMatch(/background geomagnetic field/);
    expect(locationBatchProblem("hvac", {})).toBeNull();
  });
});

describe("file info", () => {
  it("says whether the field is included, Yes for an old file", () => {
    const row = (snapshot: FileSnapshot) => labelledParams(snapshot).find((p) => p.key === "include_earth");
    expect(row(dcSnapshot())?.value).toBe("Yes");
    expect(row(dcSnapshot({ include_earth: "true" }))?.value).toBe("Yes");
    expect(row(dcSnapshot({ include_earth: "false" }))?.value).toBe("No");
  });

  it("does not list the Earth field, the direction or the pin when it is off", () => {
    const keys = labelledParams(dcSnapshot({ include_earth: "false" })).map((p) => p.key);
    for (const key of ["cable_angle", "cable_slope", "B_earth_X", "B_earth_Y", "B_earth_Z", "lat", "lng"]) {
      expect(keys).not.toContain(key);
    }
    expect(keys).toContain("I_DC");
    const onKeys = labelledParams(dcSnapshot()).map((p) => p.key);
    expect(onKeys).toContain("cable_angle");
    expect(onKeys).toContain("B_earth_X");
    expect(onKeys).toContain("lat");
  });

  it("names the direction angles azimuth and inclination", () => {
    const labels = Object.fromEntries(labelledParams(dcSnapshot()).map((p) => [p.key, p.label]));
    expect(labels.cable_angle).toBe("Cable Azimuth (α)");
    expect(labels.cable_slope).toBe("Cable Inclination (β)");
  });
});

describe("basic plots", () => {
  it("keeps the cable-field plots a run without the field returns", () => {
    const plot = { type: "heatmap" } as unknown as RunPlots[string];
    const plots: RunPlots = { cable_field: plot, radial_profile: plot, seabed_profile: plot, field_above: plot };
    expect(basicPlotKeys("dc-cross-section", plots)).toEqual(["cable_field", "radial_profile", "field_above"]);
  });
});
