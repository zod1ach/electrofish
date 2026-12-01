import { describe, expect, it } from "vitest";
import {
  analysesPresent,
  headlineColumns,
  headlines,
  meshLabel,
  sortRuns,
  statusLabel,
  summaryAnalysisLabel,
  summaryCsv,
  summaryCsvName,
  type SummaryRun,
} from "../project-summary";
import type { AnalysisId, RunStatus } from "@/types/runs";

let counter = 0;
function run(analysis: AnalysisId, summary: Record<string, unknown>, extra: Partial<SummaryRun> = {}): SummaryRun {
  counter += 1;
  return {
    id: `r${counter}`,
    project_id: "p",
    name: `Run ${counter}`,
    input_kind: analysis === "batch-sweep" ? "batch" : "file",
    input_id: "f",
    input_label: "Cable A",
    secondary_input_id: null,
    analysis,
    options: {},
    status: "done" as RunStatus,
    progress_done: 1,
    progress_total: 1,
    error_message: null,
    endpoint: null,
    duration_ms: 100,
    created_at: "2026-10-01T10:00:00+00:00",
    started_at: null,
    finished_at: "2026-10-01T10:00:05+00:00",
    summary,
    ...extra,
  };
}

describe("analysis names", () => {
  it("tells the two cross-section analyses apart", () => {
    expect(summaryAnalysisLabel("hvac-cross-section")).toBe("HVAC cross-section field map");
    expect(summaryAnalysisLabel("dc-cross-section")).toBe("DC cross-section field map");
    expect(summaryAnalysisLabel("dc-route-profile")).toBe("Route profile");
    expect(summaryAnalysisLabel("not-an-analysis")).toBe("not-an-analysis");
  });

  it("lists the analyses present, in catalogue order", () => {
    const rows = [run("wmm-grid-map", {}), run("hvac-cross-section", {}), run("wmm-grid-map", {})];
    expect(analysesPresent(rows).map((a) => a.value)).toEqual(["hvac-cross-section", "wmm-grid-map"]);
  });
});

describe("headlines", () => {
  it("HVAC: peak |B|, peak |E| and the distance to the first level", () => {
    const h = headlines(
      run("hvac-cross-section", {
        max_bfield_uT: 41.5,
        max_efield_Vm: 0.00213,
        distance_to_level_uT: { "10.0": 0.4, "1.0": 2.5, "100.0": null },
      }),
    );
    expect(h.map((x) => x.key)).toEqual(["max_bfield_uT", "max_efield_Vm", "distance_to_level_uT"]);
    expect(h[0].text).toBe("41.5 µT");
    expect(h[2].label).toBe("Distance to 1 µT");
    expect(h[2].value).toBe(2.5);
    expect(h[2].text).toBe("2.5 m");
  });

  it("says when the first level is never reached, and how far the search went", () => {
    const [, , distance] = headlines(
      run("hvac-cross-section", {
        max_bfield_uT: 1,
        max_efield_Vm: 1,
        distance_to_level_uT: { "1.0": null },
        r_max_m: 3,
      }),
    );
    expect(distance.value).toBeNull();
    expect(distance.text).toBe("Not reached within 3 m");
  });

  it("DC: reads the peak from max_cable_uT, or max_bipole_uT on an older run", () => {
    expect(headlines(run("dc-cross-section", { max_cable_uT: 6667 }))[0]).toMatchObject({ key: "max_cable_uT", value: 6667 });
    expect(headlines(run("dc-cross-section", { max_bipole_uT: 1234 }))[0]).toMatchObject({ key: "max_cable_uT", value: 1234 });
    const withSeabed = headlines(run("dc-cross-section", { max_cable_uT: 1, max_angle_seabed_deg: 12.5 }));
    expect(withSeabed.map((x) => x.key)).toEqual(["max_cable_uT", "max_angle_seabed_deg"]);
  });

  it("route profile: disturbed width, compass deviation and direction change", () => {
    const h = headlines(
      run("dc-route-profile", {
        seabed_width_max_m: 12,
        surface_max_deviation_deg: 0.81,
        seabed_max_angle_deg: 30,
        total_distance_km: 650,
      }),
    );
    expect(h.map((x) => x.key)).toEqual(["seabed_width_max_m", "surface_max_deviation_deg", "seabed_max_angle_deg"]);
    expect(h[0].text).toBe("12 m");
  });

  it("batch: items done and the range of peaks", () => {
    const h = headlines(run("batch-sweep", { total: 9, done: 8, failed: 1, peak_b_min: 10, peak_b_max: 80 }));
    expect(h[0]).toMatchObject({ key: "items", value: 8, text: "8 of 9, 1 failed" });
    expect(h[1]).toMatchObject({ key: "peak_b_range", value: 80, text: "10 to 80 µT" });
  });

  it("a run without results has no headlines", () => {
    expect(headlines(run("wmm-grid-map", {}, { summary: null }))).toEqual([]);
    expect(headlines(run("hvac-cross-section", {}))).toEqual([]);
  });
});

describe("mesh and status", () => {
  it("names the mesh of a map run only", () => {
    expect(meshLabel(run("hvac-cross-section", {}, { options: { mesh: "fine" } }))).toBe("Fine");
    expect(meshLabel(run("dc-cross-section", { mesh_preset: "ultra" }))).toBe("Ultra");
    expect(meshLabel(run("wmm-grid-map", {}, { options: { mesh: "fine" } }))).toBe("");
  });

  it("reads statuses in words", () => {
    expect(statusLabel({ status: "running", progress_done: 3, progress_total: 9 })).toBe("Running 3 of 9");
    expect(statusLabel({ status: "error", progress_done: 0, progress_total: 1 })).toBe("Failed");
  });
});

describe("sortRuns", () => {
  const a = run("hvac-cross-section", { max_bfield_uT: 50 }, { name: "Run 10", finished_at: "2026-10-03T00:00:00Z" });
  const b = run("hvac-cross-section", { max_bfield_uT: 5 }, { name: "Run 9", finished_at: "2026-10-01T00:00:00Z" });
  const c = run("hvac-cross-section", {}, { name: "Run 1", finished_at: null });

  it("sorts names naturally", () => {
    expect(sortRuns([a, b, c], "name", "asc").map((r) => r.name)).toEqual(["Run 1", "Run 9", "Run 10"]);
  });

  it("sorts headline numbers numerically, blanks last either way", () => {
    expect(sortRuns([a, b, c], "max_bfield_uT", "asc").map((r) => r.id)).toEqual([b.id, a.id, c.id]);
    expect(sortRuns([a, b, c], "max_bfield_uT", "desc").map((r) => r.id)).toEqual([a.id, b.id, c.id]);
  });

  it("sorts by finish time, an unfinished run dated by its creation", () => {
    const order = sortRuns([a, b, c], "finished", "desc").map((r) => r.id);
    expect(order).toEqual([a.id, c.id, b.id]);
  });
});

describe("CSV", () => {
  it("has the fixed columns, one column per headline and bare numbers", () => {
    const rows = [
      run("hvac-cross-section", { max_bfield_uT: 41.5, max_efield_Vm: 0.002, distance_to_level_uT: { "1.0": 2.5 } },
        { name: 'Cable "A", run', notes: "first try" }),
      run("dc-cross-section", { max_cable_uT: 6667 }),
    ];
    const lines = summaryCsv(rows).split("\n");
    expect(lines[0]).toBe(
      "Run,Input,Analysis,Status,Finished,Mesh,Peak resultant |B| (µT),Peak |E| (V/m),Distance to 1 µT (m),Peak cable |B| (µT),Notes",
    );
    expect(lines[1]).toBe(
      '"Cable ""A"", run",Cable A,HVAC cross-section field map,Done,2026-10-01T10:00:05+00:00,,41.5,0.002,2.5,,first try',
    );
    expect(lines[2].endsWith(",,,,6667,")).toBe(true);
  });

  it("columns: every headline any row shows, in first-seen order", () => {
    const rows = [run("wmm-grid-map", { f_max: 50000, f_min: 48000 }), run("bathymetry-map", { water_depth_max_m: 700 })];
    expect(headlineColumns(rows).map((c) => c.key)).toEqual(["f_max", "f_min", "water_depth_max_m"]);
  });

  it("names the file after the project", () => {
    expect(summaryCsvName("North Sea / phase 2")).toBe("North-Sea-phase-2-runs.csv");
    expect(summaryCsvName("")).toBe("project-runs.csv");
  });
});
