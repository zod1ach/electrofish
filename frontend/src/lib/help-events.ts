/**
 * Opening the help from anywhere: the Help menu in the top bar holds
 * "I want to…", the tour, the glossary and the manual, and other screens
 * (an empty project, the first visit) ask it to open one of them.
 * "workflows" is the older name of "i-want-to" and opens the same dialog.
 */

export type HelpTopic = "tour" | "i-want-to" | "workflows" | "glossary" | "manual";

const EVENT = "em-help";

export function openHelp(topic: HelpTopic): void {
  window.dispatchEvent(new CustomEvent<HelpTopic>(EVENT, { detail: topic }));
}

/** Calls `fn` with each topic asked for. Returns the unsubscribe. */
export function onHelp(fn: (topic: HelpTopic) => void): () => void {
  const listener = (e: Event) => fn((e as CustomEvent<HelpTopic>).detail);
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}

/** Where the user manual is served, next to the app. */
export const MANUAL_URL = "/manual/index.html";

export function openManual(section?: string): void {
  window.open(section ? `${MANUAL_URL}#${section}` : MANUAL_URL, "em-manual");
}

/* ── First visit ─────────────────────────────────────────────────────────── */

const WELCOMED_KEY = "em_welcomed";

/** Whether the first-visit welcome has been seen or dismissed on this computer. */
export function hasBeenWelcomed(): boolean {
  try {
    return localStorage.getItem(WELCOMED_KEY) === "1";
  } catch {
    return true;
  }
}

export function markWelcomed(): void {
  try {
    localStorage.setItem(WELCOMED_KEY, "1");
  } catch {
    /* private window */
  }
}
