/**
 * Unit tests for `lib/sweep-utils.ts`.
 *
 * These four functions decide how many files a batch generates. The backend
 * caps a batch at 500 files, and the wizard's traffic-light counter is the
 * only warning a user gets before committing, so an off-by-one here is a user
 * staring at a rejected batch with no idea why. Inclusive endpoints and the
 * floating-point step behaviour are pinned down explicitly.
 */

import { describe, expect, it } from "vitest";

import {
  cartesianProduct,
  countCombinations,
  estimateSizeBytes,
  formatBytes,
  generateValues,
} from "@/lib/sweep-utils";

describe("generateValues", () => {
  it("includes both endpoints when the step divides the range", () => {
    expect(generateValues(0, 1, 0.25)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(generateValues(1, 5, 1)).toEqual([1, 2, 3, 4, 5]);
    expect(generateValues(-2, 2, 1)).toEqual([-2, -1, 0, 1, 2]);
  });

  it("stops before the max when the step does not divide the range", () => {
    // 1.2 would overshoot, so the run ends at 0.9 — the max is not forced in.
    expect(generateValues(0, 1, 0.3)).toEqual([0, 0.3, 0.6, 0.9]);
  });

  it("survives floating-point accumulation", () => {
    // 0.1 + 0.2 is 0.30000000000000004 in IEEE754; the function rounds to the
    // step's own precision so the values stay presentable and comparable.
    expect(generateValues(0.1, 0.5, 0.1)).toEqual([0.1, 0.2, 0.3, 0.4, 0.5]);
    expect(generateValues(0, 0.3, 0.1)).toEqual([0, 0.1, 0.2, 0.3]);
  });

  it("returns a single value when min equals max", () => {
    expect(generateValues(5, 5, 1)).toEqual([5]);
    expect(generateValues(5, 5, 0.001)).toEqual([5]);
  });

  it("returns nothing for an impossible range or step", () => {
    expect(generateValues(10, 1, 1)).toEqual([]);
    expect(generateValues(0, 1, 0)).toEqual([]);
    expect(generateValues(0, 1, -0.5)).toEqual([]);
  });

  it("handles the realistic sweep the wizard offers", () => {
    // Current 500 A to 1500 A in 100 A steps — 11 runs, both ends inclusive.
    const values = generateValues(500, 1500, 100);
    expect(values).toHaveLength(11);
    expect(values[0]).toBe(500);
    expect(values[values.length - 1]).toBe(1500);
  });
});

describe("cartesianProduct", () => {
  it("produces every combination, in odometer order", () => {
    expect(cartesianProduct([[1, 2], [3, 4]])).toEqual([
      [1, 3],
      [1, 4],
      [2, 3],
      [2, 4],
    ]);
  });

  it("has a size equal to the product of the input lengths", () => {
    const sets = [[1, 2, 3], [4, 5], [6, 7, 8, 9]];
    const product = cartesianProduct(sets);
    expect(product).toHaveLength(3 * 2 * 4);
    expect(product).toHaveLength(countCombinations(sets));
    // Every row has one value per axis.
    expect(product.every((row) => row.length === sets.length)).toBe(true);
    // No duplicates.
    expect(new Set(product.map((row) => row.join(","))).size).toBe(24);
  });

  it("returns one empty combination for no axes", () => {
    expect(cartesianProduct([])).toEqual([[]]);
  });

  it("returns nothing when any axis is empty", () => {
    expect(cartesianProduct([[1, 2], []])).toEqual([]);
    expect(cartesianProduct([[], [1, 2]])).toEqual([]);
  });

  it("works on a single axis", () => {
    expect(cartesianProduct([[1, 2, 3]])).toEqual([[1], [2], [3]]);
  });
});

describe("countCombinations", () => {
  it("multiplies the set sizes", () => {
    expect(countCombinations([[1, 2], [3, 4, 5]])).toBe(6);
    expect(countCombinations([[1, 2, 3, 4, 5]])).toBe(5);
  });

  it("is 1 when nothing is being swept — the single base run", () => {
    expect(countCombinations([])).toBe(1);
  });

  it("is 0 when an axis has no values, so the wizard cannot offer a batch", () => {
    expect(countCombinations([[1, 2], []])).toBe(0);
  });

  it("agrees with the materialised product at the batch cap boundary", () => {
    const sets = [generateValues(1, 10, 1), generateValues(1, 50, 1)];
    expect(countCombinations(sets)).toBe(500);
    expect(cartesianProduct(sets)).toHaveLength(500);
  });
});

describe("estimateSizeBytes and formatBytes", () => {
  it("scales linearly with the run count", () => {
    expect(estimateSizeBytes(10, 10_000)).toBe(100_000);
    expect(estimateSizeBytes(0, 10_000)).toBe(0);
    expect(estimateSizeBytes(-5, 10_000)).toBe(0);
  });

  it("formats bytes at each magnitude", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(1024 * 1024)).toBe("1.0 MB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});
