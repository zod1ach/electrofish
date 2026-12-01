import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * tailwind-merge only knows Tailwind's stock font sizes. Without this, the
 * design system's named sizes (`text-body`, `text-label`, …, see
 * tailwind.config.js) look like text *colours* to it, so
 * `cn("text-body", "text-ink-2")` would silently drop the size.
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [{ text: ["meta", "label", "body", "heading", "title", "readout"] }],
      shadow: [{ shadow: ["pop"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
