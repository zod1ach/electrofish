/**
 * Width of an element, kept current with a `ResizeObserver`.
 *
 * Layout decisions in the plot UI are made on the *container*, not the
 * viewport: the sidebar is resizable, so the same
 * window can leave the Plots tab 800 or 1300 px wide.
 *
 * Returns a callback ref rather than taking a ref object, so an element that
 * mounts later (a grid that only appears once there is something in it) is
 * still observed.
 */

import { useCallback, useEffect, useState } from "react";

export function useElementWidth<T extends HTMLElement = HTMLDivElement>(): [
  (el: T | null) => void,
  number,
] {
  const [el, setEl] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  const ref = useCallback((node: T | null) => setEl(node), []);

  useEffect(() => {
    if (!el) return;
    const obs = new ResizeObserver((entries) => {
      for (const e of entries) setWidth(Math.round(e.contentRect.width));
    });
    obs.observe(el);
    setWidth(Math.round(el.getBoundingClientRect().width));
    return () => obs.disconnect();
  }, [el]);

  return [ref, width];
}

/** Plots tab grid: two columns from 1100 px of available width. */
export const TWO_COLUMN_MIN = 1100;

export function plotGridColumns(width: number): number {
  return width >= TWO_COLUMN_MIN ? 2 : 1;
}

/** Gap between gallery cards (Tailwind `gap-4`). */
export const GALLERY_GAP = 16;
/** A card's header, view bar and readout strip around the plot surface (px). */
const CARD_CHROME = 60 + 36 + 32;

/**
 * Height of every card in a plot gallery. All cards share it, so a row lines
 * up whatever its cards hold — a map beside a line plot, a plot with a legend
 * beside one without; the plot surface takes what the card's other parts
 * leave. Wide enough for a map's frame to be square in a two-column gallery.
 */
export function galleryCardHeight(gridWidth: number, columns: number): number {
  if (!(gridWidth > 0)) return 0;
  const column = (gridWidth - GALLERY_GAP * (columns - 1)) / columns;
  const surface = columns > 1 ? column * 0.72 : column * 0.56;
  const cap = columns > 1 ? 520 : 560;
  return Math.round(CARD_CHROME + Math.min(cap, Math.max(300, surface)));
}
