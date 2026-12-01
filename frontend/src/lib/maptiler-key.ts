/**
 * Maptiler API key source.
 *
 * In a packaged demo build, no key is embedded — the user supplies their own
 * (free) Maptiler key via the Map Settings dialog. The key is stored in
 * localStorage and read by every map component on mount.
 *
 * For developers, VITE_MAPTILER_KEY in frontend/.env is honoured as a
 * fallback so local Vite dev works without manual setup.
 */

const STORAGE_KEY = "em_maptiler_key";

export function getMaptilerKey(): string {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && stored.trim()) return stored.trim();
  } catch {
    /* private mode / disabled storage */
  }
  const envKey = import.meta.env.VITE_MAPTILER_KEY;
  return typeof envKey === "string" ? envKey : "";
}

export function setMaptilerKey(key: string): void {
  try {
    if (key.trim()) {
      localStorage.setItem(STORAGE_KEY, key.trim());
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    /* swallow — UI will surface this */
  }
}

export function hasMaptilerKey(): boolean {
  return getMaptilerKey().length > 0;
}

/**
 * A sentence for the user when a map fails to load, or null when the error
 * is not worth interrupting for.
 *
 * MapLibre reports a rejected key as an AJAX error with status 401/403 on a
 * Maptiler URL; an offline machine as a failed fetch. Without this the map
 * just stays empty, which looks exactly like a layout bug. `beforeLoad` is
 * true until the style has loaded: then any failure means no basemap at all,
 * whereas afterwards a single missing tile is not worth a message.
 */
export function mapLoadProblem(error: unknown, beforeLoad: boolean): string | null {
  const e = (error ?? {}) as { status?: number; url?: string; message?: string };
  const url = typeof e.url === "string" ? e.url : "";
  if ((e.status === 401 || e.status === 403) && (!url || url.includes("maptiler.com"))) {
    return "Maptiler did not accept this map key. Check it was pasted in full, or create a new one.";
  }
  if (!beforeLoad) return null;
  return "The basemap could not load. Maps need an internet connection to Maptiler.";
}

/** The Maptiler basemaps the app offers. */
export type MaptilerStyle = "dark" | "terrain" | "satellite";

const MAPTILER_STYLE_IDS: Record<MaptilerStyle, string> = {
  dark: "dataviz-dark",
  terrain: "outdoor-v2",
  satellite: "hybrid",
};

/** The style URL of a Maptiler basemap for a key. */
export function maptilerStyleUrl(style: MaptilerStyle, key: string): string {
  return `https://api.maptiler.com/maps/${MAPTILER_STYLE_IDS[style]}/style.json?key=${encodeURIComponent(key)}`;
}

/** The credit an image made from a Maptiler basemap must carry. */
export const MAPTILER_ATTRIBUTION = "© MapTiler © OpenStreetMap contributors";
