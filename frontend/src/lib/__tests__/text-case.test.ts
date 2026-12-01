/**
 * Every phrase the app shows starts with a capital letter; symbols, variables
 * and units keep their case. And the plots' pointer hints are key caps, fitted
 * to the room they have.
 */

import { describe, expect, it } from "vitest";
import { normalisePlotText, phraseCase, plotPhrase } from "@/lib/text-case";
import { fitHints, lineWidth, plotHints, type HintLine } from "@/lib/gesture-hints";
import type { PlotData } from "@/components/plot/types";

describe("phrase case", () => {
  it("capitalises each phrase of a label or a meta line", () => {
    expect(phraseCase("elevation (m)")).toBe("Elevation (m)");
    expect(phraseCase("lateral offset (m)")).toBe("Lateral offset (m)");
    expect(phraseCase("2,000 stored samples over 652.5 km · seabed from ETOPO 2022")).toBe(
      "2,000 Stored samples over 652.5 km · Seabed from ETOPO 2022",
    );
    expect(phraseCase("max over one lay length")).toBe("Max over one lay length");
    expect(phraseCase("Earth field |B| = 51019 nT; line: cable field equals the Earth field")).toBe(
      "Earth field |B| = 51019 nT; Line: cable field equals the Earth field",
    );
    expect(phraseCase("209 × 720 mesh")).toBe("209 × 720 Mesh");
    expect(phraseCase("9 runs · fine mesh · 0.5° resolution")).toBe("9 Runs · Fine mesh · 0.5° Resolution");
    // "A" opening a phrase is the article; after a number it is the ampere.
    expect(phraseCase("a full run · 4 A in each core")).toBe("A full run · 4 A In each core");
    expect(phraseCase("A full DC cross-section run")).toBe("A full DC cross-section run");
    for (const unit of ["km", "nT", "µT", "m", "dpi"]) expect(phraseCase(unit)).toBe(unit);
  });

  it("leaves symbols, variables, units and numbers as they are", () => {
    for (const text of [
      "x (m)",
      "y (m)",
      "r (m)",
      "|B| (µT)",
      "|ΔB| (nT)",
      "log₁₀(|B_total| / |B_earth|)",
      "z = 1.375 m (p_c/2)",
      "θ (°)",
      "x range",
      "4.0 s",
      "1.0×",
      "",
    ]) {
      expect(phraseCase(text)).toBe(text);
    }
    expect(phraseCase("z = 1.375 m (p_c/2); 209 × 720 mesh")).toBe("z = 1.375 m (p_c/2); 209 × 720 Mesh");
  });

  it("is idempotent", () => {
    const once = phraseCase("depth · heading · slope");
    expect(once).toBe("Depth · Heading · Slope");
    expect(phraseCase(once)).toBe(once);
  });

  it("cases every text a plot shows, without copying its data", () => {
    const z = [[1, 2]];
    const plot: PlotData = {
      type: "heatmap",
      title: "relief",
      subtitle: "seabed from ETOPO 2022",
      xlabel: "longitude (°)",
      ylabel: "latitude (°)",
      zlabel: "elevation (m)",
      z,
      shapes: [{ type: "hline", y: 0, label: "sea surface" }, { type: "circle", cx: 0, cy: 0, r: 1 }],
      isolines: [{ level: 1, label: "threshold" }],
    };
    const out = normalisePlotText(plot);
    expect([out.title, out.subtitle, out.xlabel, out.ylabel, out.zlabel]).toEqual([
      "Relief",
      "Seabed from ETOPO 2022",
      "Longitude (°)",
      "Latitude (°)",
      "Elevation (m)",
    ]);
    expect(out.shapes?.[0]).toMatchObject({ label: "Sea surface" });
    expect(out.isolines?.[0].label).toBe("Threshold");
    expect(out.z).toBe(z);
    expect(normalisePlotText(out)).toEqual(out);
  });

  it("leaves a plot whose text is final as written: run names stay as they were typed", () => {
    const plot: PlotData = {
      type: "line",
      title: "|B| along the seabed in 2 runs",
      subtitle: "route v3 · monopole + return with route v2 · bipole",
      xlabel: "x (m)",
      ylabel: "|B| (µT)",
      series: [{ x: [0], y: [1], label: "route v3 · monopole + return", color: "#fff" }],
      verbatim: true,
    };
    expect(normalisePlotText(plot)).toBe(plot);
    expect(plotPhrase(plot, plot.subtitle)).toBe("route v3 · monopole + return with route v2 · bipole");
    expect(plotPhrase({}, "route v3 · monopole")).toBe("Route v3 · Monopole");
  });
});

describe("pointer hints", () => {
  const base = { mode: "probe" as const, isPolar: false, isHeatmap: true, picks: false, measuring: false };

  it("say what each gesture does, without separators or plus signs", () => {
    const lines: HintLine[] = [
      plotHints(base),
      plotHints({ ...base, picks: true }),
      plotHints({ ...base, isPolar: true }),
      plotHints({ ...base, mode: "pan" }),
      plotHints({ ...base, mode: "box" }),
      plotHints({ ...base, mode: "measure" }),
      plotHints({ ...base, mode: "measure", measuring: true }),
    ];
    for (const line of lines) {
      const text = [line.note ?? "", ...line.hints.flatMap((h) => [h.gesture, h.action])].join(" ");
      expect(text).not.toMatch(/[·+]/);
      for (const h of line.hints) expect(h.action.charAt(0)).toBe(h.action.charAt(0).toUpperCase());
    }
    expect(plotHints({ ...base, picks: true }).hints.map((h) => h.action)).toContain("Choose a position");
  });

  it("drop the least important hints first when space runs out, never part of one", () => {
    const line = plotHints(base);
    expect(fitHints(line, 0).hints).toHaveLength(line.hints.length);
    const narrow = fitHints(line, 260);
    expect(lineWidth(narrow)).toBeLessThanOrEqual(260);
    expect(narrow.hints.map((h) => h.action)).toContain("Pin a value");
    expect(narrow.hints.map((h) => h.action)).not.toContain("Read values");
    // Kept in reading order.
    const order = line.hints.map((h) => h.action);
    const kept = narrow.hints.map((h) => order.indexOf(h.action));
    expect([...kept].sort((a, b) => a - b)).toEqual(kept);
  });
});
