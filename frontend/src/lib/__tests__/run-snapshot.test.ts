/**
 * Unit tests for `lib/run-snapshot.ts`.
 *
 * A snapshot is what makes a stored run reproducible: it freezes the file's
 * parameters at launch time so the run keeps showing what it actually used
 * after the source file is edited. The tolerant coercion in this module exists
 * because older stored snapshots may hold the JSON columns as raw JSON
 * strings — that tolerance is exercised here so it does
 * not quietly rot.
 */

import { describe, expect, it } from "vitest";

import {
  batchFixedParams,
  batchSweepParameters,
  batchSweptAxes,
  buildBatchSnapshot,
  buildFileSnapshot,
  defaultRunName,
  splitRunNumber,
  inputId,
  inputLabel,
  isBatchSnapshot,
  isFileSnapshot,
  labelledParams,
} from "@/lib/run-snapshot";
import type { BatchFolder, ProjectFile } from "@/types/project-files";
import type { BatchSnapshot, FileSnapshot } from "@/types/runs";

/* ── Fixtures ─────────────────────────────────────────────────────────── */

function hvacFile(over: Partial<ProjectFile> = {}): ProjectFile {
  return {
    id: "file-1",
    project_id: "proj-1",
    category: "cable",
    sub_type: "hvac",
    name: "Cable HVAC #1",
    created_at: "2026-09-01T00:00:00Z",
    updated_at: "2026-09-01T00:00:00Z",
    ...over,
  };
}

function batchFolder(over: Partial<BatchFolder> = {}): BatchFolder {
  return {
    id: "batch-1",
    project_id: "proj-1",
    parent_file_id: "file-1",
    name: "Current sweep",
    tag: "current_sweep",
    cable_model_type: "hvac",
    batch_mode: "non_magnetic",
    base_params: { I_AC: "1000", f: "50" },
    sweep_config: {
      parameters: [
        { key: "I_AC", label: "Current", unit: "A", min: 500, max: 1500, step: 500, values: [500, 1000, 1500] },
      ],
    },
    total_runs: 3,
    estimated_size_bytes: 30_000,
    status: "ready",
    created_at: "2026-09-01T00:00:00Z",
    ...over,
  };
}

/* ── Input reference ──────────────────────────────────────────────────── */

describe("inputLabel and inputId", () => {
  it("reads a file input", () => {
    const input = { kind: "file", file: hvacFile() } as const;
    expect(inputLabel(input)).toBe("Cable HVAC #1");
    expect(inputId(input)).toBe("file-1");
  });

  it("reads a batch input from the folder, not the parent file", () => {
    const input = { kind: "batch", folder: batchFolder(), parentFile: hvacFile() } as const;
    expect(inputLabel(input)).toBe("Current sweep");
    expect(inputId(input)).toBe("batch-1");
  });
});

/* ── buildFileSnapshot ────────────────────────────────────────────────── */

describe("buildFileSnapshot", () => {
  it("captures the file data verbatim", () => {
    const snapshot = buildFileSnapshot(hvacFile(), {
      name: "North Sea cable",
      tag: "north_sea",
      magnetic: true,
      params: { p_c: "2.75", I_AC: "1000" },
    });
    expect(snapshot).toEqual({
      kind: "file",
      category: "cable",
      sub_type: "hvac",
      name: "North Sea cable",
      tag: "north_sea",
      magnetic: true,
      params: { p_c: "2.75", I_AC: "1000" },
    });
  });

  it("falls back to the file row when the data is missing entirely", () => {
    for (const missing of [null, undefined, {}]) {
      const snapshot = buildFileSnapshot(hvacFile(), missing);
      expect(snapshot.name).toBe("Cable HVAC #1");
      expect(snapshot.tag).toBe("");
      expect(snapshot.magnetic).toBe(false);
      expect(snapshot.params).toEqual({});
      expect(snapshot.category).toBe("cable");
    }
  });

  it("falls back to the file row for a blank name", () => {
    expect(buildFileSnapshot(hvacFile(), { name: "" }).name).toBe("Cable HVAC #1");
  });

  it("treats anything other than true as non-magnetic", () => {
    expect(buildFileSnapshot(hvacFile(), { magnetic: "true" }).magnetic).toBe(false);
    expect(buildFileSnapshot(hvacFile(), { magnetic: 1 }).magnetic).toBe(false);
    expect(buildFileSnapshot(hvacFile(), { magnetic: true }).magnetic).toBe(true);
  });

  it("coerces every param value to a string and drops nulls", () => {
    const snapshot = buildFileSnapshot(hvacFile(), {
      params: { f: 50, I_AC: "1000", lay_factor: -1, missing: null, absent: undefined },
    });
    expect(snapshot.params).toEqual({ f: "50", I_AC: "1000", lay_factor: "-1" });
  });

  it("parses params that were stored as a raw JSON string", () => {
    const snapshot = buildFileSnapshot(hvacFile(), { params: '{"f":"50","I_AC":"1000"}' });
    expect(snapshot.params).toEqual({ f: "50", I_AC: "1000" });
  });

  it("does not throw on unparseable params", () => {
    expect(buildFileSnapshot(hvacFile(), { params: "not json" }).params).toEqual({});
    expect(buildFileSnapshot(hvacFile(), { params: 42 }).params).toEqual({});
  });
});

/* ── Snapshot guards ──────────────────────────────────────────────────── */

describe("snapshot type guards", () => {
  it("separates file and batch snapshots", () => {
    const file = buildFileSnapshot(hvacFile(), { params: {} });
    const batch = buildBatchSnapshot(batchFolder(), hvacFile());
    expect(isFileSnapshot(file)).toBe(true);
    expect(isBatchSnapshot(file)).toBe(false);
    expect(isBatchSnapshot(batch)).toBe(true);
    expect(isFileSnapshot(batch)).toBe(false);
  });

  it("treats null as neither", () => {
    expect(isFileSnapshot(null)).toBe(false);
    expect(isBatchSnapshot(null)).toBe(false);
    expect(isBatchSnapshot(undefined)).toBe(false);
  });
});

/* ── defaultRunName ───────────────────────────────────────────────────── */

describe("defaultRunName", () => {
  const label = "Cable HVAC #1";
  const analysis = "Cross section";

  it("starts at 1 when nothing exists yet", () => {
    expect(defaultRunName(label, analysis)).toBe("Cable HVAC #1: Cross section 1");
    expect(defaultRunName(label, analysis, [])).toBe("Cable HVAC #1: Cross section 1");
  });

  it("uses max + 1, not count + 1", () => {
    const existing = [{ name: "Cable HVAC #1: Cross section 1" }, { name: "Cable HVAC #1: Cross section 7" }];
    // Two runs exist but the highest number is 7, so a gap-filling 3 would
    // collide the moment 7 is reproduced.
    expect(defaultRunName(label, analysis, existing)).toBe("Cable HVAC #1: Cross section 8");
  });

  it("accepts a plain array of names", () => {
    expect(defaultRunName(label, analysis, ["Cable HVAC #1: Cross section 4"])).toBe("Cable HVAC #1: Cross section 5");
  });

  it("carries on from names in the older dotted form", () => {
    expect(defaultRunName(label, analysis, ["Cable HVAC #1 · Cross section · #6"])).toBe(
      "Cable HVAC #1: Cross section 7",
    );
  });

  it("numbers each input + analysis pair independently", () => {
    const existing = [
      { name: "Cable HVAC #1: Cross section 5" },
      { name: "Cable HVAC #1: Route profile 2" },
      { name: "Other file: Cross section 9" },
    ];
    expect(defaultRunName(label, analysis, existing)).toBe("Cable HVAC #1: Cross section 6");
    expect(defaultRunName(label, "Route profile", existing)).toBe("Cable HVAC #1: Route profile 3");
  });

  it("ignores renamed runs that no longer end in a number", () => {
    const existing = [
      { name: "Cable HVAC #1: Cross section 2" },
      { name: "Cable HVAC #1: Cross section final" },
      { name: "A completely renamed run" },
    ];
    expect(defaultRunName(label, analysis, existing)).toBe("Cable HVAC #1: Cross section 3");
  });
});

describe("splitRunNumber", () => {
  it("keeps the run number apart so a truncated name still shows it", () => {
    expect(splitRunNumber("DC bipole: Area map 12")).toEqual({ head: "DC bipole: Area map", tail: " 12" });
    expect(splitRunNumber("DC bipole · Area map · #3")).toEqual({ head: "DC bipole · Area map", tail: " · #3" });
    expect(splitRunNumber("Survey baseline")).toEqual({ head: "Survey baseline", tail: "" });
  });
});

/* ── labelledParams ───────────────────────────────────────────────────── */

describe("labelledParams", () => {
  it("labels HVAC core params with their units, in definition order", () => {
    const snapshot: FileSnapshot = {
      kind: "file",
      category: "cable",
      sub_type: "hvac",
      name: "Cable",
      tag: "",
      magnetic: false,
      params: { I_AC: "1000", p_c: "2.75", f: "50", R_h: "0.060391" },
    };
    const labelled = labelledParams(snapshot);
    // Definition order (p_c, f, I_AC), not the object's insertion order; a
    // stored helix radius is not an input and is not listed.
    expect(labelled.map((p) => p.key)).toEqual(["p_c", "f", "I_AC"]);
    expect(labelled[0]).toEqual({ key: "p_c", label: "Conductor Lay Length", unit: "m", value: "2.75" });
    expect(labelled[2].label).toBe("Current");
    expect(labelled[2].unit).toBe("A");
  });

  it("includes the armour params only for a magnetic cable", () => {
    const params = { p_c: "2.75", N: "110", d_f: "0.0056" };
    const nonMagnetic = labelledParams({
      kind: "file", category: "cable", sub_type: "hvac",
      name: "Cable", tag: "", magnetic: false, params,
    });
    const magnetic = labelledParams({
      kind: "file", category: "cable", sub_type: "hvac",
      name: "Cable", tag: "", magnetic: true, params,
    });
    expect(magnetic.find((p) => p.key === "N")!.label).toBe("Armour Wires");
    // A cable without armour does not use them, so they are not listed.
    expect(nonMagnetic.map((p) => p.key)).toEqual(["p_c"]);
  });

  it("still lists keys it does not know, under their own names", () => {
    const labelled = labelledParams({
      kind: "file", category: "cable", sub_type: "hvac",
      name: "Cable", tag: "", magnetic: false, params: { p_c: "2.75", site_note: "trial" },
    });
    expect(labelled.find((p) => p.key === "site_note")!.label).toBe("site_note");
  });

  it("uses the DC definitions for a DC bipole file", () => {
    const labelled = labelledParams({
      kind: "file", category: "cable", sub_type: "dc_bipole",
      name: "DC", tag: "", magnetic: false,
      params: { r_DC: "0.06", B_earth_Z: "53601" },
    });
    // A file without the background field switch includes the field, and says so.
    expect(labelled.map((p) => p.key)).toEqual(["r_DC", "include_earth", "B_earth_Z"]);
    expect(labelled[0].label).toBe("Cable Radius");
    expect(labelled[1].value).toBe("Yes");
    expect(labelled[2].unit).toBe("nT");
  });

  it("uses the line definitions for a WMM line file", () => {
    const labelled = labelledParams({
      kind: "file", category: "wmm", sub_type: "line",
      name: "Route", tag: "", magnetic: false,
      params: { n_points: "200", date_line: "01/06/2025", coordinates: "3,54\n4,55" },
    });
    expect(labelled.map((p) => p.key)).toEqual(["n_points", "date_line"]);
    // Structural keys never show up as parameters.
    expect(labelled.find((p) => p.key === "coordinates")).toBeUndefined();
  });

  it("skips empty values but keeps unknown keys", () => {
    const labelled = labelledParams({
      kind: "file", category: "cable", sub_type: "hvac",
      name: "Cable", tag: "", magnetic: false,
      params: { p_c: "2.75", f: "", custom_key: "7", also_empty: "" },
    });
    expect(labelled.map((p) => p.key)).toEqual(["p_c", "custom_key"]);
    expect(labelled[1]).toEqual({ key: "custom_key", label: "custom_key", unit: "", value: "7" });
  });

  it("returns nothing for a missing snapshot", () => {
    expect(labelledParams(null)).toEqual([]);
    expect(labelledParams(undefined)).toEqual([]);
  });

  it("labels a batch snapshot from its base params", () => {
    const snapshot = buildBatchSnapshot(batchFolder(), hvacFile());
    const labelled = labelledParams(snapshot);
    expect(labelled.map((p) => p.key)).toEqual(["f", "I_AC"]);
    expect(labelled[1].label).toBe("Current");
  });
});

/* ── Batch snapshot helpers ───────────────────────────────────────────── */

describe("batch snapshot helpers", () => {
  it("builds a batch snapshot from the folder plus its parent", () => {
    const snapshot = buildBatchSnapshot(batchFolder(), hvacFile());
    expect(snapshot.kind).toBe("batch");
    expect(snapshot.tag).toBe("current_sweep");
    expect(snapshot.total_runs).toBe(3);
    expect(snapshot.parent_file_name).toBe("Cable HVAC #1");
    expect(snapshot.base_params).toEqual({ I_AC: "1000", f: "50" });
  });

  it("reads the swept axes back out", () => {
    const axes = batchSweptAxes(buildBatchSnapshot(batchFolder(), hvacFile()));
    expect(axes).toHaveLength(1);
    expect(axes[0]).toEqual({
      key: "I_AC", label: "Current", unit: "A", min: 500, max: 1500, count: 3,
      values: [500, 1000, 1500],
    });
  });

  it("separates the fixed params from the swept ones", () => {
    const fixed = batchFixedParams(buildBatchSnapshot(batchFolder(), hvacFile()));
    // I_AC is swept, so only f is fixed.
    expect(fixed.map((p) => p.key)).toEqual(["f"]);
  });

  it("tolerates a sweep_config stored as a raw JSON string", () => {
    const snapshot = {
      ...buildBatchSnapshot(batchFolder(), hvacFile()),
      sweep_config: '{"parameters":[{"key":"f","label":"Frequency","unit":"Hz","min":50,"max":60,"step":10,"values":[50,60]}]}',
    } as unknown as BatchSnapshot;
    const params = batchSweepParameters(snapshot);
    expect(params).toHaveLength(1);
    expect(params[0].key).toBe("f");
  });

  it("returns no axes for a file snapshot", () => {
    const file = buildFileSnapshot(hvacFile(), { params: {} });
    expect(batchSweepParameters(file)).toEqual([]);
  });
});

describe("DC settings that do not apply to the configuration", () => {
  it("are not listed for a monopole, even when the file still carries them", () => {
    const rows = labelledParams({
      kind: "file",
      category: "cable",
      sub_type: "dc_bipole",
      name: "Monopole",
      tag: "",
      magnetic: false,
      params: { cable_config: "monopole", r_DC: "0.06", pole_spacing: "0", circuit_separation: "0.5", circuit_polarity: "same" },
    } as FileSnapshot);
    const keys = rows.map((r) => r.key);
    expect(keys).toContain("r_DC");
    expect(keys).not.toContain("pole_spacing");
    expect(keys).not.toContain("circuit_separation");
    expect(keys).not.toContain("circuit_polarity");
  });

  it("are listed, with readable choices, for a bipole", () => {
    const rows = labelledParams({
      kind: "file",
      category: "cable",
      sub_type: "dc_bipole",
      name: "Bipole",
      tag: "",
      magnetic: false,
      params: { cable_config: "bipole", r_DC: "0.06", circuit_separation: "12", circuit_polarity: "same" },
    } as FileSnapshot);
    expect(rows.find((r) => r.key === "circuit_separation")?.value).toBe("12");
    expect(rows.find((r) => r.key === "circuit_polarity")?.value).toBe("Same");
  });
});
