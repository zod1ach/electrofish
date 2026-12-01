import { describe, expect, it } from "vitest";
import {
  ALL_HVAC_PARAMS,
  BURIAL_KEYS,
  HVAC_PRESETS,
  helixRadius,
  hvacPresetValues,
  matchingHvacPreset,
} from "../shared-param-defs";

const DEFAULTS: Record<string, string> = Object.fromEntries(ALL_HVAC_PARAMS.map((p) => [p.key, String(p.default)]));
const byId = (id: string) => HVAC_PRESETS.find((p) => p.id === id)!;

describe("helix radius", () => {
  it("is the conductor spacing over √3", () => {
    expect(helixRadius(0.1046)).toBeCloseTo(0.060391, 6);
    expect(helixRadius(Math.sqrt(3))).toBeCloseTo(1, 12);
    expect(helixRadius(0)).toBeNaN();
    expect(helixRadius(Number.NaN)).toBeNaN();
  });

  it("is not a parameter of the form", () => {
    expect(ALL_HVAC_PARAMS.map((p) => p.key)).not.toContain("R_h");
  });
});

describe("HVAC presets", () => {
  it("set every cable and armour value, never the installation", () => {
    const keys = ALL_HVAC_PARAMS.map((p) => p.key).filter((k) => !BURIAL_KEYS.includes(k)).sort();
    for (const preset of HVAC_PRESETS) {
      expect(Object.keys(preset.values).sort()).toEqual(keys);
    }
  });

  it("start a new form at CIGRE case 8, without magnetic armour", () => {
    expect(matchingHvacPreset(DEFAULTS, false)?.id).toBe("cigre_8");
    expect(byId("cigre_8").magnetic).toBe(false);
    expect(DEFAULTS.s).toBe("0.1046");
    expect(DEFAULTS.I_AC).toBe("1135");
  });

  it("give CIGRE case 2 its magnetic armour", () => {
    const preset = byId("cigre_2");
    expect(preset.magnetic).toBe(true);
    expect(preset.values).toMatchObject({ s: 0.0621, I_AC: 838, N: 71, mu_r_real: 600, mu_r_imag: -350 });
    const values = { ...DEFAULTS, ...hvacPresetValues(preset) };
    expect(matchingHvacPreset(values, true)?.id).toBe("cigre_2");
    // The same values without the armour switch are a custom cable.
    expect(matchingHvacPreset(values, false)).toBeNull();
  });

  it("compare as numbers, and call anything else custom", () => {
    expect(matchingHvacPreset({ ...DEFAULTS, s: "0.10460", I_AC: "1.135e3" }, false)?.id).toBe("cigre_8");
    expect(matchingHvacPreset({ ...DEFAULTS, I_AC: "1000" }, false)).toBeNull();
    expect(matchingHvacPreset({ ...DEFAULTS, s: "" }, false)).toBeNull();
    // Without magnetic armour the armour fields do not count.
    expect(matchingHvacPreset({ ...DEFAULTS, N: "12" }, false)?.id).toBe("cigre_8");
    // A stored helix radius does not count either.
    expect(matchingHvacPreset({ ...DEFAULTS, R_h: "0.07" }, false)?.id).toBe("cigre_8");
  });

  it("fit the cores inside the cable", () => {
    for (const preset of HVAC_PRESETS) {
      const { s, r_AC } = preset.values;
      expect(helixRadius(s) + s / 2).toBeLessThan(r_AC);
    }
  });
});
