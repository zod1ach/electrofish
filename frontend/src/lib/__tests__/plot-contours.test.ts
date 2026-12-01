/**
 * The remembered contour choice per stored plot: localStorage under one key,
 * newest entries kept, levels in stored units.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_SAVED,
  levelsFromStored,
  levelsToStored,
  loadPlotContours,
  plotContoursKey,
  savePlotContours,
} from "../plot-contours";

function fakeStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, String(v)),
    removeItem: (k: string) => void items.delete(k),
  };
}

let storage: ReturnType<typeof fakeStorage>;

beforeEach(() => {
  storage = fakeStorage();
  vi.stubGlobal("localStorage", storage);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("plot contour store", () => {
  it("saves and loads a choice under one storage key", () => {
    const key = plotContoursKey("run1", "b_map");
    expect(key).toBe("run1:b_map");
    expect(loadPlotContours(key)).toBeNull();
    savePlotContours(key, { levels: [1, 10], labels: true });
    expect(loadPlotContours(key)).toEqual({ levels: [1, 10], labels: true });
    expect(JSON.parse(storage.items.get("em_plot_contours")!)).toEqual({ "run1:b_map": { levels: [1, 10], labels: true } });
  });

  it("forgets a plot set back to automatic without labels", () => {
    savePlotContours("r:a", { levels: [1], labels: false });
    savePlotContours("r:a", { levels: null, labels: false });
    expect(loadPlotContours("r:a")).toBeNull();
    expect(storage.items.has("em_plot_contours")).toBe(false);
    // Labels alone are worth remembering.
    savePlotContours("r:a", { levels: null, labels: true });
    expect(loadPlotContours("r:a")).toEqual({ levels: null, labels: true });
  });

  it("keeps the newest entries only", () => {
    for (let i = 0; i < MAX_SAVED + 5; i++) savePlotContours(`r:${i}`, { levels: [i], labels: false });
    expect(loadPlotContours("r:0")).toBeNull();
    expect(loadPlotContours("r:4")).toBeNull();
    expect(loadPlotContours("r:5")).toEqual({ levels: [5], labels: false });
    // Saving again makes an entry the newest.
    savePlotContours("r:5", { levels: [5], labels: true });
    savePlotContours("r:new", { levels: [1], labels: false });
    expect(loadPlotContours("r:5")).not.toBeNull();
    expect(loadPlotContours("r:6")).toBeNull();
    expect(Object.keys(JSON.parse(storage.items.get("em_plot_contours")!))).toHaveLength(MAX_SAVED);
  });

  it("ignores damaged storage", () => {
    storage.items.set("em_plot_contours", "{not json");
    expect(loadPlotContours("r:a")).toBeNull();
    storage.items.set("em_plot_contours", JSON.stringify({ "r:a": { levels: ["x"], labels: true } }));
    expect(loadPlotContours("r:a")).toBeNull();
  });

  it("keeps levels in stored units, so a unit change does not move them", () => {
    // Displayed in mG (10 per µT): typed 5 and 50 mG are stored as 0.5 and 5 µT.
    const stored = levelsToStored([5, 50], 10);
    expect(stored).toEqual([0.5, 5]);
    savePlotContours("r:a", { levels: stored, labels: false });
    const saved = loadPlotContours("r:a")!;
    // Shown again in mG, then in nT (1000 per µT).
    expect(levelsFromStored(saved.levels, 10)).toEqual([5, 50]);
    expect(levelsFromStored(saved.levels, 1000)).toEqual([500, 5000]);
    expect(levelsToStored([0.3], 3)).toEqual([0.1]);
    expect(levelsToStored(null, 10)).toBeNull();
    expect(levelsFromStored([2], NaN)).toEqual([2]);
  });
});
