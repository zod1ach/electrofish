import { describe, expect, it } from "vitest";
import { GLOSSARY, searchGlossary } from "../glossary";
import { phraseCase } from "../text-case";

describe("glossary", () => {
  it("defines every term the app relies on", () => {
    const terms = GLOSSARY.map((e) => e.term);
    for (const term of [
      "|B|",
      "|E|",
      "Phasor norm",
      "Instantaneous peak",
      "Polarisation ellipse",
      "Conductor lay length",
      "Helix radius",
      "Sheath reduction factor",
      "Armour reduction factor",
      "Relative permeability",
      "Burial depth",
      "Earth's field",
      "WMM",
      "Declination",
      "Inclination",
      "Field direction change",
      "Compass deviation",
      "Disturbed width",
      "Field strength change",
      "Cable's own field",
      "Scalar anomaly ΔF",
      "Graded polar mesh",
      "ETOPO bathymetry",
      "Water depth",
      "ICNIRP reference level",
      "Derived view",
    ]) {
      expect(terms).toContain(term);
    }
    expect(new Set(terms).size).toBe(terms.length);
  });

  it("writes every definition as sentences that start with a capital", () => {
    for (const entry of GLOSSARY) {
      expect(entry.definition.trim().endsWith(".")).toBe(true);
      expect(phraseCase(entry.definition)).toBe(entry.definition);
    }
  });

  it("returns everything for an empty search", () => {
    expect(searchGlossary("  ")).toHaveLength(GLOSSARY.length);
  });

  it("finds by term, alias, symbol and unit, ignoring case", () => {
    expect(searchGlossary("dip").map((e) => e.term)).toContain("Inclination");
    expect(searchGlossary("PHASOR")[0].term).toBe("Phasor norm");
    expect(searchGlossary("ΔF").map((e) => e.term)).toContain("Scalar anomaly ΔF");
    expect(searchGlossary("|b|")[0].term).toBe("|B|");
    expect(searchGlossary("nT").length).toBeGreaterThan(0);
  });

  it("needs every word to match and puts name matches first", () => {
    expect(searchGlossary("sheath factor")[0].term).toBe("Sheath reduction factor");
    expect(searchGlossary("compass xyzzy")).toEqual([]);
  });
});
