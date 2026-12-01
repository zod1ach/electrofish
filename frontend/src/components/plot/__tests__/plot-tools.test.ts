import { describe, expect, it } from "vitest";
import { keyAllowed, shortcutsFor, SHORTCUTS } from "../interaction";

describe("basic plot tools", () => {
  it("lists every shortcut with the full tools", () => {
    expect(shortcutsFor("full")).toEqual(SHORTCUTS);
  });

  it("leaves out Pan, Box zoom and Measure with the basic tools", () => {
    const keys = shortcutsFor("basic").flatMap((s) => s.keys);
    for (const hidden of ["H", "B", "M"]) expect(keys).not.toContain(hidden);
    for (const kept of ["P", "0", "C", "L", "?"]) expect(keys).toContain(kept);
  });

  it("ignores the hidden tools' keys", () => {
    for (const key of ["h", "H", "b", "B", "m", "M"]) {
      expect(keyAllowed(key, "basic", false)).toBe(false);
      expect(keyAllowed(key, "full", false)).toBe(true);
    }
    expect(keyAllowed("p", "basic", false)).toBe(true);
    expect(keyAllowed("+", "basic", false)).toBe(true);
    expect(keyAllowed("L", "basic", false)).toBe(true);
    expect(keyAllowed("L", "basic", true)).toBe(false);
    expect(keyAllowed("L", "full", true)).toBe(true);
  });
});
