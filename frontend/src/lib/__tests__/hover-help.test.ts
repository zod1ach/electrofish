import { describe, expect, it } from "vitest";
import { TIP_EDGE, TIP_GAP, tipContent, tipPosition } from "../hover-help";
import { TOUR_STEPS, availableSteps } from "../tour";
import { TASK_GROUPS, TASKS } from "../i-want-to";
import { phraseCase } from "../text-case";

describe("what a tip says", () => {
  it("shows the explanation, named by the title when there is one", () => {
    expect(tipContent({ tip: "Zoom in on the plot", title: "Zoom in", text: "" })).toEqual({
      heading: "Zoom in",
      body: "Zoom in on the plot",
    });
  });

  it("names an icon-only control by its accessible name", () => {
    expect(tipContent({ tip: "Units for field values", ariaLabel: "Preferences", text: "" })).toEqual({
      heading: "Preferences",
      body: "Units for field values",
    });
  });

  it("gives a labelled control no heading, and a cut-off one its full name", () => {
    expect(tipContent({ tip: "Start the calculation", text: "Run" })).toEqual({ body: "Start the calculation" });
    expect(tipContent({ tip: "Open the run", text: "DC bipole: Area…", truncated: true })).toEqual({
      heading: "DC bipole: Area…",
      body: "Open the run",
    });
  });

  it("shows a plain title, but not one that repeats a label already in full view", () => {
    expect(tipContent({ title: "Set up a new analysis run", text: "New run" })).toEqual({ body: "Set up a new analysis run" });
    expect(tipContent({ title: "Route explorer", text: "Route explorer" })).toBeNull();
    expect(tipContent({ title: "North Sea route", text: "North Sea route", truncated: true })).toEqual({ body: "North Sea route" });
    expect(tipContent({ text: "Run" })).toBeNull();
  });

  it("splits the keys into key caps", () => {
    expect(tipContent({ tip: "Filter the files", keys: "Ctrl  K", text: "" })?.keys).toEqual(["Ctrl", "K"]);
  });
});

describe("where a tip goes", () => {
  const viewport = { width: 1000, height: 600 };
  const bubble = { width: 200, height: 60 };

  it("sits below the control, centred on it", () => {
    const at = tipPosition({ left: 400, top: 100, width: 100, height: 30 }, bubble, viewport);
    expect(at).toEqual({ left: 350, top: 130 + TIP_GAP, side: "below" });
  });

  it("goes above when there is no room below", () => {
    const at = tipPosition({ left: 400, top: 560, width: 100, height: 30 }, bubble, viewport);
    expect(at.side).toBe("above");
    expect(at.top).toBe(560 - TIP_GAP - bubble.height);
  });

  it("stays inside the window at either edge", () => {
    expect(tipPosition({ left: 0, top: 100, width: 20, height: 20 }, bubble, viewport).left).toBe(TIP_EDGE);
    expect(tipPosition({ left: 990, top: 100, width: 10, height: 20 }, bubble, viewport).left).toBe(
      viewport.width - bubble.width - TIP_EDGE,
    );
  });
});

describe("the tour and I want to…", () => {
  it("leaves out steps whose part of the screen is not showing", () => {
    const steps = availableSteps(TOUR_STEPS, (anchor) => anchor === "help");
    expect(steps[0].anchor).toBeUndefined();
    expect(steps.map((s) => s.anchor ?? "")).toEqual(["", "help"]);
  });

  it("points only at named parts of the screen once each", () => {
    const anchors = TOUR_STEPS.map((s) => s.anchor).filter(Boolean);
    expect(new Set(anchors).size).toBe(anchors.length);
  });

  it("has a unique id and a manual section for every task", () => {
    expect(new Set(TASKS.map((t) => t.id)).size).toBe(TASKS.length);
    for (const t of TASKS) {
      expect(t.manual).toMatch(/^[a-z-]+$/);
      expect(t.steps.length).toBeGreaterThan(0);
    }
  });

  it("writes every text as the app does: capitals, no dots or plus signs between phrases", () => {
    const texts = [
      ...TOUR_STEPS.flatMap((s) => [s.title, s.body]),
      ...TASK_GROUPS,
      ...TASKS.flatMap((t) => [t.want, t.summary, t.outcome, ...t.steps.map((s) => s.text)]),
    ];
    for (const text of texts) {
      expect(text, text).toBe(phraseCase(text));
      expect(text, text).not.toMatch(/·/);
      expect(text, text).not.toMatch(/(^|\s)\+(\s|$)/);
      expect(text, text).not.toMatch(/;\s[a-z]/);
    }
  });

  it("opens no task text with a number", () => {
    for (const t of TASKS) {
      for (const text of [t.want, t.summary, t.outcome, ...t.steps.map((s) => s.text)]) {
        expect(text, text).not.toMatch(/^\d/);
      }
    }
  });
});
