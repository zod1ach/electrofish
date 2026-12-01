import { describe, expect, it } from "vitest";
import { analysesFor, ANALYSES, defaultOptions, getAnalysis, visibleOptionFields } from "../analyses";
import { basicPlot, basicPlotKeys } from "../basic-plots";
import type { PlotData } from "@/components/plot/types";
import { TOUR_STEPS, tourStepsFor } from "../tour";
import type { RunInputRef } from "../run-snapshot";
import type { RunPlots } from "@/types/runs";

const fileInput = (category: string, subType: string | null): RunInputRef =>
  ({ kind: "file", file: { id: "f", name: "F", category, sub_type: subType } }) as unknown as RunInputRef;

const batchInput = { kind: "batch", folder: { id: "b" }, parentFile: { id: "p" } } as unknown as RunInputRef;

const BASIC = { advanced: false };

describe("analyses offered in basic mode", () => {
  it("lists only the cross-section for a DC cable", () => {
    const dc = fileInput("cable", "dc_bipole");
    expect(analysesFor(dc).map((a) => a.id)).toEqual(["dc-cross-section", "dc-route-profile", "dc-area-map"]);
    expect(analysesFor(dc, BASIC).map((a) => a.id)).toEqual(["dc-cross-section"]);
  });

  it("keeps the HVAC, WMM and bathymetry analyses", () => {
    expect(analysesFor(fileInput("cable", "hvac"), BASIC).map((a) => a.id)).toEqual(["hvac-cross-section"]);
    expect(analysesFor(fileInput("wmm", "grid"), BASIC).map((a) => a.id)).toEqual(["wmm-grid-map"]);
    expect(analysesFor(fileInput("wmm", "line"), BASIC).map((a) => a.id)).toEqual(["wmm-line-profile"]);
    expect(analysesFor(fileInput("bathymetry", null), BASIC).map((a) => a.id)).toEqual(["bathymetry-map"]);
  });

  it("offers nothing for a batch", () => {
    expect(analysesFor(batchInput).map((a) => a.id)).toEqual(["batch-sweep"]);
    expect(analysesFor(batchInput, BASIC)).toEqual([]);
  });

  it("defaults to advanced", () => {
    const dc = fileInput("cable", "dc_bipole");
    expect(analysesFor(dc, { advanced: true })).toEqual(analysesFor(dc));
  });
});

describe("options shown in basic mode", () => {
  const keys = (id: Parameters<typeof getAnalysis>[0]) =>
    visibleOptionFields(getAnalysis(id), BASIC).map((f) => f.key);

  it("shows the plot window, levels and water depth for the cross-sections", () => {
    const expected = ["x_min", "x_max", "y_min", "y_max", "levels_uT", "water_depth"];
    expect(keys("hvac-cross-section")).toEqual(expected);
    expect(keys("dc-cross-section")).toEqual(expected);
  });

  it("shows the resolution or point count and the date for WMM", () => {
    expect(keys("wmm-grid-map")).toEqual(["resolution", "date"]);
    expect(keys("wmm-line-profile")).toEqual(["n_points", "date"]);
  });

  it("shows nothing for the bathymetry map", () => {
    expect(keys("bathymetry-map")).toEqual([]);
  });

  it("shows every option in advanced mode", () => {
    for (const def of ANALYSES) {
      expect(visibleOptionFields(def, { advanced: true })).toEqual(def.options);
    }
  });

  it("still sends a default for every hidden option", () => {
    const def = getAnalysis("hvac-cross-section");
    const options = defaultOptions(def);
    for (const field of def?.options ?? []) expect(options).toHaveProperty(field.key);
  });

  it("does not mark the shared fields basic for the advanced-only analyses", () => {
    for (const id of ["dc-route-profile", "dc-area-map"] as const) {
      expect(getAnalysis(id)?.options.some((f) => f.basic)).toBe(false);
    }
  });
});

describe("basicPlotKeys", () => {
  const plot = { type: "line", title: "" } as unknown as RunPlots[string];
  const plots = (keys: string[]): RunPlots => Object.fromEntries(keys.map((k) => [k, plot]));

  it("keeps the standard HVAC plots in gallery order", () => {
    const run = plots(["envelope", "field_above_e", "magnetic_surface", "radial_profile", "azimuthal_profile"]);
    expect(basicPlotKeys("hvac-cross-section", run)).toEqual(["field_above_e", "magnetic_surface", "radial_profile"]);
  });

  it("keeps the standard DC plots", () => {
    const run = plots(["cable_field", "perturbation", "angle_perturbation", "scalar_anomaly", "scalar_anomaly_gradient", "field_above"]);
    expect(basicPlotKeys("dc-cross-section", run)).toEqual(["cable_field", "angle_perturbation", "scalar_anomaly", "field_above"]);
  });

  it("shows every plot of the other analyses", () => {
    for (const id of ["wmm-grid-map", "wmm-line-profile", "bathymetry-map", "dc-route-profile", "dc-area-map", "batch-sweep"] as const) {
      expect(basicPlotKeys(id, plots(["a", "b"]))).toBeNull();
    }
    expect(basicPlotKeys(null, plots(["a"]))).toBeNull();
  });
});

describe("the tour in basic mode", () => {
  it("leaves out the summary and the report, and rewords the file row", () => {
    const basic = tourStepsFor(TOUR_STEPS, false);
    const anchors = basic.map((s) => s.anchor);
    expect(anchors).not.toContain("summary");
    expect(anchors).not.toContain("report");
    expect(anchors).toContain("mode");
    const fileRow = basic.find((s) => s.anchor === "file-row");
    expect(fileRow?.body).not.toMatch(/batch/i);
    // Only the step on the mode switch itself names what Advanced adds.
    for (const step of basic.filter((s) => s.anchor !== "mode")) {
      expect(`${step.title} ${step.body}`).not.toMatch(/batch|summary/i);
    }
  });

  it("keeps every step as written in advanced mode", () => {
    expect(tourStepsFor(TOUR_STEPS, true)).toEqual(TOUR_STEPS);
  });
});

describe("basicPlot", () => {
  const line = (label: string, detail?: boolean) => ({ x: [0, 1], y: [1, 2], label, color: "#fff", ...(detail ? { detail } : {}) });

  it("drops detail curves and the subtitle phrase that explains them", () => {
    const plot: PlotData = {
      type: "multi_line",
      title: "|B| against distance from the cable",
      xlabel: "Distance from the surface (m)",
      ylabel: "|B| (µT)",
      subtitle: "Largest value at each distance; Curves at one plane: z = 1.375 m",
      series: [line("Largest over one lay length"), line("One plane, 1000 A", true)],
    };
    const basic = basicPlot(plot);
    expect(basic.series?.map((s) => s.label)).toEqual(["Largest over one lay length"]);
    expect(basic.subtitle).toBe("Largest value at each distance");
    expect(plot.series).toHaveLength(2);
  });

  it("leaves a plot without detail curves, or with nothing else, as it is", () => {
    const plain: PlotData = { type: "multi_line", title: "T", xlabel: "x", ylabel: "y", series: [line("A")] };
    expect(basicPlot(plain)).toBe(plain);
    const onlyDetail: PlotData = { ...plain, series: [line("A", true)] };
    expect(basicPlot(onlyDetail)).toBe(onlyDetail);
  });
});
