/**
 * Removing a MapLibre map while its style is still loading makes MapLibre
 * throw later, asynchronously, when the style arrives ("Cannot read
 * properties of undefined (reading 'projection')"). A view switched away
 * from quickly does exactly that, so a map whose style has not loaded yet is
 * removed once it has (or has failed), and at the latest after `waitMs`.
 */

/** The part of a MapLibre map this needs. */
export interface RemovableMap {
  remove(): void;
  isStyleLoaded(): boolean | void;
  once(type: "style.load" | "error", listener: () => void): unknown;
}

export function removeMapWhenSafe(map: RemovableMap, waitMs = 10_000): void {
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    try {
      map.remove();
    } catch {
      /* already gone */
    }
  };
  if (map.isStyleLoaded()) {
    remove();
    return;
  }
  map.once("style.load", remove);
  map.once("error", remove);
  setTimeout(remove, waitMs);
}
