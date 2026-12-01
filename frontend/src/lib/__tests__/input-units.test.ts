import { afterEach, describe, expect, it } from "vitest";
import {
  formatConverted,
  normaliseUnit,
  resolveUnit,
  sameUnits,
  shownText,
  toDisplay,
  toStored,
  typicalRangeHint,
  unitChoices,
  withUnit,
} from "../input-units";
import { parseOptionUnits, optionUnitKey } from "../option-units";
import { asFileData } from "../project-files";
import { TYPICAL_RANGES, typicalRangeOf } from "../shared-param-defs";

describe("unitChoices", () => {
  it("offers metres, centimetres and millimetres for a cable length", () => {
    expect(unitChoices("m", "r_AC")).toEqual(["m", "cm", "mm"]);
    expect(unitChoices("m", "burial_depth")).toEqual(["m", "cm", "mm"]);
    expect(unitChoices("m", "p_c")).toEqual(["m", "cm", "mm"]);
  });

  it("adds kilometres for route steps, depths and corridor widths", () => {
    expect(unitChoices("m", "step_size")).toContain("km");
    expect(unitChoices("m", "water_depth")).toContain("km");
    expect(unitChoices("m", "surface_half_width")).toContain("km");
  });

  it("narrows to the units the caller allows, stored unit always kept", () => {
    expect(unitChoices("m", "r_AC", ["mm"])).toEqual(["m", "mm"]);
    expect(unitChoices("m", "r_AC", ["km"])).toEqual(["m", "km"]);
  });

  it("covers every family", () => {
    expect(unitChoices("km")).toEqual(["km", "m"]);
    expect(unitChoices("A")).toEqual(["A", "kA"]);
    expect(unitChoices("nT")).toEqual(["nT", "µT"]);
    expect(unitChoices("µT")).toEqual(["µT", "nT", "mT"]);
    expect(unitChoices("Ω/m")).toEqual(["Ω/m", "mΩ/m", "µΩ/m", "Ω/km"]);
    expect(unitChoices("S/m")).toEqual(["S/m", "MS/m"]);
    expect(unitChoices("µV/m")).toEqual(["µV/m", "mV/m", "V/m"]);
  });

  it("gives no switch for angles, frequencies, dates and pure numbers", () => {
    expect(unitChoices("°")).toEqual(["°"]);
    expect(unitChoices("Hz")).toEqual(["Hz"]);
    expect(unitChoices("DD/MM/YYYY")).toEqual(["DD/MM/YYYY"]);
    expect(unitChoices("")).toEqual([]);
    expect(unitChoices(undefined)).toEqual([]);
  });

  it("reads the Greek mu and the ohm sign as the same units", () => {
    expect(normaliseUnit("μT")).toBe("µT");
    expect(unitChoices("μT")).toEqual(["µT", "nT", "mT"]);
    expect(unitChoices("Ω/m")).toEqual(["Ω/m", "mΩ/m", "µΩ/m", "Ω/km"]);
  });
});

describe("resolveUnit", () => {
  it("keeps a chosen unit that is on offer, else falls back to the stored unit", () => {
    const choices = unitChoices("m", "r_AC");
    expect(resolveUnit("mm", "m", choices)).toBe("mm");
    expect(resolveUnit("km", "m", choices)).toBe("m");
    expect(resolveUnit(undefined, "m", choices)).toBe("m");
    expect(resolveUnit("", "m", choices)).toBe("m");
  });
});

describe("toDisplay and toStored", () => {
  it("converts without floating-point noise", () => {
    expect(toDisplay("0.1225", "m", "mm")).toBe("122.5");
    expect(toStored("122.5", "m", "mm")).toBe("0.1225");
    expect(toDisplay("0.060391", "m", "mm")).toBe("60.391");
    expect(toDisplay("0.0958", "m", "cm")).toBe("9.58");
    expect(toDisplay("0.3", "m", "mm")).toBe("300");
  });

  it("round-trips every unit of every family", () => {
    const samples = ["0.1225", "2.75", "1000", "53601", "4030000", "0.000239815", "-50", "0.1", "3.084"];
    for (const stored of ["m", "km", "A", "nT", "µT", "Ω/m", "S/m", "µV/m"]) {
      for (const unit of unitChoices(stored, "step_size")) {
        for (const sample of samples) {
          const shown = toDisplay(sample, stored, unit);
          expect(Number(toStored(shown, stored, unit))).toBe(Number(sample));
        }
      }
    }
  });

  it("converts each family the right way round", () => {
    expect(toDisplay("1500", "A", "kA")).toBe("1.5");
    expect(toDisplay("53601", "nT", "µT")).toBe("53.601");
    expect(toDisplay("10", "µT", "nT")).toBe("10000");
    expect(toDisplay("10", "µT", "mT")).toBe("0.01");
    expect(toDisplay("0.000239815", "Ω/m", "mΩ/m")).toBe("0.239815");
    expect(toDisplay("0.000239815", "Ω/m", "µΩ/m")).toBe("239.815");
    expect(toDisplay("0.000239815", "Ω/m", "Ω/km")).toBe("0.239815");
    expect(toDisplay("4030000", "S/m", "MS/m")).toBe("4.03");
    expect(toDisplay("5", "µV/m", "mV/m")).toBe("0.005");
    expect(toDisplay("5", "µV/m", "V/m")).toBe("0.000005");
    expect(toDisplay("2", "km", "m")).toBe("2000");
    expect(toDisplay("250", "m", "km")).toBe("0.25");
  });

  it("leaves text alone when the units are the same", () => {
    expect(toDisplay("2398.15e-7", "Ω/m", "Ω/m")).toBe("2398.15e-7");
    expect(toStored("1.50", "m", "m")).toBe("1.50");
  });

  it("keeps blanks blank and passes text that is not a number through", () => {
    expect(toDisplay("", "m", "mm")).toBe("");
    expect(toStored("", "m", "mm")).toBe("");
    expect(toStored("  ", "m", "mm")).toBe("  ");
    expect(toStored("abc", "m", "mm")).toBe("abc");
    expect(toStored("12a", "m", "mm")).toBe("12a");
    expect(toDisplay("Infinity", "m", "mm")).toBe("Infinity");
  });

  it("converts lists element by element and keeps the separators", () => {
    expect(toDisplay("1, 10, 100", "µT", "nT")).toBe("1000, 10000, 100000");
    expect(toStored("1000, 10000, 100000", "µT", "nT")).toBe("1, 10, 100");
    expect(toDisplay("1; 5 10", "nT", "µT")).toBe("0.001; 0.005 0.01");
    expect(toStored("1, x, 3", "µT", "mT")).toBe("1000, x, 3000");
    expect(toStored("1, 2, ", "µT", "mT")).toBe("1000, 2000, ");
  });

  it("passes units it does not know through unchanged", () => {
    expect(toDisplay("15", "°", "rad")).toBe("15");
    expect(toStored("15", "m", "furlong")).toBe("15");
  });
});

describe("formatConverted", () => {
  it("strips trailing zeros and rounds to 12 significant digits", () => {
    expect(formatConverted(122.50000000000001)).toBe("122.5");
    expect(formatConverted(0.30000000000000004)).toBe("0.3");
    expect(formatConverted(-0)).toBe("0");
    expect(formatConverted(1e-7)).toBe("1e-7");
  });
});

describe("shownText", () => {
  it("keeps what was typed while it still stands for the stored value", () => {
    const draft = { text: "122.", stored: "0.122", unit: "mm" };
    expect(shownText("0.122", draft, "m", "mm")).toBe("122.");
  });

  it("shows the stored value converted once it changes elsewhere or the unit changes", () => {
    const draft = { text: "122.", stored: "0.122", unit: "mm" };
    expect(shownText("0.2", draft, "m", "mm")).toBe("200");
    expect(shownText("0.122", draft, "m", "cm")).toBe("12.2");
    expect(shownText("0.122", null, "m", "mm")).toBe("122");
  });
});

describe("chosen-unit maps", () => {
  it("removes an entry set back to the stored unit", () => {
    expect(withUnit({ r_AC: "mm" }, "r_AC", "")).toEqual({});
    expect(withUnit({}, "r_AC", "cm")).toEqual({ r_AC: "cm" });
  });

  it("compares maps by their choices", () => {
    expect(sameUnits({}, undefined)).toBe(true);
    expect(sameUnits({ r_AC: "mm" }, { r_AC: "mm" })).toBe(true);
    expect(sameUnits({ r_AC: "mm" }, {})).toBe(false);
  });

  it("reads remembered option units, dropping anything that is not a unit", () => {
    expect(optionUnitKey("dc-cross-section", "levels_uT")).toBe("dc-cross-section.levels_uT");
    expect(parseOptionUnits({ "a.b": "nT", "a.c": 3, "a.d": "" })).toEqual({ "a.b": "nT" });
    expect(parseOptionUnits(null)).toEqual({});
    expect(parseOptionUnits(["nT"])).toEqual({});
  });
});

describe("asFileData", () => {
  it("keeps the chosen units of a file", () => {
    const data = asFileData({ name: "Cable", params: { r_AC: "0.1225" }, units: { r_AC: "mm", bad: 4 } });
    expect(data.units).toEqual({ r_AC: "mm" });
    expect(data.params).toEqual({ r_AC: "0.1225" });
  });

  it("has no units when the blob carries none", () => {
    expect(asFileData({ name: "Cable" }).units).toBeUndefined();
    expect(asFileData({ units: "mm" }).units).toBeUndefined();
  });
});

describe("typical ranges", () => {
  afterEach(() => {
    delete TYPICAL_RANGES.burial_depth;
  });

  it("is a quiet note inside the range and for a blank or malformed value", () => {
    const range = { min: 1, max: 3 };
    expect(typicalRangeHint("2", range, "m", "m")).toEqual({ tone: "typical", message: "Typical: 1 to 3 m" });
    expect(typicalRangeHint("", range, "m", "m")?.tone).toBe("typical");
    expect(typicalRangeHint("abc", range, "m", "m")?.tone).toBe("typical");
    expect(typicalRangeHint("3", range, "m", "m")?.tone).toBe("typical");
  });

  it("is a caution outside the range, in the chosen unit", () => {
    const range = { min: 1, max: 3 };
    expect(typicalRangeHint("0.5", range, "m", "m")).toEqual({
      tone: "outside",
      message: "Outside the typical range of 1 to 3 m",
    });
    expect(typicalRangeHint("4", range, "m", "cm")).toEqual({
      tone: "outside",
      message: "Outside the typical range of 100 to 300 cm",
    });
  });

  it("is nothing without a range", () => {
    expect(typicalRangeHint("2", undefined, "m", "m")).toBeNull();
  });

  it("uses a parameter's own range, else the table's", () => {
    expect(typicalRangeOf({ key: "burial_depth" })).toBeUndefined();
    TYPICAL_RANGES.burial_depth = { min: 1, max: 3 };
    expect(typicalRangeOf({ key: "burial_depth" })).toEqual({ min: 1, max: 3 });
    expect(typicalRangeOf({ key: "burial_depth", typical: { min: 0.5, max: 2 } })).toEqual({ min: 0.5, max: 2 });
  });

  it("ships no ranges until they are supplied", () => {
    expect(Object.keys(TYPICAL_RANGES)).toEqual([]);
  });
});
