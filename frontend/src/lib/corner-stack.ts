/**
 * Cards fixed in the bottom-right corner (the welcome card, the update card)
 * stack instead of covering each other: a card reports its height here, and
 * a card meant to sit above it reads that height.
 */
import { useSyncExternalStore } from "react";

const heights = new Map<string, number>();
const listeners = new Set<() => void>();

/** Records a corner card's height in pixels; 0 when it is not showing. */
export function setCornerHeight(key: string, px: number): void {
  const value = Number.isFinite(px) && px > 0 ? Math.round(px) : 0;
  if ((heights.get(key) ?? 0) === value) return;
  if (value) heights.set(key, value);
  else heights.delete(key);
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The height of the corner card `key`, or 0 when it is not showing. */
export function useCornerHeight(key: string): number {
  return useSyncExternalStore(
    subscribe,
    () => heights.get(key) ?? 0,
    () => 0,
  );
}
