import { describe, expect, it } from "vitest";
import {
  coreRadius,
  dcConductors,
  dcDiagram,
  diagramExtent,
  formatLength,
  frameDiagram,
  hvacDiagram,
  labelBox,
  MIN_R,
  niceLength,
  type CableDiagram,
  type DiagramFrame,
  type Extent,
} from "../cable-diagram";
import { ALL_DC_PARAMS, ALL_HVAC_PARAMS, PARAM_HELP, paramHelp } from "../shared-param-defs";

const HVAC_DEFAULTS: Record<string, string> = Object.fromEntries(ALL_HVAC_PARAMS.map((p) => [p.key, String(p.default)]));
/** A new DC file as the table gives it. */
const DC_TABLE: Record<string, string> = Object.fromEntries(ALL_DC_PARAMS.map((p) => [p.key, String(p.default)]));
/** The same with a round radius, which the geometry below is worked out for. */
const DC_DEFAULTS: Record<string, string> = { ...DC_TABLE, r_DC: "0.06" };
const R = 0.06;

const diagram = (d: CableDiagram | { missing: string }) => {
  if ("missing" in d) throw new Error(d.missing);
  return d;
};

describe("parameter help", () => {
  it("explains every HVAC and DC parameter", () => {
    for (const p of [...ALL_HVAC_PARAMS, ...ALL_DC_PARAMS]) {
      const text = paramHelp(p.key);
      expect(text, p.key).toBeTruthy();
      expect(text!.trim().endsWith("."), p.key).toBe(true);
      expect(/^[A-Z]/.test(text!), p.key).toBe(true);
    }
  });

  it("names the unit of every parameter that has one", () => {
    const words: Record<string, RegExp> = {
      m: /metres|mm|\bm\b/,
      "Ω/m": /ohms per metre|Ω\/m/,
      Hz: /Hz/,
      A: /amperes|\bA\b/,
      "S/m": /siemens per metre|S\/m/,
      "°": /degrees|°/,
      nT: /nanotesla|nT/,
    };
    for (const p of [...ALL_HVAC_PARAMS, ...ALL_DC_PARAMS]) {
      const pattern = words[p.unit];
      if (pattern) expect(PARAM_HELP[p.key], p.key).toMatch(pattern);
    }
  });
});

describe("HVAC diagram", () => {
  it("places the cores where the maps draw them: half a lay length along", () => {
    const d = diagram(hvacDiagram(HVAC_DEFAULTS, false));
    // The helix radius follows from the spacing: s / √3.
    const R_h = Number(HVAC_DEFAULTS.s) / Math.sqrt(3);
    expect(R_h).toBeCloseTo(0.060391, 6);
    expect(HVAC_DEFAULTS.R_h).toBeUndefined();
    const [l1, l2, l3] = d.conductors;
    expect(l1.label).toBe("L1");
    // φ0 + π: L1 at 180°, L2 at 300°, L3 at 60°.
    expect(l1.cx).toBeCloseTo(-R_h, 12);
    expect(l1.cy).toBeCloseTo(0, 12);
    expect(Math.atan2(l2.cy, l2.cx)).toBeCloseTo((-60 * Math.PI) / 180, 12);
    expect(Math.atan2(l3.cy, l3.cx)).toBeCloseTo((60 * Math.PI) / 180, 12);
    // The lay length does not move them at that plane.
    const other = diagram(hvacDiagram({ ...HVAC_DEFAULTS, p_c: "7.3" }, false));
    expect(other.conductors[1].cx).toBeCloseTo(l2.cx, 12);
  });

  it("sizes the cores as the backend does", () => {
    // min(s/2, R_h·√3/2·0.98, (r_AC − R_h)·0.95), at least R_h/10.
    expect(coreRadius(0.060391, 0.1225, 0.0892)).toBeCloseTo(0.0446, 12);
    expect(coreRadius(0.06, 0.07, null)).toBeCloseTo(0.0095, 12);
    expect(coreRadius(0.1, 0.05, 0.08)).toBeCloseTo(0.01, 12);
  });

  it("draws a sheath round each core and the outline", () => {
    const d = diagram(hvacDiagram(HVAC_DEFAULTS, false));
    expect(d.outline).toEqual({ cx: 0, cy: 0, r: 0.1225 });
    expect(d.sheaths).toHaveLength(3);
    expect(d.sheaths[0].r).toBeCloseTo(0.0479, 12);
    expect(d.armour).toBeNull();
    // Not buried: the cable rests on the seabed, at its base.
    expect(d.buried).toBe(false);
    expect(d.seabed).toBeCloseTo(-0.1225, 12);
    expect(d.surface).toBeNull();
  });

  it("draws the armour's wires and its equivalent layer", () => {
    const d = diagram(hvacDiagram(HVAC_DEFAULTS, true));
    expect(d.armour).not.toBeNull();
    expect(d.armour!.wires).toHaveLength(110);
    expect(d.armour!.mean).toBeCloseTo(0.1028, 12);
    // 4.89 mm equivalent thickness by default: drawn, not listed.
    expect(d.armour!.outer - d.armour!.inner).toBeCloseTo(0.00489, 4);
    expect(d.dims).toContainEqual({ label: "Armour diameter", value: "205.6 mm" });
    expect(d.dims.some((r) => r.value.includes("thick"))).toBe(false);
  });

  it("puts the seabed at the burial depth above the centre", () => {
    const d = diagram(hvacDiagram({ ...HVAC_DEFAULTS, buried: "true", burial_depth: "1.5" }, false));
    expect(d.seabed).toBe(1.5);
    expect(d.dims.at(-1)).toEqual({ label: "Burial depth, seabed to cable centre", value: "1.5 m" });
  });

  it("draws the cores and sheaths inside the armour, and says when it had to shrink them", () => {
    // Defaults: at the sheath diameter the sheaths reach s/√3 + d_s/2 = 108.3 mm,
    // past the armour's inner edge at about 100.4 mm.
    const d = diagram(hvacDiagram(HVAC_DEFAULTS, true));
    const inner = d.armour!.inner;
    for (const sheath of d.sheaths) {
      expect(Math.hypot(sheath.cx, sheath.cy) + sheath.r).toBeLessThan(inner);
      expect(sheath.r).toBeLessThan(0.0958 / 2);
    }
    for (const core of d.conductors) {
      expect(core.r).toBeLessThan(d.sheaths[0].r);
      expect(Math.hypot(core.cx, core.cy) + core.r).toBeLessThan(inner);
    }
    expect(d.notes.some((n) => n.includes("drawn smaller than the sheath diameter") && n.includes("108.3 mm"))).toBe(true);
    // The value shown in the legend is still the one entered.
    expect(d.dims).toContainEqual({ label: "Sheath diameter, each core", value: "95.8 mm" });
  });

  it("draws the sheaths at their diameter when they already fit, and without armour", () => {
    const roomy = diagram(hvacDiagram({ ...HVAC_DEFAULTS, d_s: "0.06" }, true));
    expect(roomy.sheaths[0].r).toBeCloseTo(0.03, 12);
    expect(roomy.notes.some((n) => n.includes("drawn smaller"))).toBe(false);
    const bare = diagram(hvacDiagram(HVAC_DEFAULTS, false));
    expect(bare.sheaths[0].r).toBeCloseTo(0.0958 / 2, 12);
    expect(bare.notes).toEqual(["Sea surface not drawn: no water depth set."]);
  });

  it("says what is missing or does not fit", () => {
    expect(hvacDiagram({ ...HVAC_DEFAULTS, r_AC: "" }, false)).toHaveProperty("missing");
    expect(hvacDiagram({ ...HVAC_DEFAULTS, s: "" }, false)).toHaveProperty("missing");
    // A stored helix radius plays no part.
    const stale = diagram(hvacDiagram({ ...HVAC_DEFAULTS, R_h: "0.2" }, false));
    expect(stale.notes).not.toContain("The helix radius is not inside the cable radius.");
    const d = diagram(hvacDiagram({ ...HVAC_DEFAULTS, s: "0.25" }, false));
    expect(d.notes).toContain("The helix radius is not inside the cable radius.");
  });
});

describe("DC conductors (field_analysis.dc_layout)", () => {
  it("lays out a touching bipole with +I on the left", () => {
    expect(dcConductors(DC_DEFAULTS)).toEqual([
      { cx: -R, cy: 0, r: R, sign: 1 },
      { cx: R, cy: 0, r: R, sign: -1 },
    ]);
  });

  it("honours the pole spacing, treating 0 or blank as touching", () => {
    expect(dcConductors({ ...DC_DEFAULTS, pole_spacing: "1" })!.map((c) => c.cx)).toEqual([-0.5, 0.5]);
    expect(dcConductors({ ...DC_DEFAULTS, pole_spacing: "0" })!.map((c) => c.cx)).toEqual([-R, R]);
  });

  it("places a second circuit with the opposite or the same pole order", () => {
    const opposite = dcConductors({ ...DC_DEFAULTS, circuit_separation: "10" })!;
    expect(opposite.map((c) => [c.cx, c.sign])).toEqual([
      [-5.06, 1],
      [-4.94, -1],
      [4.94, -1],
      [5.06, 1],
    ]);
    const same = dcConductors({ ...DC_DEFAULTS, circuit_separation: "10", circuit_polarity: "same" })!;
    expect(same.map((c) => c.sign)).toEqual([1, -1, 1, -1]);
  });

  it("lays out a monopole and a monopole with return", () => {
    expect(dcConductors({ ...DC_DEFAULTS, cable_config: "monopole" })).toEqual([{ cx: 0, cy: 0, r: R, sign: 1 }]);
    const ret = dcConductors({ ...DC_DEFAULTS, cable_config: "monopole_return" })!;
    // Return radius defaults to half; spacing to touching (0.06 + 0.03).
    expect(ret[1].r).toBeCloseTo(0.03, 12);
    expect(ret[1].cx - ret[0].cx).toBeCloseTo(0.09, 12);
    expect(ret[0].cx + ret[1].cx).toBeCloseTo(0, 12);
    expect(ret[1].sign).toBe(-1);
    const set = dcConductors({ ...DC_DEFAULTS, cable_config: "monopole_return", return_radius: "0.04", return_spacing: "2" })!;
    expect(set.map((c) => [c.cx, c.r])).toEqual([
      [-1, 0.06],
      [1, 0.04],
    ]);
  });

  it("ignores settings of other configurations", () => {
    const mono = dcConductors({ ...DC_DEFAULTS, cable_config: "monopole", pole_spacing: "3", return_spacing: "4" });
    expect(mono).toHaveLength(1);
  });

  it("notes overlapping cables and the sea return", () => {
    expect(diagram(dcDiagram({ ...DC_DEFAULTS, pole_spacing: "0.05" })).notes[0]).toMatch(/overlap/);
    expect(diagram(dcDiagram({ ...DC_DEFAULTS, cable_config: "monopole" })).notes[0]).toMatch(/sea or an electrode/);
    expect(dcDiagram({ ...DC_DEFAULTS, r_DC: "-1" })).toHaveProperty("missing");
  });
});

describe("framing", () => {
  it("fits the drawing to scale, centred across", () => {
    const d = diagram(dcDiagram(DC_DEFAULTS));
    const f = frameDiagram(d);
    const e = diagramExtent(d);
    expect(e).toEqual({ x0: -2 * R, x1: 2 * R, y0: -R, y1: R });
    // Width limits: 284 px over 0.24 m.
    expect(f.scale).toBeCloseTo(284 / 0.24, 9);
    expect(f.ox).toBeCloseTo(160, 9);
  });

  it("keeps a near seabed at its true distance and a far one marked as not to scale", () => {
    const near = diagram(dcDiagram({ ...DC_DEFAULTS, buried: "true", burial_depth: "0.1" }));
    const fn = frameDiagram(near);
    expect(fn.seabed.toScale).toBe(true);
    expect(fn.oy - fn.seabed.py).toBeCloseTo(0.1 * fn.scale, 9);
    expect(fn.burialDim!.toScale).toBe(true);
    expect(fn.labels.find((l) => l.id === "burial-depth")!.text).toBe("100 mm");
    const far = diagram(dcDiagram({ ...DC_DEFAULTS, buried: "true", burial_depth: "3" }));
    const ff = frameDiagram(far);
    expect(ff.seabed.toScale).toBe(false);
    expect(ff.burialDim!.breakAt).not.toBeNull();
    expect(ff.labels.find((l) => l.id === "burial-depth")!.text).toBe("3 m, not to scale");
  });

  it("chooses a round scale bar", () => {
    expect(niceLength(0.07)).toBeCloseTo(0.05, 12);
    expect(niceLength(3.9)).toBe(2);
    expect(niceLength(10)).toBe(10);
    const f = frameDiagram(diagram(hvacDiagram(HVAC_DEFAULTS, false)));
    expect(f.scaleBar.px).toBeCloseTo(f.scaleBar.metres * f.scale, 9);
    expect(f.scaleBar.label).toBe(formatLength(f.scaleBar.metres));
    expect(f.scaleBar.px).toBeLessThanOrEqual((320 - 36) * 0.3 + 1e-9);
  });

  it("formats lengths in mm below a metre", () => {
    expect(formatLength(0.0603910)).toBe("60.39 mm");
    expect(formatLength(2.75)).toBe("2.75 m");
    expect(formatLength(0.0001)).toBe("100 µm");
  });
});

/* ── The surroundings: air, sea surface, water, seabed, sediment ── */

const HVAC_LAID = HVAC_DEFAULTS;
const HVAC_BURIED = { ...HVAC_DEFAULTS, buried: "true", burial_depth: "1" };
const HVAC_BURIED_30 = { ...HVAC_DEFAULTS, buried: "true", burial_depth: "1", water_depth: "30" };
const DC_LAID = DC_DEFAULTS;
const DC_RETURN_BURIED_50 = { ...DC_DEFAULTS, cable_config: "monopole_return", buried: "true", burial_depth: "1.5", water_depth: "50" };

const CASE_LIST: [string, CableDiagram][] = [
  ["HVAC surface-laid", diagram(hvacDiagram(HVAC_LAID, false))],
  ["HVAC buried 1 m", diagram(hvacDiagram(HVAC_BURIED, false))],
  ["HVAC buried with 30 m water", diagram(hvacDiagram(HVAC_BURIED_30, true))],
  ["DC bipole surface-laid", diagram(dcDiagram(DC_LAID))],
  ["DC monopole with return buried with 50 m water", diagram(dcDiagram(DC_RETURN_BURIED_50))],
  ["DC two circuits buried with 20 m water", diagram(dcDiagram({ ...DC_DEFAULTS, circuit_separation: "10", buried: "true", burial_depth: "2", water_depth: "20" }))],
  ["DC two circuits as a new file gives them", diagram(dcDiagram({ ...DC_TABLE, circuit_separation: "10", buried: "true", burial_depth: "2", water_depth: "20" }))],
  ["DC monopole with 0.2 m water", diagram(dcDiagram({ ...DC_DEFAULTS, cable_config: "monopole", water_depth: "0.2" }))],
];

const CASES = CASE_LIST.map(([name, d]) => ({ name, d }));

const overlaps = (a: Extent, b: Extent) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** Does the box come within `r` px of (cx, cy)? */
function boxTouchesCircle(b: Extent, cx: number, cy: number, r: number): boolean {
  const nx = Math.max(b.x0, Math.min(cx, b.x1));
  const ny = Math.max(b.y0, Math.min(cy, b.y1));
  return Math.hypot(nx - cx, ny - cy) < r;
}

/** Does the segment pass through the box? Sampled finely: the segments are a few hundred px. */
function segmentHitsBox(x0: number, y0: number, x1: number, y1: number, b: Extent): boolean {
  for (let i = 0; i <= 400; i++) {
    const t = i / 400;
    const x = x0 + (x1 - x0) * t;
    const y = y0 + (y1 - y0) * t;
    if (x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1) return true;
  }
  return false;
}

/** Every line drawn in the frame other than the cable: dimension lines, the leader, the scale bar. */
function frameLines(f: DiagramFrame): [number, number, number, number][] {
  const lines: [number, number, number, number][] = [];
  for (const dim of [f.waterDim, f.burialDim, f.radiusDim, ...f.spacingDims]) {
    if (dim) lines.push([dim.x0, dim.y0, dim.x1, dim.y1]);
  }
  if (f.leader) lines.push([f.leader.x0, f.leader.y, f.leader.x1, f.leader.y]);
  lines.push([f.scaleBar.x, f.scaleBar.y, f.scaleBar.x + f.scaleBar.px, f.scaleBar.y]);
  return lines;
}

describe("surroundings", () => {
  it("rests a surface-laid cable on the seabed", () => {
    const hvac = diagram(hvacDiagram(HVAC_LAID, false));
    expect(hvac.seabed).toBeCloseTo(-0.1225, 12);
    const fh = frameDiagram(hvac);
    // The seabed line is the bottom of the cable.
    expect(fh.seabed.py).toBeCloseTo(fh.oy + 0.1225 * fh.scale, 9);
    // DC: the conductors' common base, the larger cable's when one is smaller.
    expect(diagram(dcDiagram(DC_LAID)).seabed).toBeCloseTo(-R, 12);
    const ret = diagram(dcDiagram({ ...DC_DEFAULTS, cable_config: "monopole_return" }));
    expect(ret.seabed).toBeCloseTo(-0.06, 12);
    expect(ret.buried).toBe(false);
  });

  it("puts the sea surface the water depth above the seabed", () => {
    const d = diagram(hvacDiagram(HVAC_BURIED_30, false));
    expect(d.seabed).toBe(1);
    expect(d.surface).toBe(31);
    expect(d.dims.find((r) => r.label === "Water depth")?.value).toBe("30 m");
    const laid = diagram(dcDiagram({ ...DC_DEFAULTS, water_depth: "12" }));
    expect(laid.surface).toBeCloseTo(-0.06 + 12, 12);
  });

  it("draws every layer and labels it", () => {
    for (const { name, d } of CASES) {
      const ids = frameDiagram(d).labels.map((l) => l.id);
      for (const id of ["water", "seabed", "sediment"]) expect(ids, `${name}: ${id}`).toContain(id);
      if (d.surface !== null) {
        for (const id of ["air", "sea-surface", "water-depth"]) expect(ids, `${name}: ${id}`).toContain(id);
      } else {
        expect(ids, name).not.toContain("air");
        expect(ids, name).not.toContain("sea-surface");
      }
      if (d.buried) expect(ids, name).toContain("burial-depth");
    }
  });

  it("says when no water depth is set, and ignores one that is not positive", () => {
    expect(diagram(hvacDiagram(HVAC_LAID, false)).notes).toContain("Sea surface not drawn: no water depth set.");
    const zero = diagram(hvacDiagram({ ...HVAC_DEFAULTS, water_depth: "0" }, false));
    expect(zero.surface).toBeNull();
    expect(zero.notes).toContain("Enter a water depth greater than 0 to draw the sea surface.");
    expect(frameDiagram(zero).surface).toBeNull();
    expect(frameDiagram(zero).waterTop).toBe(0);
  });

  it("notes a water depth that leaves the cable above the sea surface", () => {
    const d = diagram(dcDiagram({ ...DC_DEFAULTS, water_depth: "0.1" }));
    expect(d.notes).toContain("The water depth leaves the top of the cable above the sea surface.");
  });

  it("marks a deep sea surface as not to scale and says so", () => {
    const f = frameDiagram(diagram(hvacDiagram(HVAC_BURIED_30, false)));
    expect(f.surface!.toScale).toBe(false);
    expect(f.waterDim!.toScale).toBe(false);
    expect(f.waterDim!.breakAt).not.toBeNull();
    expect(f.labels.find((l) => l.id === "water-depth")!.text).toBe("30 m, not to scale");
    expect(f.seabed.toScale).toBe(false);
    // Air above the surface, water below it down to the seabed, sediment under that.
    expect(f.surface!.py).toBeLessThan(f.seabed.py);
    expect(f.waterTop).toBe(f.surface!.py);
  });

  it("keeps a shallow sea surface at its true height", () => {
    const d = diagram(dcDiagram({ ...DC_DEFAULTS, cable_config: "monopole", water_depth: "0.2" }));
    const f = frameDiagram(d);
    expect(f.surface!.toScale).toBe(true);
    expect(f.waterDim!.breakAt).toBeNull();
    expect(f.seabed.py - f.surface!.py).toBeCloseTo(0.2 * f.scale, 9);
    expect(f.labels.find((l) => l.id === "water-depth")!.text).toBe("200 mm");
  });

  it.each(CASES)("keeps the cable at least 40 % of its size alone: $name", ({ d }) => {
    const f = frameDiagram(d);
    expect(f.scale).toBeGreaterThanOrEqual(f.plainScale * 0.4 - 1e-9);
  });

  it.each(CASES)("places labels clear of each other, the lines and the conductors: $name", ({ name, d }) => {
    const f = frameDiagram(d);
    const boxes = f.labels.map((l) => ({ l, b: labelBox(l) }));
    for (const { l, b } of boxes) {
      // Inside the drawing.
      expect(b.x0, `${name}: ${l.id}`).toBeGreaterThanOrEqual(0);
      expect(b.x1, `${name}: ${l.id}`).toBeLessThanOrEqual(f.width);
      expect(b.y0, `${name}: ${l.id}`).toBeGreaterThanOrEqual(0);
      expect(b.y1, `${name}: ${l.id}`).toBeLessThanOrEqual(f.height);
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(overlaps(boxes[i].b, boxes[j].b), `${name}: ${boxes[i].l.id} and ${boxes[j].l.id}`).toBe(false);
      }
    }
    const lines = frameLines(f);
    for (const { l, b } of boxes) {
      for (const [x0, y0, x1, y1] of lines) {
        expect(segmentHitsBox(x0, y0, x1, y1, b), `${name}: ${l.id} crosses a line`).toBe(false);
      }
      // Clear of every conductor, the cable outline and the sign drawn above a small conductor.
      const circles = [...d.conductors, ...(d.outline ? [d.outline] : [])];
      for (const c of circles) {
        const r = Math.max(c.r * f.scale, MIN_R);
        const cx = f.ox + c.cx * f.scale;
        const cy = f.oy - c.cy * f.scale;
        expect(boxTouchesCircle(b, cx, cy, r), `${name}: ${l.id} on a conductor`).toBe(false);
        if (f.signsAbove && r < 7) expect(overlaps(b, { x0: cx - 4, x1: cx + 4, y0: cy - r - 14, y1: cy - r })).toBe(false);
      }
    }
  });

  it("keeps the interface labels on their own side of each line", () => {
    for (const { name, d } of CASES) {
      const f = frameDiagram(d);
      const at = (id: string) => f.labels.find((l) => l.id === id)!;
      if (f.surface) {
        expect(at("air").y, name).toBeLessThan(f.surface.py);
        expect(at("sea-surface").y, name).toBeLessThan(f.surface.py);
        expect(at("water").y, name).toBeGreaterThan(f.surface.py);
      }
      expect(at("water").y, name).toBeLessThan(f.seabed.py);
      expect(at("sediment").y, name).toBeGreaterThan(f.seabed.py);
    }
  });
});
