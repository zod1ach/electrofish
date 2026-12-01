import { describe, expect, it } from "vitest";
import manualHtml from "../../../public/manual/index.html?raw";
import catalogue from "../i-want-to.json";
import {
  KNOWN_ANCHORS,
  SWITCH_STEP,
  TASK_GROUPS,
  TASKS,
  searchTasks,
  taskAvailable,
  taskById,
  tasksByGroup,
  type WantTask,
} from "../i-want-to";
import { currentBlock, renderIWantTo } from "../../../../tools/manual/build-i-want-to.mjs";

/** Manual sections being written alongside this release, not yet in the page. */
const MANUAL_IDS_TO_COME = ["map-figures", "updates"];

const manualIds = new Set([...manualHtml.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));

describe("the I want to… catalogue", () => {
  it("gives every task a unique id", () => {
    expect(new Set(TASKS.map((t) => t.id)).size).toBe(TASKS.length);
  });

  it("files every task under a known group, and leaves no group empty", () => {
    for (const t of TASKS) expect(TASK_GROUPS, t.id).toContain(t.group);
    for (const g of TASK_GROUPS) expect(TASKS.some((t) => t.group === g), g).toBe(true);
  });

  it("points every task at a section of the manual", () => {
    for (const t of TASKS) {
      expect(manualIds.has(t.manual) || MANUAL_IDS_TO_COME.includes(t.manual), `${t.id}: ${t.manual}`).toBe(true);
    }
  });

  it("points steps only at named parts of the screen", () => {
    for (const t of TASKS) {
      for (const s of t.steps) if (s.anchor) expect(KNOWN_ANCHORS, `${t.id}: ${s.anchor}`).toContain(s.anchor);
    }
  });

  it("starts every Advanced task with the switch, and no Basic one", () => {
    for (const t of TASKS) {
      if (t.mode === "advanced") expect(t.steps[0], t.id).toEqual(SWITCH_STEP);
      else expect(t.steps.some((s) => s.text === SWITCH_STEP.text), t.id).toBe(false);
      expect(["basic", "advanced"]).toContain(t.mode);
    }
  });

  it("gives every task complete steps, keywords and related tasks that exist", () => {
    for (const t of TASKS) {
      expect(t.steps.length, t.id).toBeGreaterThanOrEqual(3);
      expect(t.steps.length, t.id).toBeLessThanOrEqual(8);
      expect(t.keywords.length, t.id).toBeGreaterThan(0);
      for (const id of t.related ?? []) {
        expect(taskById(id), `${t.id} → ${id}`).toBeDefined();
        expect(id, t.id).not.toBe(t.id);
      }
    }
  });

  it("lists the tasks by group, in the groups' order", () => {
    const grouped = tasksByGroup();
    expect(grouped.map((g) => g.group)).toEqual([...TASK_GROUPS]);
    expect(grouped.flatMap((g) => g.tasks).length).toBe(TASKS.length);
    expect(grouped[0].tasks[0].id).toBe("learn-way-round");
  });

  it("offers an Advanced task only in Advanced", () => {
    const basic = taskById("ac-field") as WantTask;
    const advanced = taskById("contours") as WantTask;
    expect(taskAvailable(basic, false)).toBe(true);
    expect(taskAvailable(advanced, false)).toBe(false);
    expect(taskAvailable(advanced, true)).toBe(true);
  });
});

describe("searching what you want to do", () => {
  const task = (id: string, want: string, keywords: string[], summary: string): WantTask => ({
    id,
    want,
    group: "Test",
    keywords,
    mode: "basic",
    summary,
    outcome: "Done.",
    steps: [{ text: "Do it." }],
    manual: "start",
  });
  const list = [
    task("by-summary", "Write a report", ["pdf"], "Includes the contour levels used."),
    task("by-keyword", "Change the colours", ["contour", "palette"], "Colours of a map."),
    task("by-want", "Set my own contour levels", ["isoline"], "Lines at your levels."),
  ];

  it("ranks a match in the phrase above the keywords, and the keywords above the summary", () => {
    expect(searchTasks("contour", list).map((t) => t.id)).toEqual(["by-want", "by-keyword", "by-summary"]);
  });

  it("needs every word, in any order and any case", () => {
    expect(searchTasks("LEVELS contour", list).map((t) => t.id)).toEqual(["by-want", "by-summary"]);
    expect(searchTasks("contour banana", list)).toEqual([]);
  });

  it("matches the start of a word, so a part-typed word finds it", () => {
    expect(searchTasks("pal", list).map((t) => t.id)).toEqual(["by-keyword"]);
    expect(searchTasks("our", list)).toEqual([]);
  });

  it("returns every task, in order, for a blank query", () => {
    expect(searchTasks("  ", list)).toEqual(list);
  });

  it("finds the real tasks people ask for", () => {
    expect(searchTasks("contour levels")[0].id).toBe("contours");
    expect(searchTasks("bury")[0].id).toBe("burial");
    expect(searchTasks("millimetres")[0].id).toBe("units-input");
    expect(searchTasks("tornado")[0].id).toBe("sensitivity");
    expect(searchTasks("pdf")[0].id).toBe("report");
  });
});

describe("the manual's I want to… chapter", () => {
  it("is the catalogue as it is now. Run node tools/manual/build-i-want-to.mjs when this fails", () => {
    expect(currentBlock(manualHtml)).toBe(renderIWantTo(catalogue));
  });

  it("has a block for every task", () => {
    for (const t of TASKS) expect(manualIds.has(`want-${t.id}`), t.id).toBe(true);
    expect(manualIds.has("i-want-to")).toBe(true);
  });
});
