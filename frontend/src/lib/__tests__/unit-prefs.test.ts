import { afterEach, describe, expect, it } from "vitest";
import type { PlotData } from "@/components/plot/types";
import {
  DEFAULT_UNIT_PREFS,
  MU_0,
  PER_MICROTESLA,
  convertLabel,
  convertLevelLabel,
  convertPlotUnits,
  displayValue,
  getUnitPrefs,
  plotValueFactor,
  resetUnitPrefs,
  sanitiseUnitPrefs,
  setUnitPrefs,
  storedUnit,
  storedValue,
  subscribeUnitPrefs,
  unitConversion,
  unitTag,
  type UnitPrefs,
} from "../unit-prefs";
import { displayResult, formatDistanceToLevel, formatResult, formatValue, readableNumber } from "../units";
import { describeView, thresholdFacts } from "../derived-views";
import { lineValuesToCsv, type LineValues } from "../runs";

const prefs = (p: Partial<UnitPrefs>): UnitPrefs => ({ ...DEFAULT_UNIT_PREFS, ...p });
const GREEK_MU_T = `${String.fromCharCode(0x3bc)}T`;

describe("conversion factors", () => {
  it("matches the published relations", () => {
    expect(PER_MICROTESLA.mG).toBe(10);
    expect(PER_MICROTESLA.mT).toBe(1e-3);
    expect(displayValue(2500, "µT", { ...DEFAULT_UNIT_PREFS, flux: "mT" })).toEqual({ value: 2.5, unit: "mT" });
    expect(PER_MICROTESLA.G).toBe(0.01);
    expect(PER_MICROTESLA.nT).toBe(1000);
    // H = B / µ0: 1 µT ≈ 0.795775 A/m.
    expect(PER_MICROTESLA["A/m"]).toBeCloseTo(0.795775, 6);
    expect(1e-6 / MU_0).toBeCloseTo(0.7957747, 7);
  });

  it("converts a stored µT value under each flux unit", () => {
    expect(displayValue(100, "µT", prefs({ flux: "mG" }))).toEqual({ value: 1000, unit: "mG" });
    expect(displayValue(100, "µT", prefs({ flux: "G" }))).toEqual({ value: 1, unit: "G" });
    expect(displayValue(100, "µT", prefs({ flux: "nT" }))).toEqual({ value: 100000, unit: "nT" });
    const h = displayValue(200, "µT", prefs({ flux: "A/m" }));
    expect(h.unit).toBe("A/m");
    expect(h.value).toBeCloseTo(159.155, 3);
  });

  it("keeps nT values on the Earth's-field preference, not the flux one", () => {
    expect(displayValue(50000, "nT", prefs({ flux: "mG" }))).toEqual({ value: 50000, unit: "nT" });
    expect(displayValue(50000, "nT", prefs({ earth: "µT" }))).toEqual({ value: 50, unit: "µT" });
  });

  it("converts the electric field", () => {
    expect(displayValue(0.002, "V/m", prefs({ electric: "mV/m" })).value).toBeCloseTo(2, 12);
    expect(displayValue(0.002, "V/m", prefs({ electric: "µV/m" })).value).toBeCloseTo(2000, 9);
  });

  it("leaves other units alone and reads the Greek mu as micro", () => {
    expect(displayValue(3, "m", prefs({ flux: "mG" }))).toEqual({ value: 3, unit: "m" });
    expect(displayValue(3, "", prefs({ flux: "mG" }))).toEqual({ value: 3, unit: "" });
    expect(storedUnit(GREEK_MU_T)).toBe("µT");
    expect(storedUnit("uT")).toBe("µT");
    expect(storedUnit("mT")).toBeNull();
    expect(unitConversion("°", prefs({ flux: "G" }))).toBeNull();
  });

  it("turns a shown value back into the stored unit", () => {
    const p = prefs({ flux: "A/m" });
    expect(storedValue(displayValue(123.4, "µT", p).value, "µT", p)).toBeCloseTo(123.4, 10);
    expect(storedValue(5, "m", p)).toBe(5);
  });
});

describe("convertLabel", () => {
  it("replaces bracketed stored units only", () => {
    const p = prefs({ flux: "mG", electric: "mV/m", earth: "µT" });
    expect(convertLabel("|B| (µT)", p)).toBe("|B| (mG)");
    expect(convertLabel(`|B| (${GREEK_MU_T})`, p)).toBe("|B| (mG)");
    expect(convertLabel("|E| (V/m)", p)).toBe("|E| (mV/m)");
    expect(convertLabel("F (nT)", p)).toBe("F (µT)");
    expect(convertLabel("Distance (m)", p)).toBe("Distance (m)");
    expect(convertLabel("1000 A", p)).toBe("1000 A");
    expect(convertLabel(undefined, p)).toBeUndefined();
  });

  it("moves a level line and its label into the viewer's unit", () => {
    const p = prefs({ flux: "mG", electric: "V/m", earth: "nT" });
    expect(convertLevelLabel("10 µT", p)).toBe("100 mG");
    expect(convertLevelLabel("0.5 µT", p)).toBe("5 mG");
    expect(convertLevelLabel("Seabed", p)).toBe("Seabed");
    expect(convertLevelLabel("2 m", p)).toBe("2 m");
    const profile = convertPlotUnits(
      {
        type: "line",
        title: "|B| against distance",
        xlabel: "Distance (m)",
        ylabel: "|B| (µT)",
        x: [0, 1],
        y: [10, 1],
        shapes: [{ type: "hline", y: 10, label: "10 µT" }],
      },
      p,
    );
    expect(profile.shapes).toEqual([{ type: "hline", y: 100, label: "100 mG" }]);
  });
});

describe("convertPlotUnits", () => {
  const grid: PlotData = {
    type: "heatmap",
    title: "Magnetic field |B|",
    xlabel: "x (m)",
    ylabel: "y (m)",
    zlabel: "|B| (µT)",
    x: [-1, 0, 1],
    y: [-1, 0, 1],
    z: [
      [1, 2, null],
      [3, 4, 5],
      [6, 7, 8],
    ],
    zmin: 1,
    zmax: 8,
    contour_levels: [2, 4],
    isolines: [{ z: [[1]], level: 1, label: "|B_cable| = |B_earth|" }],
  };

  it("scales a grid map's values, range, contours and label, not its positions", () => {
    const out = convertPlotUnits(grid, prefs({ flux: "mG" }));
    expect(out.z).toEqual([
      [10, 20, null],
      [30, 40, 50],
      [60, 70, 80],
    ]);
    expect(out.zmin).toBe(10);
    expect(out.zmax).toBe(80);
    expect(out.contour_levels).toEqual([20, 40]);
    expect(out.zlabel).toBe("|B| (mG)");
    expect(out.x).toEqual(grid.x);
    expect(out.y).toEqual(grid.y);
    expect(out.isolines).toBe(grid.isolines);
    expect(out.title).toBe(grid.title);
    expect(out.displayUnits).toBe(true);
    // The source is untouched.
    expect(grid.z![0][0]).toBe(1);
  });

  it("scales a polar-mesh map and keeps its mesh", () => {
    const polar: PlotData = {
      type: "heatmap",
      title: "Anomaly",
      xlabel: "x (m)",
      ylabel: "y (m)",
      zlabel: "|ΔB| (nT)",
      mesh: "polar",
      polar_mesh: { center: [0, 0], r: [0.1, 0.2], theta: [0, 180] },
      x: [-1, 1],
      y: [-1, 1],
      z: [
        [1000, 2000],
        [null, 4000],
      ],
    };
    const out = convertPlotUnits(polar, prefs({ earth: "µT", flux: "mG" }));
    expect(out.z).toEqual([
      [1, 2],
      [null, 4],
    ]);
    expect(out.zlabel).toBe("|ΔB| (µT)");
    expect(out.polar_mesh).toBe(polar.polar_mesh);
    expect(out.x).toEqual([-1, 1]);
  });

  it("returns the same object when nothing changes", () => {
    expect(convertPlotUnits(grid, DEFAULT_UNIT_PREFS)).toBe(grid);
    const angle: PlotData = { ...grid, zlabel: "angle (°)" };
    expect(convertPlotUnits(angle, prefs({ flux: "G" }))).toBe(angle);
  });

  it("is idempotent, even when the new unit is another stored unit", () => {
    // µT → nT must not then be read as an Earth's-field nT and turned into µT.
    const p = prefs({ flux: "nT", earth: "µT" });
    const once = convertPlotUnits(grid, p);
    expect(once.zlabel).toBe("|B| (nT)");
    expect(once.z![1][1]).toBe(4000);
    const twice = convertPlotUnits(once, p);
    expect(twice).toBe(once);
    expect(plotValueFactor(once, p)).toBe(1);
    expect(plotValueFactor(grid, p)).toBe(1000);
  });

  it("scales a line plot's y and its range", () => {
    const line: PlotData = {
      type: "line",
      title: "|E| along the cable",
      xlabel: "z (m)",
      ylabel: "|E| (V/m)",
      x: [0, 1, 2],
      y: [0.001, null, 0.003],
      y_range: [0, 0.004],
    };
    const out = convertPlotUnits(line, prefs({ electric: "mV/m" }));
    expect(out.x).toEqual([0, 1, 2]);
    expect(out.y![0]).toBeCloseTo(1, 12);
    expect(out.y![1]).toBeNull();
    expect(out.y![2]).toBeCloseTo(3, 12);
    expect(out.y_range![1]).toBeCloseTo(4, 12);
    expect(out.ylabel).toBe("|E| (mV/m)");
  });

  it("scales every series of a multi-line plot and the legacy flat copy", () => {
    const multi: PlotData = {
      type: "multi_line",
      title: "|B| from the surface",
      xlabel: "Distance from the surface (m)",
      ylabel: "|B| (µT)",
      x: [0, 1],
      y: [10, 5],
      series: [
        { x: [0, 1], y: [10, 5], label: "1000 A", color: "#fff" },
        { x: [0, 1], y: [20, null], label: "2000 A", color: "#000" },
      ],
    };
    const out = convertPlotUnits(multi, prefs({ flux: "G" }));
    expect(out.series![0].y).toEqual([0.1, 0.05]);
    expect(out.series![1].y).toEqual([0.2, null]);
    expect(out.series![0].x).toEqual([0, 1]);
    expect(out.series![0].label).toBe("1000 A");
    expect(out.y).toEqual([0.1, 0.05]);
    expect(out.ylabel).toBe("|B| (G)");
  });

  it("scales a field on the x axis of a line plot", () => {
    const peaks: PlotData = { type: "line", title: "Peaks", xlabel: "Peak |B| (µT)", ylabel: "Runs", x: [1, 2], y: [3, 4] };
    const out = convertPlotUnits(peaks, prefs({ flux: "mG" }));
    expect(out.x).toEqual([10, 20]);
    expect(out.y).toEqual([3, 4]);
    expect(out.xlabel).toBe("Peak |B| (mG)");
  });

  it("scales a polar plot's radial values", () => {
    const az: PlotData = {
      type: "polar",
      title: "|B| around the cable",
      xlabel: "",
      ylabel: "|B| (µT)",
      theta: [0, 90],
      r: [100, 200],
      polarSeries: [{ theta: [0, 90], r: [100, null], label: "1000 A", color: "#fff" }],
    };
    const out = convertPlotUnits(az, prefs({ flux: "mG" }));
    expect(out.r).toEqual([1000, 2000]);
    expect(out.polarSeries![0].r).toEqual([1000, null]);
    expect(out.ylabel).toBe("|B| (mG)");
  });
});

describe("result formatting in the viewer's units", () => {
  afterEach(() => resetUnitPrefs());

  it("formats a value with its unit converted, and a bare number as stored", () => {
    const p = prefs({ flux: "mG", electric: "mV/m", earth: "µT" });
    expect(formatValue(1.23456, "µT", 4, p)).toBe("12.35 mG");
    expect(formatValue(0.5, "V/m", 4, p)).toBe("500 mV/m");
    expect(formatValue(49345.6, "nT", 5, p)).toBe("49.346 µT");
    expect(formatValue(1.23456, "", 4, p)).toBe("1.235");
    expect(formatValue(2.5, "m", 4, p)).toBe("2.5 m");
    expect(formatValue(1.23456, "µT", 4)).toBe("1.235 µT");
  });

  it("writes large numbers out in full and keeps exponents for the very large and small", () => {
    expect(readableNumber(3237186.49, 4)).toBe("3,237,000");
    expect(readableNumber(-250000, 4)).toBe("-250,000");
    expect(readableNumber(84591.7, 4)).toBe("84,590");
    expect(readableNumber(9876.5, 4)).toBe("9877");
    expect(readableNumber(2.5e13, 4)).toBe("2.500e+13");
    expect(readableNumber(1e-5, 4)).toBe("1.000e-5");
    expect(formatValue(4229627.18, "m", 4)).toBe("4,230,000 m");
  });

  it("splits a result into number and unit", () => {
    setUnitPrefs({ flux: "G" });
    expect(displayResult("max_bfield_uT", 1234)).toEqual({ text: "12.34", unit: "G" });
    expect(displayResult("z_pos_m", 1.375)).toEqual({ text: "1.375", unit: "m" });
    expect(displayResult("max_bfield_uT", null)).toEqual({ text: "—", unit: "" });
    expect(formatResult("max_cable_uT", 10).text).toBe("0.1 G");
  });

  it("names distance-to-level rows in the viewer's unit", () => {
    const rows = formatDistanceToLevel({ "1.0": 3.2, "10.0": null }, 3, prefs({ flux: "mG" }));
    expect(rows.map((r) => r.label)).toEqual(["10 mG", "100 mG"]);
    expect(rows[0].level).toBe(1);
  });
});

describe("derived views and exports in the viewer's units", () => {
  afterEach(() => resetUnitPrefs());

  const map: PlotData = {
    type: "heatmap",
    title: "Magnetic field |B|",
    xlabel: "x (m)",
    ylabel: "y (m)",
    zlabel: "|B| (µT)",
    x: [0, 1],
    y: [0, 1],
    z: [
      [1, 2],
      [3, 4],
    ],
  };

  it("keeps a threshold recipe in the stored unit and says it in the viewer's", () => {
    const recipe = { id: "v1", kind: "threshold" as const, source: "magnetic_surface", op: ">" as const, value: 100 };
    expect(describeView(recipe, { magnetic_surface: map }, "Run 1", {}).title).toBe("|B| above 100 µT");
    setUnitPrefs({ flux: "mG" });
    expect(describeView(recipe, { magnetic_surface: map }, "Run 1", {}).title).toBe("|B| above 1000 mG");
    const between = { ...recipe, op: "between" as const, value: 200, upper: 100 };
    expect(describeView(between, { magnetic_surface: map }, "Run 1", {}).title).toBe("|B| between 1000 and 2000 mG");
    // The recipe itself is untouched: the level is still 100 µT.
    expect(recipe.value).toBe(100);
  });

  it("states threshold figures in the viewer's unit", () => {
    setUnitPrefs({ flux: "G" });
    const facts = thresholdFacts({ cells: 2, total: 4, share: 0.5, areaM2: 0.5, max: 400, min: 200 }, "µT");
    expect(facts).toContainEqual(["Highest", "4 G"]);
    expect(facts).toContainEqual(["Lowest", "2 G"]);
  });

  it("writes exact line values in the viewer's units, with the unit in the header", () => {
    const line: LineValues = {
      analysis: "hvac-cross-section",
      start: [0, 0],
      end: [1, 0],
      length_m: 1,
      samples: 2,
      distance_m: [0, 1],
      x_m: [0, 1],
      y_m: [0, 0],
      columns: [
        { key: "B", label: "|B|", unit: "µT", values: [10, null] },
        { key: "E", label: "|E|", unit: "V/m", values: [0.5, 0.25] },
      ],
    };
    const csv = lineValuesToCsv(line, prefs({ flux: "mG", electric: "mV/m" })).split("\n");
    expect(csv[0]).toBe("x (m),y (m),distance along line (m),|B| (mG),|E| (mV/m)");
    expect(csv[1]).toBe("0,0,0,100,500");
    expect(csv[2]).toBe("1,0,1,,250");
  });
});

describe("stored preferences", () => {
  afterEach(() => resetUnitPrefs());

  it("sanitises whatever was stored", () => {
    expect(sanitiseUnitPrefs(null)).toEqual(DEFAULT_UNIT_PREFS);
    expect(sanitiseUnitPrefs({ flux: "mG", electric: "kV/m", earth: 3 })).toEqual({ ...DEFAULT_UNIT_PREFS, flux: "mG" });
  });

  it("changes, notifies once per change and resets", () => {
    let calls = 0;
    const off = subscribeUnitPrefs(() => calls++);
    const before = getUnitPrefs();
    setUnitPrefs({ flux: "A/m" });
    expect(getUnitPrefs().flux).toBe("A/m");
    expect(getUnitPrefs()).not.toBe(before);
    setUnitPrefs({ flux: "A/m" });
    expect(calls).toBe(1);
    resetUnitPrefs();
    expect(getUnitPrefs()).toEqual(DEFAULT_UNIT_PREFS);
    expect(calls).toBe(2);
    off();
  });

  it("names units for CSV columns", () => {
    expect(unitTag("µT")).toBe("uT");
    expect(unitTag("A/m")).toBe("Am");
    expect(unitTag("µV/m")).toBe("uVm");
  });
});
