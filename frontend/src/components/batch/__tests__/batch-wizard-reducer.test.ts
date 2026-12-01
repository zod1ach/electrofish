/**
 * Unit tests for `components/batch/batch-wizard-reducer.ts`.
 *
 * The focus is the step guards: the wizard's four steps must never run off
 * either end, and GO_TO_STEP must only ever go *backwards* — jumping forward
 * would land the user on the review step with unvalidated sweeps behind them.
 * The combination counter is covered too, because it is what the wizard's
 * green/amber/red cap indicator reads.
 */

import { describe, expect, it } from "vitest";

import {
  countDates,
  createInitialState,
  dateIsUsable,
  DATE_FORMAT_HINT,
  parseDDMMYYYY,
  sensitivityProblem,
  validateDateSweep,
  wizardReducer,
  wmmWindowHint,
  WMM_WINDOW,
  type LocationState,
  type WizardAction,
  type WizardState,
} from "@/components/batch/batch-wizard-reducer";
import { DC_CABLE_PARAMS, HVAC_CORE_PARAMS } from "@/lib/shared-param-defs";

const initial = (): WizardState => createInitialState("hvac", "non_magnetic");

/**
 * What the counter reads when no sweep row contributes any values.
 *
 * `countCombinations([])` is 1 — the empty cartesian product, "the single base
 * run" — but `recomputeCombinations` short-circuits before calling it, because
 * the backend's `generate_batch_files` returns early on an empty axis list and
 * writes no files at all. Zero sweeps therefore means zero files, matching the
 * 0 that `INIT_SWEEP_ROWS` starts from. See the last test in the "sweep rows"
 * block.
 */
const EMPTY_SWEEP_COUNT = 0;

/** Apply a list of actions in order. */
function run(state: WizardState, ...actions: WizardAction[]): WizardState {
  return actions.reduce(wizardReducer, state);
}

/** A state sitting on a given step. */
function atStep(step: 1 | 2 | 3 | 4): WizardState {
  let state = initial();
  while (state.step < step) state = wizardReducer(state, { type: "NEXT_STEP" });
  return state;
}

/* ── Initial state ────────────────────────────────────────────────────── */

describe("createInitialState", () => {
  it("starts on step 1 with nothing configured", () => {
    const state = initial();
    expect(state.step).toBe(1);
    expect(state.name).toBe("");
    expect(state.tag).toBe("");
    expect(state.sweepRows).toEqual([]);
    expect(state.totalCombinations).toBe(0);
    expect(state.isGenerating).toBe(false);
    expect(state.location.waypoints).toEqual([]);
    expect(state.location.dateSweepMode).toBe("single");
  });
});

/* ── Step guards ──────────────────────────────────────────────────────── */

describe("step navigation guards", () => {
  it("NEXT_STEP advances one step at a time and stops at 4", () => {
    let state = initial();
    for (const expected of [2, 3, 4]) {
      state = wizardReducer(state, { type: "NEXT_STEP" });
      expect(state.step).toBe(expected);
    }
    // Step 4 is the review step — there is nowhere further to go.
    const stuck = wizardReducer(state, { type: "NEXT_STEP" });
    expect(stuck.step).toBe(4);
    expect(stuck).toBe(state);
  });

  it("PREV_STEP goes back one step at a time and stops at 1", () => {
    let state = atStep(4);
    for (const expected of [3, 2, 1]) {
      state = wizardReducer(state, { type: "PREV_STEP" });
      expect(state.step).toBe(expected);
    }
    const stuck = wizardReducer(state, { type: "PREV_STEP" });
    expect(stuck.step).toBe(1);
    expect(stuck).toBe(state);
  });

  it("GO_TO_STEP only ever goes backwards", () => {
    const onStep3 = atStep(3);
    expect(wizardReducer(onStep3, { type: "GO_TO_STEP", step: 1 }).step).toBe(1);
    expect(wizardReducer(onStep3, { type: "GO_TO_STEP", step: 2 }).step).toBe(2);
    // Forward jumps would skip validation, so they are refused.
    expect(wizardReducer(onStep3, { type: "GO_TO_STEP", step: 4 }).step).toBe(3);
    // Including a jump to the step you are already on.
    expect(wizardReducer(onStep3, { type: "GO_TO_STEP", step: 3 })).toBe(onStep3);
  });

  it("keeps the step when unrelated fields change", () => {
    const state = run(atStep(2), { type: "SET_ERROR", error: "boom" }, { type: "SET_GENERATING", generating: true });
    expect(state.step).toBe(2);
    expect(state.error).toBe("boom");
    expect(state.isGenerating).toBe(true);
  });
});

/* ── Name and tag ─────────────────────────────────────────────────────── */

describe("name and tag", () => {
  it("derives a valid @tag from the name", () => {
    const state = wizardReducer(initial(), { type: "SET_NAME", name: "North Sea Sweep" });
    expect(state.name).toBe("North Sea Sweep");
    expect(state.tag).toBe("north_sea_sweep");
    expect(state.tag).toMatch(/^[a-z0-9_]+$/);
  });

  it("strips characters the backend tag rule rejects", () => {
    const state = wizardReducer(initial(), { type: "SET_NAME", name: "Cable #3 — 50%/75% (draft!)" });
    expect(state.tag).toMatch(/^[a-z0-9_]*$/);
    expect(state.tag).toBe("cable_3__5075_draft");
  });

  it("caps the tag at the backend's 50-character limit", () => {
    const state = wizardReducer(initial(), { type: "SET_NAME", name: "a".repeat(80) });
    expect(state.tag).toHaveLength(50);
  });

  it("clears a stale tag error whenever the name or tag changes", () => {
    let state = wizardReducer(initial(), { type: "SET_TAG_ERROR", error: "Tag already used" });
    expect(state.tagError).toBe("Tag already used");
    state = wizardReducer(state, { type: "SET_TAG", tag: "something_else" });
    expect(state.tagError).toBe("");
  });
});

/* ── Sweep rows and the combination counter ───────────────────────────── */

describe("sweep rows", () => {
  const withRows = () =>
    wizardReducer(initial(), { type: "INIT_SWEEP_ROWS", params: [...HVAC_CORE_PARAMS] });

  it("initialises one disabled row per parameter", () => {
    const state = withRows();
    expect(state.sweepRows).toHaveLength(HVAC_CORE_PARAMS.length);
    expect(state.sweepRows.every((r) => !r.enabled)).toBe(true);
    // Rows with fixed choices (the frequency: 50 or 60 Hz) start as a list of
    // those choices; every other row starts empty.
    expect(state.sweepRows.filter((r) => !r.choices).every((r) => r.values.length === 0)).toBe(true);
    expect(state.sweepRows.find((r) => r.key === "f")!.values).toEqual([50, 60]);
    expect(state.totalCombinations).toBe(0);
    expect(state.sweepRows[0].key).toBe("p_c");
    expect(state.sweepRows[0].label).toBe("Conductor Lay Length");
    // The helix radius is derived from the spacing, so it is not swept.
    expect(state.sweepRows.map((r) => r.key)).not.toContain("R_h");
  });

  it("counts a single enabled range sweep", () => {
    const state = run(
      withRows(),
      { type: "TOGGLE_SWEEP", key: "I_AC" },
      { type: "SET_SWEEP_MIN", key: "I_AC", value: "500" },
      { type: "SET_SWEEP_MAX", key: "I_AC", value: "1500" },
      { type: "SET_SWEEP_STEP", key: "I_AC", value: "100" },
    );
    expect(state.sweepRows.find((r) => r.key === "I_AC")!.values).toHaveLength(11);
    expect(state.totalCombinations).toBe(11);
  });

  it("multiplies two enabled sweeps together", () => {
    const state = run(
      withRows(),
      { type: "TOGGLE_SWEEP", key: "I_AC" },
      { type: "SET_SWEEP_MIN", key: "I_AC", value: "500" },
      { type: "SET_SWEEP_MAX", key: "I_AC", value: "1000" },
      { type: "SET_SWEEP_STEP", key: "I_AC", value: "100" },
      { type: "TOGGLE_SWEEP", key: "f" },
      { type: "SET_SWEEP_MODE", key: "f", mode: "list" },
      { type: "SET_SWEEP_LIST", key: "f", values: "50, 60" },
    );
    expect(state.totalCombinations).toBe(6 * 2);
  });

  it("ignores a disabled row even when it has values", () => {
    let state = run(
      withRows(),
      { type: "TOGGLE_SWEEP", key: "I_AC" },
      { type: "SET_SWEEP_MIN", key: "I_AC", value: "1" },
      { type: "SET_SWEEP_MAX", key: "I_AC", value: "4" },
      { type: "SET_SWEEP_STEP", key: "I_AC", value: "1" },
    );
    expect(state.totalCombinations).toBe(4);
    state = wizardReducer(state, { type: "TOGGLE_SWEEP", key: "I_AC" });
    // The values survive so re-enabling restores them, but they stop counting.
    expect(state.sweepRows.find((r) => r.key === "I_AC")!.values).toHaveLength(4);
    expect(state.totalCombinations).toBe(EMPTY_SWEEP_COUNT);
  });

  it("counts an incomplete range as the single base run", () => {
    const state = run(
      withRows(),
      { type: "TOGGLE_SWEEP", key: "I_AC" },
      { type: "SET_SWEEP_MIN", key: "I_AC", value: "500" },
      // No max and no step yet.
    );
    expect(state.totalCombinations).toBe(EMPTY_SWEEP_COUNT);
  });

  it("drops non-numeric entries from a list sweep", () => {
    const state = run(
      withRows(),
      { type: "TOGGLE_SWEEP", key: "f" },
      { type: "SET_SWEEP_MODE", key: "f", mode: "list" },
      { type: "SET_SWEEP_LIST", key: "f", values: "50, , sixty, 60" },
    );
    const row = state.sweepRows.find((r) => r.key === "f")!;
    expect(row.values).toEqual([50, 60]);
    // The raw text is preserved so the user's cursor does not jump.
    expect(row.listValues).toBe("50, , sixty, 60");
  });

  it("clears computed values when the mode switches", () => {
    let state = run(
      withRows(),
      { type: "TOGGLE_SWEEP", key: "I_AC" },
      { type: "SET_SWEEP_MIN", key: "I_AC", value: "500" },
      { type: "SET_SWEEP_MAX", key: "I_AC", value: "700" },
      { type: "SET_SWEEP_STEP", key: "I_AC", value: "100" },
    );
    expect(state.totalCombinations).toBe(3);
    state = wizardReducer(state, { type: "SET_SWEEP_MODE", key: "I_AC", mode: "list" });
    expect(state.sweepRows.find((r) => r.key === "I_AC")!.values).toEqual([]);
    expect(state.totalCombinations).toBe(EMPTY_SWEEP_COUNT);
  });

  it("keeps the frequency to its two choices", () => {
    let state = run(withRows(), { type: "TOGGLE_SWEEP", key: "f" });
    const row = () => state.sweepRows.find((r) => r.key === "f")!;
    expect(row().mode).toBe("list");
    expect(state.totalCombinations).toBe(2);
    // A range is not offered, and anything but 50 or 60 is dropped.
    state = wizardReducer(state, { type: "SET_SWEEP_MODE", key: "f", mode: "range" });
    expect(row().mode).toBe("list");
    state = wizardReducer(state, { type: "SET_SWEEP_LIST", key: "f", values: "50, 55, 60, 400" });
    expect(row().values).toEqual([50, 60]);
    state = wizardReducer(state, { type: "SET_SWEEP_LIST", key: "f", values: "60" });
    expect(row().values).toEqual([60]);
    expect(state.totalCombinations).toBe(1);
  });

  it("reads the same zero before and after the user touches a row", () => {
    // INIT_SWEEP_ROWS starts the counter at 0, and a recompute with nothing
    // usable enabled has to agree with it: the backend writes no files for an
    // empty axis list, so 0 is the honest number in both cases, even though
    // countCombinations([]) is 1 (the empty product).
    const fresh = withRows();
    expect(fresh.totalCombinations).toBe(0);

    const touched = run(fresh, { type: "TOGGLE_SWEEP", key: "f" }, { type: "TOGGLE_SWEEP", key: "f" });
    expect(touched.sweepRows.every((r) => !r.enabled)).toBe(true);
    expect(touched.totalCombinations).toBe(0);
    expect(EMPTY_SWEEP_COUNT).toBe(0);
  });

  it("drops back to zero when the only enabled sweep loses its values", () => {
    const state = run(
      withRows(),
      { type: "TOGGLE_SWEEP", key: "I_AC" },
      { type: "SET_SWEEP_MIN", key: "I_AC", value: "1" },
      { type: "SET_SWEEP_MAX", key: "I_AC", value: "4" },
      { type: "SET_SWEEP_STEP", key: "I_AC", value: "1" },
      { type: "SET_SWEEP_STEP", key: "I_AC", value: "" },
    );
    expect(state.totalCombinations).toBe(0);
  });
});

/* ── One at a time (sensitivity) ──────────────────────────────────────── */

describe("one-at-a-time design", () => {
  /** HVAC rows with the parent file's values, switched to one at a time. */
  const oat = (baseValues: Record<string, string> = { I_AC: "1000", p_c: "2.75", s: "0" }) =>
    run(
      initial(),
      { type: "INIT_SWEEP_ROWS", params: [...HVAC_CORE_PARAMS], baseValues },
      { type: "SET_DESIGN", design: "one_at_a_time" },
    );
  const row = (state: WizardState, key: string) => state.sensitivityRows.find((r) => r.key === key)!;

  it("starts as every combination, with one sensitivity row per number parameter", () => {
    const state = wizardReducer(initial(), { type: "INIT_SWEEP_ROWS", params: [...HVAC_CORE_PARAMS] });
    expect(state.design).toBe("every_combination");
    // The frequency is 50 or 60 Hz only, so it cannot move by a percentage.
    expect(state.sensitivityRows.map((r) => r.key)).not.toContain("f");
    expect(state.sensitivityRows).toHaveLength(HVAC_CORE_PARAMS.filter((p) => !p.choices).length);
    expect(state.sensitivityRows.every((r) => !r.enabled && r.mode === "percent" && r.percent === "10")).toBe(true);
  });

  it("takes the base from the parent file, else the parameter's default", () => {
    const state = oat({ I_AC: "1250" });
    expect(row(state, "I_AC").base).toBe(1250);
    expect(row(state, "p_c").base).toBe(2.75);
    expect(row(state, "I_AC").bounds).toEqual({ low: 1125, high: 1375 });
  });

  it("counts 2N + 1 runs for N ticked parameters", () => {
    let state = oat();
    expect(state.totalCombinations).toBe(0);
    state = wizardReducer(state, { type: "TOGGLE_SENSITIVITY", key: "I_AC" });
    expect(state.totalCombinations).toBe(3);
    state = wizardReducer(state, { type: "TOGGLE_SENSITIVITY", key: "p_c" });
    expect(state.totalCombinations).toBe(5);
    state = wizardReducer(state, { type: "TOGGLE_SENSITIVITY", key: "I_AC" });
    expect(state.totalCombinations).toBe(3);
  });

  it("goes back to the cartesian count when the design switches back", () => {
    let state = run(
      oat(),
      { type: "TOGGLE_SENSITIVITY", key: "I_AC" },
      { type: "TOGGLE_SWEEP", key: "I_AC" },
      { type: "SET_SWEEP_MIN", key: "I_AC", value: "500" },
      { type: "SET_SWEEP_MAX", key: "I_AC", value: "1000" },
      { type: "SET_SWEEP_STEP", key: "I_AC", value: "100" },
    );
    expect(state.totalCombinations).toBe(3);
    state = wizardReducer(state, { type: "SET_DESIGN", design: "every_combination" });
    expect(state.totalCombinations).toBe(6);
    state = wizardReducer(state, { type: "SET_DESIGN", design: "one_at_a_time" });
    expect(state.totalCombinations).toBe(3);
  });

  it("works the low and high out from the percentage", () => {
    const state = run(
      oat(),
      { type: "TOGGLE_SENSITIVITY", key: "I_AC" },
      { type: "SET_SENSITIVITY_PERCENT", key: "I_AC", value: "25" },
    );
    expect(row(state, "I_AC").bounds).toEqual({ low: 750, high: 1250 });
    expect(row(state, "I_AC").error).toBeNull();
  });

  it("does not count a ticked parameter whose low and high are not usable", () => {
    const state = run(
      oat(),
      { type: "TOGGLE_SENSITIVITY", key: "I_AC" },
      { type: "TOGGLE_SENSITIVITY", key: "s" },
    );
    // s is 0 in the parent file: ± 10 % of nothing changes nothing.
    expect(row(state, "s").bounds).toBeNull();
    expect(row(state, "s").error).toContain("base value is 0");
    expect(state.totalCombinations).toBe(3);
    expect(sensitivityProblem(state)).toMatch(/^Conductor Spacing: the base value is 0/);
    expect(sensitivityProblem(state, () => "Conductor spacing")).toMatch(/^Conductor spacing: /);
  });

  it("seeds absolute values from the percentage when switching", () => {
    let state = run(
      oat(),
      { type: "TOGGLE_SENSITIVITY", key: "I_AC" },
      { type: "SET_SENSITIVITY_MODE", key: "I_AC", mode: "absolute" },
    );
    expect(row(state, "I_AC").low).toBe("900");
    expect(row(state, "I_AC").high).toBe("1100");
    expect(row(state, "I_AC").bounds).toEqual({ low: 900, high: 1100 });

    state = run(
      state,
      { type: "SET_SENSITIVITY_LOW", key: "I_AC", value: "500" },
      { type: "SET_SENSITIVITY_HIGH", key: "I_AC", value: "2000" },
    );
    expect(row(state, "I_AC").bounds).toEqual({ low: 500, high: 2000 });

    state = wizardReducer(state, { type: "SET_SENSITIVITY_HIGH", key: "I_AC", value: "400" });
    expect(row(state, "I_AC").bounds).toBeNull();
    expect(row(state, "I_AC").error).toContain("below the high");
    expect(state.totalCombinations).toBe(0);
  });

  it("keeps typed absolute values when switching modes back and forth", () => {
    const state = run(
      oat(),
      { type: "TOGGLE_SENSITIVITY", key: "I_AC" },
      { type: "SET_SENSITIVITY_MODE", key: "I_AC", mode: "absolute" },
      { type: "SET_SENSITIVITY_LOW", key: "I_AC", value: "600" },
      { type: "SET_SENSITIVITY_MODE", key: "I_AC", mode: "percent" },
      { type: "SET_SENSITIVITY_MODE", key: "I_AC", mode: "absolute" },
    );
    expect(row(state, "I_AC").low).toBe("600");
  });

  it("says what is missing before anything is ticked", () => {
    expect(sensitivityProblem(oat())).toBe("Tick at least one parameter to vary");
    const ready = wizardReducer(oat(), { type: "TOGGLE_SENSITIVITY", key: "I_AC" });
    expect(sensitivityProblem(ready)).toBeNull();
  });

  it("is not offered to a location batch", () => {
    let state = wizardReducer(oat(), { type: "SET_BATCH_MODE", mode: "location" });
    expect(state.design).toBe("every_combination");
    state = wizardReducer(state, { type: "SET_DESIGN", design: "one_at_a_time" });
    expect(state.design).toBe("every_combination");
  });

  it("leaves the DC configuration and other text parameters out", () => {
    const state = wizardReducer(createInitialState("dc_bipole", "cable"), {
      type: "INIT_SWEEP_ROWS",
      params: DC_CABLE_PARAMS.filter((p) => p.kind !== "toggle" && !p.choices?.some((c) => typeof c === "string")),
      baseValues: { I_DC: "1000" },
    });
    const keys = state.sensitivityRows.map((r) => r.key);
    expect(keys).toContain("I_DC");
    expect(keys).not.toContain("cable_config");
    // A blank optional geometry setting has no base to vary from.
    expect(state.sensitivityRows.find((r) => r.key === "pole_spacing")!.base).toBeNull();
  });
});

/* ── Location mode ────────────────────────────────────────────────────── */

describe("location mode", () => {
  const waypoints = [
    { lat: 54.0, lng: 3.0 },
    { lat: 55.0, lng: 4.0 },
  ];

  it("needs at least two waypoints before it counts anything", () => {
    const one = wizardReducer(initial(), { type: "SET_WAYPOINTS", waypoints: [waypoints[0]] });
    expect(one.totalCombinations).toBe(0);
  });

  it("counts points × dates", () => {
    const state = run(
      initial(),
      { type: "SET_WAYPOINTS", waypoints },
      { type: "SET_NUM_POINTS", numPoints: 20 },
      { type: "SET_START_DATE", date: "01/06/2025" },
    );
    expect(state.totalCombinations).toBe(20);
  });

  it("clamps the point count to the wizard's 1..500 range", () => {
    const tooMany = run(initial(), { type: "SET_WAYPOINTS", waypoints }, { type: "SET_NUM_POINTS", numPoints: 9999 });
    expect(tooMany.location.numPoints).toBe(500);
    const tooFew = run(initial(), { type: "SET_WAYPOINTS", waypoints }, { type: "SET_NUM_POINTS", numPoints: -3 });
    expect(tooFew.location.numPoints).toBe(1);
  });

  it("never drops below one month in monthly mode", () => {
    const state = wizardReducer(initial(), { type: "SET_NUM_MONTHS", months: 0 });
    expect(state.location.numMonths).toBe(1);
  });
});

describe("countDates", () => {
  const loc = (over: Partial<LocationState>): LocationState => ({
    waypoints: [],
    numPoints: 10,
    dateSweepMode: "single",
    startDate: "",
    endDate: "",
    numMonths: 1,
    ...over,
  });

  it("counts a single date", () => {
    expect(countDates(loc({ dateSweepMode: "single", startDate: "01/06/2025" }))).toBe(1);
    expect(countDates(loc({ dateSweepMode: "single", startDate: "" }))).toBe(0);
  });

  it("counts a daily range inclusively at both ends", () => {
    expect(
      countDates(loc({ dateSweepMode: "daily", startDate: "01/06/2025", endDate: "05/06/2025" })),
    ).toBe(5);
    // Same day at both ends is one date, not zero.
    expect(
      countDates(loc({ dateSweepMode: "daily", startDate: "01/06/2025", endDate: "01/06/2025" })),
    ).toBe(1);
  });

  it("refuses a backwards or malformed daily range", () => {
    expect(
      countDates(loc({ dateSweepMode: "daily", startDate: "05/06/2025", endDate: "01/06/2025" })),
    ).toBe(0);
    expect(
      countDates(loc({ dateSweepMode: "daily", startDate: "2025-06-01", endDate: "2025-06-05" })),
    ).toBe(0);
  });

  it("counts months, but only once a start date is set", () => {
    expect(countDates(loc({ dateSweepMode: "monthly", startDate: "01/06/2025", numMonths: 6 }))).toBe(6);
    expect(countDates(loc({ dateSweepMode: "monthly", startDate: "", numMonths: 6 }))).toBe(0);
  });
});

/* -- Date validation ---------------------------------------------------- */

describe("parseDDMMYYYY", () => {
  it("accepts a strict DD/MM/YYYY date", () => {
    const d = parseDDMMYYYY("01/06/2026");
    expect(d).not.toBeNull();
    expect(d!.getFullYear()).toBe(2026);
    expect(d!.getMonth()).toBe(5);
    expect(d!.getDate()).toBe(1);
  });

  it("rejects anything that is not exactly DD/MM/YYYY", () => {
    for (const bad of ["2026-06-01", "1/6/2026", "01/06/26", "01/06/20266", "", "tomorrow"]) {
      expect(parseDDMMYYYY(bad)).toBeNull();
    }
  });

  it("tolerates surrounding whitespace, like the backend's .strip()", () => {
    expect(parseDDMMYYYY("  01/06/2026 ")).not.toBeNull();
  });

  it("rejects a date that does not exist rather than rolling it over", () => {
    // `new Date(2026, 1, 31)` is 3 March; Python's date() raises. We refuse.
    expect(parseDDMMYYYY("31/02/2026")).toBeNull();
    expect(parseDDMMYYYY("32/01/2026")).toBeNull();
    expect(parseDDMMYYYY("01/13/2026")).toBeNull();
    // A real leap day still parses.
    expect(parseDDMMYYYY("29/02/2028")).not.toBeNull();
  });
});

describe("dateIsUsable", () => {
  it("accepts both ends of the WMM window", () => {
    expect(dateIsUsable(WMM_WINDOW.lowLabel)).toBe(true);
    expect(dateIsUsable(WMM_WINDOW.highLabel)).toBe(true);
  });

  it("refuses a date outside the window", () => {
    expect(dateIsUsable("31/12/2024")).toBe(false);
    expect(dateIsUsable("02/01/2030")).toBe(false);
  });
});

describe("validateDateSweep", () => {
  const loc = (over: Partial<LocationState>): LocationState => ({
    waypoints: [],
    numPoints: 10,
    dateSweepMode: "single",
    startDate: "",
    endDate: "",
    numMonths: 1,
    ...over,
  });

  it("asks for a date before anything is typed", () => {
    const msg = validateDateSweep(loc({}));
    expect(msg).toContain(DATE_FORMAT_HINT);
  });

  it("passes a good single date", () => {
    expect(validateDateSweep(loc({ startDate: "01/06/2026" }))).toBeNull();
  });

  it("names the format for a malformed date", () => {
    const msg = validateDateSweep(loc({ startDate: "2026-06-01" }));
    expect(msg).toContain("2026-06-01");
    expect(msg).toContain(DATE_FORMAT_HINT);
  });

  it("quotes the backend window for a date outside it", () => {
    const msg = validateDateSweep(loc({ startDate: "01/06/2031" }));
    expect(msg).toContain("1 date(s) cannot be used: 01/06/2031");
    expect(msg).toContain(wmmWindowHint());
    expect(msg).toContain(DATE_FORMAT_HINT);
  });

  describe("daily mode", () => {
    const daily = (startDate: string, endDate: string) =>
      validateDateSweep(loc({ dateSweepMode: "daily", startDate, endDate }));

    it("passes an in-window range", () => {
      expect(daily("01/06/2026", "10/06/2026")).toBeNull();
    });

    it("asks for the end date", () => {
      expect(daily("01/06/2026", "")).toContain("end date");
    });

    it("refuses an end before the start", () => {
      expect(daily("10/06/2026", "01/06/2026")).toBe(
        "The end date must not be before the start date.",
      );
    });

    it("allows a single-day range", () => {
      expect(daily("01/06/2026", "01/06/2026")).toBeNull();
    });

    it("reports both endpoints when both are outside the window", () => {
      const msg = daily("01/06/2024", "10/06/2031");
      expect(msg).toContain("2 date(s) cannot be used: 01/06/2024, 10/06/2031");
    });
  });

  describe("monthly mode", () => {
    const monthly = (startDate: string, numMonths: number) =>
      validateDateSweep(loc({ dateSweepMode: "monthly", startDate, numMonths }));

    it("passes when every month stays inside the window", () => {
      expect(monthly("01/06/2026", 6)).toBeNull();
    });

    it("catches a sweep that walks out of the window", () => {
      // 60 months from June 2026 lands in May 2031, past 01/01/2030.
      const msg = monthly("01/06/2026", 60);
      expect(msg).toContain("cannot be used");
      expect(msg).toContain("01/05/2031");
      expect(msg).toContain(wmmWindowHint());
    });

    it("counts the start month as month one", () => {
      // 01/01/2030 is the last day the model covers, so two months from
      // December 2029 is still fine; three months steps past it.
      expect(monthly("01/12/2029", 1)).toBeNull();
      expect(monthly("01/12/2029", 2)).toBeNull();
      expect(monthly("01/12/2029", 3)).toContain("01/02/2030");
    });

    it("clamps the day to the length of the target month", () => {
      // 31/01/2026 + 1 month is 28/02/2026, not an overflow into March.
      expect(monthly("31/01/2026", 2)).toBeNull();
    });
  });
});
