/**
 * One-at-a-time (sensitivity) batches: the bounds the wizard works out, which
 * member moved which parameter, the tornado with its elasticities, and the
 * metric names the summary and the item table use.
 */

import { describe, expect, it } from "vitest";

import {
  metricField,
  metricKeys,
  metricLabelWithUnit,
  metricOptions,
  metricValue,
  type MetricPoint,
} from "@/lib/batch-metrics";
import {
  oatRole,
  sensitivityAxes,
  sensitivityBounds,
  sensitivityMemberCount,
  tidy,
  tornadoCsv,
  tornadoData,
  type SensitivityAxis,
} from "@/lib/sensitivity";

const percent = (value: string) => ({ mode: "percent" as const, percent: value, low: "", high: "" });
const absolute = (low: string, high: string) => ({ mode: "absolute" as const, percent: "", low, high });

const CURRENT: SensitivityAxis = {
  key: "I_DC",
  label: "Current",
  unit: "A",
  mode: "percent",
  percent: 10,
  low: 900,
  base: 1000,
  high: 1100,
};
const RADIUS: SensitivityAxis = {
  key: "r_DC",
  label: "Cable radius",
  unit: "m",
  mode: "absolute",
  percent: null,
  low: 0.04,
  base: 0.05,
  high: 0.07,
};
const ANGLE: SensitivityAxis = {
  key: "cable_angle",
  label: "Cable angle",
  unit: "°",
  mode: "absolute",
  percent: null,
  low: -10,
  base: 0,
  high: 10,
};

/** A member with `I_DC`, `r_DC` and `cable_angle` at base unless overridden. */
function member(metric: number | null, params: Partial<Record<string, number>> = {}): MetricPoint {
  return {
    params: { I_DC: 1000, r_DC: 0.05, cable_angle: 0, ...params } as Record<string, number>,
    peak_b: metric,
    peak_e: null,
    metrics: metric === null ? {} : { max_cable_uT: metric, max_angle_deg: metric / 10 },
    status: metric === null ? "error" : "done",
  };
}

/* ── Bounds ─────────────────────────────────────────────────────────────── */

describe("sensitivityBounds", () => {
  it("varies the base by ± the percentage", () => {
    expect(sensitivityBounds(1000, percent("10"))).toEqual({ low: 900, high: 1100, error: null });
    expect(sensitivityBounds(0.035, percent("10"))).toEqual({ low: 0.0315, high: 0.0385, error: null });
  });

  it("keeps low below high for a negative base", () => {
    expect(sensitivityBounds(-5, percent("10"))).toEqual({ low: -5.5, high: -4.5, error: null });
  });

  it("refuses a percentage of a base of 0", () => {
    expect(sensitivityBounds(0, percent("10")).error).toContain("base value is 0");
  });

  it("refuses a missing, zero, negative or oversized percentage", () => {
    expect(sensitivityBounds(1000, percent("")).error).toBe("Enter a percentage above 0");
    expect(sensitivityBounds(1000, percent("0")).error).toBe("Enter a percentage above 0");
    expect(sensitivityBounds(1000, percent("-5")).error).toBe("Enter a percentage above 0");
    expect(sensitivityBounds(1000, percent("150")).error).toContain("100 or below");
  });

  it("uses absolute values as given", () => {
    expect(sensitivityBounds(0.05, absolute("0.04", "0.07"))).toEqual({ low: 0.04, high: 0.07, error: null });
    // Both on one side of the base is allowed.
    expect(sensitivityBounds(50, absolute("55", "60")).error).toBeNull();
  });

  it("refuses absolute values that are missing, reversed or equal to the base", () => {
    expect(sensitivityBounds(1000, absolute("900", "")).error).toBe("Enter a low and a high value");
    expect(sensitivityBounds(1000, absolute("1100", "900")).error).toContain("below the high");
    expect(sensitivityBounds(1000, absolute("1000", "1100")).error).toContain("differ from the base");
  });

  it("needs a base value", () => {
    expect(sensitivityBounds(null, percent("10")).error).toContain("no value");
  });

  it("tidies floating-point noise to 12 significant figures", () => {
    expect(tidy(0.035 * 1.1)).toBe(0.0385);
    expect(tidy(1000 - 100)).toBe(900);
  });
});

describe("sensitivityMemberCount", () => {
  it("is 2N + 1, and nothing without a parameter", () => {
    expect(sensitivityMemberCount(0)).toBe(0);
    expect(sensitivityMemberCount(1)).toBe(3);
    expect(sensitivityMemberCount(4)).toBe(9);
  });
});

/* ── Reading the design ─────────────────────────────────────────────────── */

describe("sensitivityAxes", () => {
  it("reads a one-at-a-time sweep_config, as an object or as JSON text", () => {
    const config = { design: "one_at_a_time", parameters: [], sensitivity: [CURRENT, RADIUS] };
    expect(sensitivityAxes(config)).toEqual([CURRENT, RADIUS]);
    expect(sensitivityAxes(JSON.stringify(config))).toEqual([CURRENT, RADIUS]);
  });

  it("is null for every other batch", () => {
    expect(sensitivityAxes({ parameters: [{ key: "I_DC" }] })).toBeNull();
    expect(sensitivityAxes(null)).toBeNull();
    expect(sensitivityAxes("not json")).toBeNull();
    expect(sensitivityAxes({ design: "one_at_a_time", sensitivity: [{ key: "x" }] })).toBeNull();
  });
});

describe("oatRole", () => {
  const axes = [CURRENT, RADIUS];

  it("recognises the base member", () => {
    expect(oatRole({ I_DC: 1000, r_DC: 0.05 }, axes)).toEqual({ key: null, level: "base" });
    // Values arrive as numbers or as text.
    expect(oatRole({ I_DC: "1000", r_DC: "0.05" }, axes)).toEqual({ key: null, level: "base" });
  });

  it("names the parameter that moved and which way", () => {
    expect(oatRole({ I_DC: 900, r_DC: 0.05 }, axes)).toEqual({ key: "I_DC", level: "low" });
    expect(oatRole({ I_DC: 1000, r_DC: 0.07 }, axes)).toEqual({ key: "r_DC", level: "high" });
  });

  it("matches the stored low and high, not the side of the base", () => {
    const sameSide: SensitivityAxis = { ...CURRENT, low: 1100, high: 1200 };
    expect(oatRole({ I_DC: 1100 }, [sameSide])).toEqual({ key: "I_DC", level: "low" });
    expect(oatRole({ I_DC: 1200 }, [sameSide])).toEqual({ key: "I_DC", level: "high" });
  });

  it("is null when the member does not fit the design", () => {
    expect(oatRole({ I_DC: 900, r_DC: 0.07 }, axes)).toBeNull();
    expect(oatRole({ I_DC: 900 }, axes)).toBeNull();
    expect(oatRole(null, axes)).toBeNull();
  });
});

/* ── Tornado ────────────────────────────────────────────────────────────── */

describe("tornadoData", () => {
  /* Peak |B| proportional to the current (±10 % → ±10 %) and falling with
   * the radius; the angle does nothing. */
  const points: MetricPoint[] = [
    member(10),
    member(9, { I_DC: 900 }),
    member(11, { I_DC: 1100 }),
    member(12, { r_DC: 0.04 }),
    member(7, { r_DC: 0.07 }),
    member(10, { cable_angle: -10 }),
    member(10, { cable_angle: 10 }),
  ];
  const data = tornadoData(points, [CURRENT, RADIUS, ANGLE], "peak_b");

  it("sorts the parameters by swing, largest first", () => {
    expect(data.metricBase).toBe(10);
    expect(data.rows.map((r) => r.key)).toEqual(["r_DC", "I_DC", "cable_angle"]);
    expect(data.rows.map((r) => r.swing)).toEqual([5, 2, 0]);
  });

  it("reads the metric at each end and its change from the base", () => {
    const current = data.rows.find((r) => r.key === "I_DC")!;
    expect(current.metricLow).toBe(9);
    expect(current.metricHigh).toBe(11);
    expect(current.changeLowPct).toBeCloseTo(-10, 12);
    expect(current.changeHighPct).toBeCloseTo(10, 12);
  });

  it("gives the elasticity (ΔM / M) / (Δp / p) between the two ends", () => {
    const current = data.rows.find((r) => r.key === "I_DC")!;
    expect(current.elasticity).toBeCloseTo(1, 12); // linear in the current
    const radius = data.rows.find((r) => r.key === "r_DC")!;
    // ((7 − 12) / 10) / ((0.07 − 0.04) / 0.05) = −0.5 / 0.6
    expect(radius.elasticity).toBeCloseTo(-0.5 / 0.6, 12);
  });

  it("has no elasticity for a parameter whose base is 0", () => {
    const angle = data.rows.find((r) => r.key === "cable_angle")!;
    expect(angle.swing).toBe(0);
    expect(angle.elasticity).toBeNull();
  });

  it("reads any recorded metric, not only the peaks", () => {
    const angles = tornadoData(points, [CURRENT, RADIUS], "max_angle_deg");
    expect(angles.metricBase).toBe(1);
    expect(angles.rows[0].key).toBe("r_DC");
    expect(angles.rows[0].swing).toBeCloseTo(0.5, 12);
  });

  it("counts a failed end as the base and lists a parameter with no result last", () => {
    const partial = tornadoData(
      [member(10), member(null, { I_DC: 900 }), member(11, { I_DC: 1100 }), member(null, { r_DC: 0.04 }), member(null, { r_DC: 0.07 })],
      [RADIUS, CURRENT],
      "peak_b",
    );
    expect(partial.rows.map((r) => r.key)).toEqual(["I_DC", "r_DC"]);
    const current = partial.rows[0];
    expect(current.metricLow).toBeNull();
    expect(current.swing).toBe(1);
    // One-sided: ((11 − 10) / 10) / ((1100 − 1000) / 1000) = 1
    expect(current.elasticity).toBeCloseTo(1, 12);
    expect(partial.rows[1].swing).toBeNull();
    expect(partial.rows[1].elasticity).toBeNull();
  });

  it("still gives swings without a base run, but no relative numbers", () => {
    const noBase = tornadoData([member(9, { I_DC: 900 }), member(11, { I_DC: 1100 })], [CURRENT, RADIUS], "peak_b");
    expect(noBase.metricBase).toBeNull();
    expect(noBase.rows[0].swing).toBe(2);
    expect(noBase.rows[0].changeLowPct).toBeNull();
    expect(noBase.rows[0].elasticity).toBeNull();
  });
});

describe("tornadoCsv", () => {
  it("writes one row per parameter in tornado order, with the metric's unit in the header", () => {
    const data = tornadoData(
      [member(10), member(9, { I_DC: 900 }), member(11, { I_DC: 1100 })],
      [{ ...CURRENT, label: "Current, DC" }],
      "peak_b",
    );
    const lines = tornadoCsv(data, "Peak |B|", "µT").split("\n");
    expect(lines[0]).toBe(
      "Parameter,Key,Unit,Low,Base,High,Peak |B| at low (µT),Peak |B| at base (µT),Peak |B| at high (µT)," +
        "Change at low (%),Change at high (%),Swing (µT),Elasticity",
    );
    expect(lines[1].startsWith('"Current, DC",I_DC,A,900,1000,1100,9,10,11,')).toBe(true);
    expect(lines).toHaveLength(2);
  });
});

/* ── Metrics ────────────────────────────────────────────────────────────── */

describe("batch metrics", () => {
  const points: MetricPoint[] = [
    { peak_b: 5, peak_e: null, metrics: { max_cable_uT: 5, min_cable_uT: 1, harmonics: 10, "distance_to_level_uT.10.0": 0.2, earth_field_nT: 5e4 } },
    { peak_b: 6, peak_e: null, metrics: { max_cable_uT: 6, min_cable_uT: 1.5, harmonics: 10, "distance_to_level_uT.10.0": 0.3, earth_field_nT: 5e4 } },
  ];

  it("names a flattened distance-to-level metric", () => {
    expect(metricField("distance_to_level_uT.10.0")).toMatchObject({ label: "Distance to 10 µT", unit: "m" });
    expect(metricField("distance_to_level_uT.0.5").label).toBe("Distance to 0.5 µT");
    expect(metricLabelWithUnit("peak_b")).toBe("Peak |B| (µT)");
    expect(metricLabelWithUnit("ellipticity")).toBe("B ellipticity");
  });

  it("reads the peaks from their own fields and the rest from metrics", () => {
    expect(metricValue(points[0], "peak_b")).toBe(5);
    expect(metricValue(points[0], "peak_e")).toBeNull();
    expect(metricValue(points[0], "min_cable_uT")).toBe(1);
    expect(metricValue(points[0], "missing")).toBeNull();
    expect(metricValue({ peak_b: Number.NaN }, "peak_b")).toBeNull();
  });

  it("offers the peaks first, then results that change, without repeats or bookkeeping", () => {
    expect(metricOptions(points).map((o) => o.key)).toEqual([
      "peak_b",
      "min_cable_uT",
      "distance_to_level_uT.10.0",
    ]);
  });

  it("offers just the peaks for a run stored before metrics", () => {
    const old: MetricPoint[] = [
      { peak_b: 1, peak_e: 2 },
      { peak_b: 3, peak_e: 4 },
    ];
    expect(metricOptions(old).map((o) => o.key)).toEqual(["peak_b", "peak_e"]);
    expect(metricKeys(old)).toEqual([]);
  });

  it("lists every recorded key once, in recorded order, for the CSV", () => {
    expect(metricKeys(points)).toEqual([
      "max_cable_uT",
      "min_cable_uT",
      "harmonics",
      "distance_to_level_uT.10.0",
      "earth_field_nT",
    ]);
  });
});
