import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeMapWhenSafe, type RemovableMap } from "../map-teardown";

function fakeMap(styleLoaded: boolean) {
  const listeners: Record<string, (() => void)[]> = {};
  const map = {
    removed: 0,
    remove() {
      this.removed += 1;
    },
    isStyleLoaded: () => styleLoaded,
    once(type: string, listener: () => void) {
      (listeners[type] ??= []).push(listener);
    },
    fire(type: string) {
      for (const l of listeners[type] ?? []) l();
    },
  };
  return map as typeof map & RemovableMap;
}

describe("removeMapWhenSafe", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("removes a map whose style has loaded at once", () => {
    const map = fakeMap(true);
    removeMapWhenSafe(map);
    expect(map.removed).toBe(1);
  });

  it("waits for a loading style to arrive, then removes the map once", () => {
    const map = fakeMap(false);
    removeMapWhenSafe(map, 5000);
    expect(map.removed).toBe(0);
    map.fire("style.load");
    expect(map.removed).toBe(1);
    map.fire("error");
    vi.advanceTimersByTime(5000);
    expect(map.removed).toBe(1);
  });

  it("removes it after the wait when the style never arrives", () => {
    const map = fakeMap(false);
    removeMapWhenSafe(map, 5000);
    vi.advanceTimersByTime(5000);
    expect(map.removed).toBe(1);
  });
});
