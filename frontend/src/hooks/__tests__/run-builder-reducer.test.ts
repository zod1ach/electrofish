/**
 * Unit tests for the Run Builder's pure half (`hooks/use-run-builder.ts`):
 * the reducer and `buildCreateInput`. No React rendering — only the exported
 * pure functions are exercised.
 */

import { describe, expect, it } from "vitest";

import {
  buildCreateInput,
  createInitialRunBuilderState,
  runBuilderReducer,
  validate,
  type RunBuilderState,
} from "@/hooks/use-run-builder";
import { defaultOptions, getAnalysis } from "@/lib/analyses";
import { buildFileSnapshot } from "@/lib/run-snapshot";
import type { ProjectFile } from "@/types/project-files";
import type { Run } from "@/types/runs";

const FILE: ProjectFile = {
  id: "file-1",
  project_id: "proj-1",
  category: "cable",
  sub_type: "hvac",
  name: "Cable HVAC #1",
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-01T00:00:00Z",
};

const ANALYSIS = "hvac-cross-section";
const prefix = () => `Cable HVAC #1: ${getAnalysis(ANALYSIS)!.label} `;

function storedRun(name: string): Run {
  return {
    id: "run-1",
    project_id: "proj-1",
    name,
    status: "done",
    input_kind: "file",
    input_id: FILE.id,
    input_label: FILE.name,
    analysis: ANALYSIS,
    options: { grid: 200 },
    input_snapshot: buildFileSnapshot(FILE, { params: { I_AC: "1000" } }),
    secondary_snapshot: null,
    plots: null,
  } as unknown as Run;
}

describe("Re-run from review mode", () => {
  it("takes the next number in the series instead of repeating the reviewed name", () => {
    const reviewed = `${prefix()}1`;
    let state = createInitialRunBuilderState({
      existingRunNames: [reviewed, `${prefix()}2`, `${prefix()}3`],
    });
    state = runBuilderReducer(state, {
      type: "LOAD_REVIEW",
      run: storedRun(reviewed),
      input: { kind: "file", file: FILE },
    });

    // The review form still shows the stored run's own name…
    expect(state.mode).toBe("review");
    expect(state.name).toBe(reviewed);

    // …but the run it creates is a new member of the series.
    expect(buildCreateInput(state)?.name).toBe(`${prefix()}4`);
  });

  it("keeps a typed name in edit mode", () => {
    let state = createInitialRunBuilderState({ existingRunNames: [`${prefix()}1`] });
    state = runBuilderReducer(state, {
      type: "LOAD_REVIEW",
      run: storedRun(`${prefix()}1`),
      input: { kind: "file", file: FILE },
    });
    state = runBuilderReducer(state, { type: "EDIT_AS_NEW" });
    state = runBuilderReducer(state, { type: "SET_NAME", name: "  Survey baseline  " });
    expect(buildCreateInput(state)?.name).toBe("Survey baseline");
  });
});

describe("Installation stretches", () => {
  const routeState = (segments: string): RunBuilderState => {
    const def = getAnalysis("dc-route-profile")!;
    const cable: ProjectFile = { ...FILE, sub_type: "dc_bipole" };
    const line: ProjectFile = { ...FILE, id: "line-1", category: "wmm", sub_type: "line" };
    return {
      ...createInitialRunBuilderState({ existingRunNames: [] }),
      input: { kind: "file", file: cable },
      analysisId: def.id,
      secondarySnapshot: buildFileSnapshot(line, { params: {} }),
      options: { ...defaultOptions(def), cover_segments: segments },
      name: "Route",
    };
  };

  it("blocks a run while a stretch is incomplete, naming the row", () => {
    expect(validate(routeState("0, 5, buried, 1\n7, , surface"))).toEqual([
      "Installation along the route, row 2: give the stretch's start and end in km",
    ]);
  });

  it("accepts complete stretches and none at all", () => {
    expect(validate(routeState("0, 5, buried, 1\n7, 9, surface"))).toEqual([]);
    expect(validate(routeState(""))).toEqual([]);
  });
});
