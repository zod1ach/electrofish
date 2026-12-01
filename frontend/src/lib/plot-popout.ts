/**
 * Pop-out plot windows.
 *
 * The opener keeps every popped-out plot in a registry on its own `window`
 * (`window.__emPlotPopouts`), and — before it calls `window.open` — writes it
 * to `sessionStorage` synchronously and to IndexedDB in the background; then
 * it opens `?popout=<id>` in a new window. `main.tsx` sees the parameter
 * before `App` mounts and loads the pop-out page instead (no app shell). The
 * page gets its payload, in this order of preference:
 *
 *   1. `sessionStorage` — Chromium (and Electron) copy the opener's session
 *      storage into a window it opens, and a browser that turns `window.open`
 *      into a same-tab navigation (some embedded browsers do) keeps it too;
 *      it also makes a reload of the pop-out work after the opener has gone;
 *   2. `structuredClone(window.opener.__emPlotPopouts.get(id))` — same
 *      origin; cloning in the pop-out's realm re-creates the arrays there, so
 *      d3's `Array.isArray`-style checks behave;
 *   3. a `BroadcastChannel("em-plot-popout")` request that any open app window
 *      holding the id answers, raced against
 *   4. IndexedDB (shared by every window of the origin, no 5 MB limit) — for a
 *      payload too large for session storage, such as an ultra-mesh map.
 *
 * Writing 1 up front matters for a pop-out that became a same-tab navigation:
 * there is no opener for 2, and possibly no other window to answer 3.
 * If everything fails the page shows an empty state. If the browser blocks the
 * window (`window.open` returns null) the caller falls back to an in-app
 * full-screen overlay, so the action never silently does nothing.
 *
 * Electron opens same-origin `window.open` URLs as sandboxed child windows
 * (`electron/main.js` `guardWindowOpen`).
 */

import type { PlotData } from "@/components/D3Plot";

export interface PlotPopoutPayload {
  /** The plot as the card showed it (Polar / Linear already applied). */
  plot: PlotData;
  /** Second plot of a side-by-side comparison. */
  secondary?: PlotData | null;
  /** Card title and subtitle at the moment of popping out. */
  title: string;
  subtitle?: string;
  /** Captions over the two halves of a side-by-side card. */
  captions?: string[];
  /** Run name, for the window title and the download filenames. */
  runName: string;
  /** Plot key, for the download filenames. */
  plotKey: string;
  /** Where exact values along a drawn line come from (a stored cross-section run). */
  exactLine?: { projectId: string; runId: string } | null;
}

declare global {
  interface Window {
    __emPlotPopouts?: Map<string, PlotPopoutPayload>;
  }
}

export const POPOUT_CHANNEL = "em-plot-popout";
export const POPOUT_PARAM = "popout";
/** Window features. Electron applies its own size and minimums. */
export const POPOUT_FEATURES = "popup,width=1100,height=760";

/** How many popped-out payloads the opener keeps (oldest dropped first). */
const REGISTRY_MAX = 24;
const STORAGE_PREFIX = "em-plot-popout:";
const CHANNEL_TIMEOUT_MS = 1500;
/** How long the pop-out keeps looking in IndexedDB for a payload still being written. */
const DB_WAIT_MS = 4000;
const DB_POLL_MS = 150;
const DB_NAME = "em-plot-popout";
const DB_STORE = "payloads";
/** Payloads kept in IndexedDB (oldest dropped first). */
const DB_KEEP = 8;

type ChannelMessage =
  | { type: "request"; id: string }
  | { type: "payload"; id: string; payload: PlotPopoutPayload };

/* ── Opener side ────────────────────────────────────────────────────────── */

function registry(): Map<string, PlotPopoutPayload> {
  if (!window.__emPlotPopouts) window.__emPlotPopouts = new Map();
  return window.__emPlotPopouts;
}

let responder: BroadcastChannel | null = null;

/** Answer pop-out windows that ask for a payload over the channel. */
function ensureResponder() {
  if (responder || typeof BroadcastChannel === "undefined") return;
  responder = new BroadcastChannel(POPOUT_CHANNEL);
  responder.onmessage = (event: MessageEvent<ChannelMessage>) => {
    const msg = event.data;
    if (!msg || msg.type !== "request" || typeof msg.id !== "string") return;
    const payload = registry().get(msg.id);
    if (payload) responder?.postMessage({ type: "payload", id: msg.id, payload } satisfies ChannelMessage);
  };
}

function newPopoutId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Store `payload` and open it in a new window. Returns `"window"` when a
 * window opened and `"blocked"` when the browser refused, in which case the
 * caller shows the in-app overlay instead.
 */
export function openPlotPopout(payload: PlotPopoutPayload): "window" | "blocked" {
  const id = newPopoutId();
  // Before window.open: a browser may turn it into a same-tab navigation that
  // unloads this page, registry and all, the moment it returns.
  stashInSession(id, payload);
  void idbPut(id, payload);
  const reg = registry();
  reg.set(id, payload);
  while (reg.size > REGISTRY_MAX) {
    const oldest = reg.keys().next().value;
    if (oldest === undefined) break;
    reg.delete(oldest);
  }
  ensureResponder();

  const url = `${window.location.pathname}?${POPOUT_PARAM}=${encodeURIComponent(id)}`;
  let win: Window | null = null;
  try {
    win = window.open(url, `em-plot-${id}`, POPOUT_FEATURES);
  } catch {
    win = null;
  }
  if (!win) {
    reg.delete(id);
    return "blocked";
  }
  return "window";
}

/** Keep only this payload in this tab's session storage (older pop-outs hold their own copies). */
function stashInSession(id: string, payload: PlotPopoutPayload): void {
  try {
    const storage = window.sessionStorage;
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key && key.startsWith(STORAGE_PREFIX)) storage.removeItem(key);
    }
    storage.setItem(STORAGE_PREFIX + id, JSON.stringify(payload));
  } catch {
    /* over the quota (an ultra-mesh map) or storage off: IndexedDB has it */
  }
}

/* ── IndexedDB (both sides) ─────────────────────────────────────────────── */

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(DB_STORE)) {
          req.result.createObjectStore(DB_STORE, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

interface StoredPayload {
  id: string;
  at: number;
  payload: PlotPopoutPayload;
}

async function idbPut(id: string, payload: PlotPopoutPayload): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(DB_STORE, "readwrite");
      const store = tx.objectStore(DB_STORE);
      store.put({ id, at: Date.now(), payload } satisfies StoredPayload);
      // Drop all but the newest DB_KEEP.
      const all = store.getAll();
      all.onsuccess = () => {
        const rows = (all.result as StoredPayload[]).sort((a, b) => b.at - a.at);
        for (const row of rows.slice(DB_KEEP)) store.delete(row.id);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  } catch {
    /* best effort */
  } finally {
    db.close();
  }
}

async function idbGet(id: string): Promise<PlotPopoutPayload | null> {
  const db = await openDb();
  if (!db) return null;
  try {
    return await new Promise<PlotPopoutPayload | null>((resolve) => {
      const req = db.transaction(DB_STORE, "readonly").objectStore(DB_STORE).get(id);
      req.onsuccess = () => {
        const row = req.result as StoredPayload | undefined;
        resolve(row && isPayload(row.payload) ? row.payload : null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  } finally {
    db.close();
  }
}

/** Poll IndexedDB: the opener may still be writing when the pop-out starts. */
async function fromDb(id: string): Promise<PlotPopoutPayload | null> {
  const deadline = Date.now() + DB_WAIT_MS;
  for (;;) {
    const found = await idbGet(id);
    if (found || Date.now() >= deadline) return found;
    await new Promise((r) => window.setTimeout(r, DB_POLL_MS));
  }
}

/* ── Pop-out side ───────────────────────────────────────────────────────── */

/** The pop-out id in `search`, or null for a normal app window. */
export function popoutIdFrom(search: string): string | null {
  const id = new URLSearchParams(search).get(POPOUT_PARAM);
  return id && /^[a-z0-9]{4,40}$/i.test(id) ? id : null;
}

function isPayload(value: unknown): value is PlotPopoutPayload {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<PlotPopoutPayload>;
  return !!v.plot && typeof v.plot === "object" && typeof v.plot.type === "string";
}

function fromSession(id: string): PlotPopoutPayload | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_PREFIX + id);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isPayload(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Keep the payload with this window, so a reload of the pop-out still works. */
export function rememberPopoutPayload(id: string, payload: PlotPopoutPayload): void {
  try {
    window.sessionStorage.setItem(STORAGE_PREFIX + id, JSON.stringify(payload));
  } catch {
    /* quota or privacy mode — the registry and the channel still work */
  }
}

function fromOpener(id: string): PlotPopoutPayload | null {
  try {
    const opener = window.opener as Window | null;
    const found = opener?.__emPlotPopouts?.get(id);
    if (!found) return null;
    const cloned: unknown = structuredClone(found);
    return isPayload(cloned) ? cloned : null;
  } catch {
    // Cross-origin, closed, or a sandbox without access.
    return null;
  }
}

function fromChannel(id: string): Promise<PlotPopoutPayload | null> {
  if (typeof BroadcastChannel === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const channel = new BroadcastChannel(POPOUT_CHANNEL);
    const done = (value: PlotPopoutPayload | null) => {
      window.clearTimeout(timer);
      channel.close();
      resolve(value);
    };
    const timer = window.setTimeout(() => done(null), CHANNEL_TIMEOUT_MS);
    channel.onmessage = (event: MessageEvent<ChannelMessage>) => {
      const msg = event.data;
      if (msg?.type === "payload" && msg.id === id && isPayload(msg.payload)) done(msg.payload);
    };
    channel.postMessage({ type: "request", id } satisfies ChannelMessage);
  });
}

/**
 * Find this window's payload: session storage, then the opener, then whichever
 * of the channel and IndexedDB answers first.
 */
export async function loadPopoutPayload(id: string): Promise<PlotPopoutPayload | null> {
  const direct = fromSession(id) ?? fromOpener(id);
  if (direct) return direct;
  return firstFound([fromChannel(id), fromDb(id)]);
}

/** The first promise to resolve with a payload, or null once all have failed. */
function firstFound(sources: Promise<PlotPopoutPayload | null>[]): Promise<PlotPopoutPayload | null> {
  return new Promise((resolve) => {
    let pending = sources.length;
    for (const source of sources) {
      source
        .catch(() => null)
        .then((value) => {
          pending -= 1;
          if (value) resolve(value);
          else if (pending === 0) resolve(null);
        });
    }
  });
}

/**
 * True when this pop-out replaced the app in the same tab (a browser that
 * turns `window.open` into a navigation): there is no opener, yet this tab's
 * own session storage already holds the payload — the app wrote it a moment
 * ago, in this tab — so going back returns to the app. (The referrer is no
 * help: such a navigation may arrive without one.) Call before
 * `rememberPopoutPayload`.
 */
export function poppedOutInPlace(id: string): boolean {
  try {
    if (window.opener || window.history.length < 2) return false;
    return window.sessionStorage.getItem(STORAGE_PREFIX + id) !== null;
  } catch {
    return false;
  }
}

/** `"<plot title> — <run name> — ElectroFISH"`. */
export function popoutDocumentTitle(payload: Pick<PlotPopoutPayload, "title" | "runName">): string {
  return [payload.title, payload.runName, "ElectroFISH"].filter(Boolean).join(" — ");
}
