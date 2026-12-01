/**
 * "I want to…": the jobs a user comes to the app to do, each as complete
 * steps from wherever they are. The help dialog lists them by group and
 * searches them; the user manual carries the same list, generated from the
 * same data (`i-want-to.json`, read by `tools/manual/build-i-want-to.mjs`).
 *
 * A step may point at part of the screen (`anchor`, a `data-tour` name),
 * which the dialog lights up with "Show me" when that part is showing.
 * `manual` names the section of the user manual that covers the job in full.
 */

import catalogue from "./i-want-to.json";

export type TaskMode = "basic" | "advanced";

export interface TaskStep {
  text: string;
  /** The `data-tour` name of the part of the screen the step uses. */
  anchor?: string;
  /** The step uses something shown in Advanced only. */
  advanced?: true;
}

export interface WantTask {
  id: string;
  /** Completes "I want to…", written as a phrase of its own. */
  want: string;
  group: string;
  /** Other words a user might search with. */
  keywords: string[];
  /** The lowest mode in which the job can be done. */
  mode: TaskMode;
  /** What it is for, in a sentence or two. */
  summary: string;
  /** What you have at the end. */
  outcome: string;
  steps: TaskStep[];
  /** Section id in the user manual. */
  manual: string;
  /** Ids of tasks worth doing next. */
  related?: string[];
}

/** The groups, in the order they are listed. */
export const TASK_GROUPS: readonly string[] = catalogue.groups;

export const TASKS: readonly WantTask[] = catalogue.tasks as WantTask[];

/** The first step of every task that needs Advanced. */
export const SWITCH_STEP: TaskStep = {
  text: "Switch to Advanced with the Basic | Advanced switch in the top bar.",
  anchor: "mode",
};

/** The `data-tour` names a step may point at. */
export const KNOWN_ANCHORS: readonly string[] = [
  "sidebar",
  "filter",
  "add-cable",
  "add-wmm",
  "file-row",
  "runs",
  "new-run",
  "summary",
  "project-menu",
  "preferences",
  "help",
  "mode",
  "run-input",
  "run-analysis",
  "run-options",
  "run-button",
  "run-tabs",
  "plot-toolbar",
  "plot-actions",
  "report",
];

export function taskById(id: string, tasks: readonly WantTask[] = TASKS): WantTask | undefined {
  return tasks.find((t) => t.id === id);
}

/** True when the task can be done in the current mode. */
export function taskAvailable(task: WantTask, advanced: boolean): boolean {
  return advanced || task.mode === "basic";
}

/** The tasks under each group, groups in order, empty groups left out. */
export function tasksByGroup(
  tasks: readonly WantTask[] = TASKS,
  groups: readonly string[] = TASK_GROUPS,
): { group: string; tasks: WantTask[] }[] {
  const known = new Set(groups);
  const order = [...groups, ...tasks.map((t) => t.group).filter((g) => !known.has(g))];
  return [...new Set(order)]
    .map((group) => ({ group, tasks: tasks.filter((t) => t.group === group) }))
    .filter((g) => g.tasks.length > 0);
}

/** Lower case, accents and punctuation set aside, for matching. */
function normalise(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}|]+/gu, " ")
    .trim();
}

function words(text: string): string[] {
  return normalise(text).split(" ").filter(Boolean);
}

/** True when `word` starts one of the words in `haystack`. */
function hasWord(haystack: string[], word: string): boolean {
  return haystack.some((w) => w.startsWith(word));
}

/**
 * The tasks matching a query, best first. Every word of the query must be
 * found (as the start of a word) in the task's phrase, its keywords or its
 * summary, in any order. A word found in the phrase counts most, then in the
 * keywords, then in the summary; ties keep the catalogue's order. A blank
 * query matches every task, in order.
 */
export function searchTasks(query: string, tasks: readonly WantTask[] = TASKS): WantTask[] {
  const terms = words(query);
  if (terms.length === 0) return [...tasks];
  const scored: { task: WantTask; score: number; index: number }[] = [];
  tasks.forEach((task, index) => {
    const want = words(task.want);
    const keys = words(task.keywords.join(" "));
    const summary = words(task.summary);
    let score = 0;
    for (const term of terms) {
      if (hasWord(want, term)) score += 100;
      else if (hasWord(keys, term)) score += 10;
      else if (hasWord(summary, term)) score += 1;
      else return;
    }
    scored.push({ task, score, index });
  });
  return scored.sort((a, b) => b.score - a.score || a.index - b.index).map((s) => s.task);
}
