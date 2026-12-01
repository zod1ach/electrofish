/**
 * Frontend contract layer.
 *
 * These cover the pure parts of the layer the Run Builder UI is built on: the
 * analysis option schema, the result-field dictionary, the poller rule and the
 * filename parsing used by the export/backup downloads. Anything that needs a
 * network or a DOM is deliberately left to a manual pass — this suite stays in
 * the `node` environment with no mocks.
 */

import { describe, expect, it } from "vitest";

import { defaultOptions, getAnalysis, type OptionField } from "@/lib/analyses";
import { filenameFromDisposition } from "@/lib/local-db";
import { POLL_MAX_CONSECUTIVE_ERRORS, isRunActive, isRunTerminal, pollDecision } from "@/lib/runs";
import { ApiError } from "@/lib/http";
import { labelledParams } from "@/lib/run-snapshot";
import { DC_CABLE_PARAMS, DC_CONFIG_ONLY } from "@/lib/shared-param-defs";
import { RESULT_FIELDS, formatDistanceToLevel, formatResult } from "@/lib/units";
import type { AnalysisId, FileSnapshot } from "@/types/runs";

function fieldOf(analysis: AnalysisId, key: string): OptionField {
  const def = getAnalysis(analysis);
  const field = def?.options.find((o) => o.key === key);
  if (!field) throw new Error(`${analysis} has no option '${key}'`);
  return field;
}

/* ── The option schema ── */

describe("analysis options", () => {
  it("keeps the default HVAC options", () => {
    const options = defaultOptions(getAnalysis("hvac-cross-section"));
    // Map resolution is a mesh preset; there is no grid size option.
    expect(options.mesh).toBe("fine");
    expect(options.grid_size).toBeUndefined();
    expect(options.x_min).toBe(-1);
    expect(options.x_max).toBe(1);
    expect(options.y_min).toBe(-1);
    expect(options.y_max).toBe(1);
    expect(options.r_max).toBe(3);
    expect(options.colorscale).toBe("viridis");
  });

  it("emits '' — not 0 — for options whose blank means 'backend default'", () => {
    // run_engine.forward_options skips blanks, so the params model applies its
    // own default (z_pos -> p_c/2, r_azimuthal -> the cable surface, profile
    // currents -> the cable's own). A 0 would not.
    const hvac = defaultOptions(getAnalysis("hvac-cross-section"));
    expect(hvac.z_pos).toBe("");
    expect(hvac.r_azimuthal).toBe("");
    expect(hvac.profile_currents).toBe("");

    // The pole spacing is a DC cable parameter, not a run option at all
    // (blank on the form means touching poles).
    for (const analysis of ["dc-cross-section", "dc-route-profile"] as const) {
      expect(defaultOptions(getAnalysis(analysis)).pole_spacing).toBeUndefined();
    }
    expect(defaultOptions(getAnalysis("dc-cross-section")).profile_currents).toBe("");
  });

  it("takes a cross-section's water depth from the cable file when it is a positive number", () => {
    const file = (water_depth: string | undefined): FileSnapshot => ({
      kind: "file",
      category: "cable",
      sub_type: "dc_bipole",
      name: "Cable",
      tag: "cable",
      magnetic: false,
      params: water_depth === undefined ? {} : { water_depth },
    });
    for (const analysis of ["hvac-cross-section", "dc-cross-section"] as const) {
      const def = getAnalysis(analysis);
      expect(defaultOptions(def, file("35")).water_depth).toBe("35");
      expect(defaultOptions(def, file("")).water_depth).toBe("");
      expect(defaultOptions(def, file(undefined)).water_depth).toBe("");
      expect(defaultOptions(def, file("0")).water_depth).toBe("");
      expect(defaultOptions(def, file("-4")).water_depth).toBe("");
      expect(defaultOptions(def, file("deep")).water_depth).toBe("");
      expect(defaultOptions(def).water_depth).toBe("");
    }
  });

  it("models the comma list as free text, not as a number", () => {
    // "1, 10, 100" would fail the numeric validation a `number` field gets.
    for (const analysis of ["hvac-cross-section", "dc-cross-section"] as const) {
      const field = fieldOf(analysis, "levels_uT");
      expect(field.type).toBe("text");
      expect(field.default).toBe("1, 10, 100");
    }
  });

  it("gives the DC radial profile its own 50 m range", () => {
    const field = fieldOf("dc-cross-section", "r_max");
    expect(field.type).toBe("number");
    expect(field.default).toBe(50);
    // The HVAC one keeps its own 3 m range.
    expect(fieldOf("hvac-cross-section", "r_max").default).toBe(3);
  });

  it("keeps the DC cable geometry on the cable, not in the run options", () => {
    for (const id of ["dc-cross-section", "dc-route-profile"] as const) {
      const options = defaultOptions(getAnalysis(id));
      expect(options.circuit_separation).toBeUndefined();
      expect(options.circuit_polarity).toBeUndefined();
      expect(options.pole_spacing).toBeUndefined();
    }
    expect(defaultOptions(getAnalysis("dc-cross-section")).field_output).toBe("resultant");
    // A single circuit unless the cable says otherwise; bipole-only settings.
    const separation = DC_CABLE_PARAMS.find((p) => p.key === "circuit_separation");
    const polarity = DC_CABLE_PARAMS.find((p) => p.key === "circuit_polarity");
    expect(separation?.default).toBe("");
    expect(separation?.optional).toBe(true);
    expect(polarity?.default).toBe("opposite");
    expect(DC_CONFIG_ONLY.circuit_separation).toEqual(["bipole"]);
    expect(DC_CONFIG_ONLY.circuit_polarity).toEqual(["bipole"]);
  });

  it("defaults the route profile to per-sample bearings at 1 m", () => {
    const route = defaultOptions(getAnalysis("dc-route-profile"));
    expect(route.bearing_mode).toBe("route");
    expect(route.eval_distance).toBe(1);
    // The sampling defaults.
    expect(route.step_size).toBe(100);
    // The seabed comes from the built-in bathymetry; blank corridors are automatic.
    expect(route.bathymetry).toBe("global");
    expect(route.water_depth).toBe("");
    expect(route.seabed_half_width).toBe("");
    expect(route.surface_half_width).toBe("");
    expect(route.angle_threshold).toBe(1);
    // The old maximum over a 2 m disc is gone.
    expect(route).not.toHaveProperty("cross_radius");
  });

  it("offers every field_output mode the backend accepts", () => {
    const hvac = fieldOf("hvac-cross-section", "field_output").options ?? [];
    expect(hvac.map((o) => o.value)).toEqual(["resultant", "components", "ellipse"]);
  });

  it("gives every select option a default that is one of its choices", () => {
    for (const def of ["hvac-cross-section", "dc-cross-section", "dc-route-profile"] as const) {
      const analysis = getAnalysis(def);
      const options = defaultOptions(analysis);
      for (const field of analysis?.options ?? []) {
        if (field.type !== "select" || field.key === "subset") continue;
        expect(field.options?.map((o) => o.value)).toContain(options[field.key]);
      }
    }
  });
});

/* ── Result fields ── */

describe("result fields", () => {
  it("knows every key the backend results return", () => {
    const keys = [
      "max_e_instantaneous_Vm", "min_e_instantaneous_Vm", "e_ellipticity",
      "max_anomaly_nT", "pole_spacing_m", "circuit_separation_m", "z_pos_m",
      "max_bfield_envelope_uT", "envelope_r_at_max_m", "envelope_z_at_max_m",
      "bearing_deg", "perturbation_at_eval", "cable_field_at_eval_uT",
      "b_norm_definition",
    ];
    for (const key of keys) {
      expect(RESULT_FIELDS[key], key).toBeDefined();
      expect(RESULT_FIELDS[key].label, key).not.toMatch(/_/);
    }
  });

  it("labels the batch peak columns in microtesla, not tesla", () => {
    expect(RESULT_FIELDS.calc_peak_b_field.unit).toBe("µT");
    expect(RESULT_FIELDS.calc_peak_e_field.unit).toBe("V/m");
  });

  it("renders b_norm_definition as its sentence rather than as a number", () => {
    const text = "max_bfield_uT is a phasor norm.";
    expect(formatResult("b_norm_definition", text).text).toBe(text);
  });

  it("reads distance_to_level_uT keyed by str(float(level))", () => {
    const rows = formatDistanceToLevel({ "100.0": 0.4, "1.0": 12.5, "10.0": null });
    expect(rows.map((r) => r.level)).toEqual([1, 10, 100]);
    expect(rows[0].label).toBe("1 µT");
    expect(rows[0].metres).toBe(12.5);
    // null = never fell below that level inside r_AC..r_max.
    expect(rows[1].metres).toBeNull();
    expect(rows[1].text).toBe("—");
  });

  it("ignores a value that is not a level map", () => {
    expect(formatDistanceToLevel(null)).toEqual([]);
    expect(formatDistanceToLevel([1, 2])).toEqual([]);
    expect(formatDistanceToLevel({ nonsense: 1 })).toEqual([]);
  });
});

/* ── Poller contract ── */

describe("pollDecision", () => {
  const apiError = (status: number) =>
    new ApiError({ status, detail: "boom", body: null, url: "/x", method: "GET" });

  it("stops immediately when the run was deleted", () => {
    expect(pollDecision(apiError(404), 1)).toBe("stop-deleted");
  });

  it("rides out a single transient failure", () => {
    expect(pollDecision(apiError(500), 1)).toBe("retry");
    expect(pollDecision(apiError(500), POLL_MAX_CONSECUTIVE_ERRORS - 1)).toBe("retry");
  });

  it("gives up after three consecutive failures", () => {
    expect(pollDecision(apiError(503), POLL_MAX_CONSECUTIVE_ERRORS)).toBe("stop-error");
    expect(pollDecision(new Error("offline"), POLL_MAX_CONSECUTIVE_ERRORS)).toBe("stop-error");
  });
});

describe("run status helpers", () => {
  it("treats cancelled as terminal", () => {
    expect(isRunActive("cancelled")).toBe(false);
    expect(isRunTerminal("cancelled")).toBe(true);
    expect(isRunTerminal("running")).toBe(false);
    expect(isRunActive("queued")).toBe(true);
  });
});

/* ── Download filenames ── */

describe("filenameFromDisposition", () => {
  it("reads the quoted filename the export sends", () => {
    expect(
      filenameFromDisposition('attachment; filename="My-Project-20260922T152603Z.emproj.json"'),
    ).toBe("My-Project-20260922T152603Z.emproj.json");
  });

  it("prefers the RFC 5987 form when both are present", () => {
    expect(
      filenameFromDisposition("attachment; filename=\"fallback.db\"; filename*=UTF-8''caf%C3%A9.db"),
    ).toBe("café.db");
  });

  it("returns null when the header is missing or has no filename", () => {
    expect(filenameFromDisposition(null)).toBeNull();
    expect(filenameFromDisposition("attachment")).toBeNull();
  });
});

/* ── run-snapshot: labels for the bipole circuit geometry ── */

describe("labelledParams", () => {
  const dcFile = (params: Record<string, string>): FileSnapshot => ({
    kind: "file",
    category: "cable",
    sub_type: "dc_bipole",
    name: "DC",
    tag: "dc",
    magnetic: false,
    params,
  });

  it("labels pole spacing with a unit instead of showing the raw key", () => {
    const rows = labelledParams(dcFile({ r_DC: "0.06", pole_spacing: "0.5" }));
    const row = rows.find((p) => p.key === "pole_spacing");
    expect(row).toEqual({
      key: "pole_spacing",
      label: "Pole Spacing",
      unit: "m",
      value: "0.5",
    });
  });

  it("still falls back to the bare key for anything unknown", () => {
    const rows = labelledParams(dcFile({ r_DC: "0.06", mystery: "7" }));
    expect(rows.find((p) => p.key === "mystery")).toEqual({
      key: "mystery",
      label: "mystery",
      unit: "",
      value: "7",
    });
  });
});
