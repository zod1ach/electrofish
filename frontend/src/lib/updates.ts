/**
 * Updates in the desktop app: the state the desktop shell reports (a newer
 * version found, downloading, ready to install), the user's choices about it,
 * and the "What's new" notes after an update.
 *
 * Everything goes through `window.emDesktop`, which only the installed app's
 * main window has. In a browser it is absent and nothing here does anything.
 * The shell (electron/updates.js) decides and checks; this module keeps a
 * copy of its state for React (`useUpdates`) and the session's own choices
 * (a card put away with Later, or folded to a chip).
 *
 * Release notes arrive as HTML that the shell has already reduced to a few
 * safe tags. `sanitizeNotesHtml` does the same again here before the page
 * renders it.
 */
import { useSyncExternalStore } from "react";

/* ── What the shell sends ───────────────────────────────────────────────── */

export type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error";

export interface UpdateState {
  status: UpdateStatus;
  /** The running version. */
  currentVersion: string;
  /** Whether the state answers something the user asked for (a manual check, a download). */
  manual: boolean;
  /** False when the app is not an installed build (updates then do nothing). */
  enabled: boolean;
  /** The version on offer. */
  version?: string;
  /** Its release notes, as sanitised HTML. */
  notes?: string;
  /** Its release date (ISO). */
  date?: string | null;
  /** The installer's size in bytes. */
  size?: number | null;
  percent?: number;
  transferred?: number;
  total?: number;
  bytesPerSecond?: number;
  message?: string;
}

export interface WhatsNew {
  version: string;
  /** Sanitised HTML, or null when the notes could not be loaded. */
  notes: string | null;
  /** True when this version has not been shown since it was installed. */
  unseen: boolean;
  /** Where every release is listed. */
  releasesUrl?: string;
}

export interface DesktopUpdatesApi {
  getState(): Promise<UpdateState>;
  check(): Promise<UpdateState>;
  download(): Promise<UpdateState>;
  cancel(): Promise<UpdateState>;
  install(): Promise<{ ok: boolean; reason?: string }>;
  skip(version: string): Promise<UpdateState>;
  onState(callback: (state: UpdateState) => void): () => void;
  whatsNew(): Promise<WhatsNew>;
  dismissWhatsNew(): Promise<boolean>;
  onShowWhatsNew(callback: () => void): () => void;
}

export interface EmDesktop {
  version: string;
  updates: DesktopUpdatesApi;
}

/** The desktop bridge, or null in a browser. */
export function desktop(): EmDesktop | null {
  if (typeof window === "undefined") return null;
  const bridge = window.emDesktop;
  return bridge && typeof bridge === "object" && bridge.updates ? bridge : null;
}

export function isDesktop(): boolean {
  return desktop() !== null;
}

/* ── The store ──────────────────────────────────────────────────────────── */

export interface UpdatesView {
  state: UpdateState | null;
  /** The card the user put away with Later (see `cardKey`). */
  hiddenKey: string | null;
  /** Folded to a chip in the corner. */
  collapsed: boolean;
  /** An install is being prepared (backup copy, stopping the backend). */
  installing: boolean;
  whatsNew: WhatsNew | null;
  whatsNewOpen: boolean;
}

const INITIAL: UpdatesView = {
  state: null,
  hiddenKey: null,
  collapsed: false,
  installing: false,
  whatsNew: null,
  whatsNewOpen: false,
};

let view: UpdatesView = INITIAL;
const listeners = new Set<() => void>();
let started = false;

function set(next: Partial<UpdatesView>): void {
  view = { ...view, ...next };
  listeners.forEach((fn) => fn());
}

export function getUpdatesView(): UpdatesView {
  return view;
}

export function subscribeUpdates(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useUpdates(): UpdatesView {
  return useSyncExternalStore(subscribeUpdates, getUpdatesView, getUpdatesView);
}

function receive(state: UpdateState): void {
  if (!state || typeof state !== "object") return;
  const asked = state.manual && ["available", "downloading", "downloaded", "error"].includes(state.status);
  // Something the user asked for brings the card back, unfolded.
  set(asked ? { state, hiddenKey: null, collapsed: false } : { state });
}

/**
 * Starts listening to the shell, once per page. Also opens "What's new" when
 * this version has not been shown yet.
 */
export function startUpdates(): void {
  const api = desktop()?.updates;
  if (!api || started) return;
  started = true;
  api.onState(receive);
  api.onShowWhatsNew(() => void openWhatsNew());
  api.getState().then(receive, () => {});
  api.whatsNew().then(
    (notes) => {
      if (notes && notes.unseen) set({ whatsNew: notes, whatsNewOpen: true });
    },
    () => {},
  );
}

/** A manual check; resolves with the answer (null in a browser). */
export async function checkForUpdates(): Promise<UpdateState | null> {
  const api = desktop()?.updates;
  if (!api) return null;
  const state = await api.check();
  receive(state);
  return state;
}

export function downloadUpdate(): void {
  const api = desktop()?.updates;
  if (!api) return;
  set({ collapsed: false });
  api.download().then(receive, () => {});
}

export function cancelDownload(): void {
  desktop()?.updates.cancel().then(receive, () => {});
}

export async function installUpdate(): Promise<void> {
  const api = desktop()?.updates;
  if (!api || view.installing) return;
  set({ installing: true });
  try {
    const result = await api.install();
    // On success the app quits; anything else (cancelled, failed) leaves the card as it was.
    if (!result || !result.ok) set({ installing: false });
  } catch {
    set({ installing: false });
  }
}

export function skipVersion(version: string): void {
  const api = desktop()?.updates;
  if (!api) return;
  api.skip(version).then(receive, () => {});
  set({ hiddenKey: cardKeyFor("available", version) });
}

/** Later: this card goes away for the session; a manual check, or something new, brings a card back. */
export function hideCard(): void {
  if (view.state) set({ hiddenKey: cardKey(view.state) });
}

export function setCollapsed(collapsed: boolean): void {
  set({ collapsed });
}

export async function openWhatsNew(): Promise<void> {
  const api = desktop()?.updates;
  if (!api) return;
  set({ whatsNewOpen: true });
  try {
    const notes = await api.whatsNew();
    set({ whatsNew: notes });
  } catch {
    set({ whatsNew: { version: desktop()?.version ?? "", notes: null, unseen: false } });
  }
}

export function closeWhatsNew(): void {
  set({ whatsNewOpen: false });
  desktop()?.updates.dismissWhatsNew().catch(() => {});
}

/* ── Which card shows ───────────────────────────────────────────────────── */

function cardKeyFor(status: UpdateStatus, version?: string, message?: string): string {
  return `${status}:${version ?? ""}:${message ?? ""}`;
}

/** What Later put away; a download in progress keeps one key whatever its progress. */
export function cardKey(state: UpdateState): string {
  return cardKeyFor(state.status, state.version, state.status === "error" ? state.message : undefined);
}

/**
 * Whether the update card shows. A found version, a download and a finished
 * download do; an error only when it is about a version on offer (a failed
 * download). A failed check is answered where it was asked (a message or a
 * dialog), never by the card.
 */
export function cardVisible(v: Pick<UpdatesView, "state" | "hiddenKey">): boolean {
  const s = v.state;
  if (!s || !s.enabled) return false;
  if (v.hiddenKey && v.hiddenKey === cardKey(s)) return false;
  switch (s.status) {
    case "available":
    case "downloaded":
      return Boolean(s.version);
    case "downloading":
      return true;
    case "error":
      return Boolean(s.version);
    default:
      return false;
  }
}

/* ── Formatting ─────────────────────────────────────────────────────────── */

/** 1536 → "1.5 KB"; unknown → "unknown size". */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "unknown size";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`;
}

/** Bytes per second → "2.4 MB/s". */
export function formatSpeed(bytesPerSecond: number | null | undefined): string {
  if (bytesPerSecond == null || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "Measuring";
  return `${formatBytes(bytesPerSecond)}/s`;
}

/** The time left as words, starting with a capital. */
export function etaText(remainingBytes: number, bytesPerSecond: number): string {
  if (!(remainingBytes > 0)) return "Almost done";
  if (!(bytesPerSecond > 0) || !Number.isFinite(bytesPerSecond)) return "Working out the time left";
  const seconds = remainingBytes / bytesPerSecond;
  if (seconds < 60) return "Less than a minute left";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `About ${minutes} ${minutes === 1 ? "minute" : "minutes"} left`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `About ${hours} ${hours === 1 ? "hour" : "hours"}${rest ? ` ${rest} min` : ""} left`;
}

/** "2026-11-19T10:00:00Z" → "19 November 2026"; null when unknown. */
export function formatReleaseDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" }).format(date);
}

/** -1, 0 or 1. A leading "v" is ignored; a pre-release sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core, pre] = v.trim().replace(/^v/i, "").split("-", 2);
    return { nums: core.split(".").map((n) => parseInt(n, 10) || 0), pre: pre ?? "" };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(3, x.nums.length, y.nums.length); i += 1) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/* ── Release-notes sanitiser ────────────────────────────────────────────── */

const ALLOWED_TAGS = new Set([
  "p", "br", "ul", "ol", "li", "h1", "h2", "h3", "h4",
  "strong", "b", "em", "i", "code", "pre", "a", "blockquote", "hr",
]);
const VOID_TAGS = new Set(["br", "hr"]);
const DROPPED_WITH_CONTENT =
  /<(script|style|iframe|object|embed|template|noscript|textarea|title|xmp|svg|math|select|head|frameset|noembed|plaintext)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const SAFE_HREF = /^https:\/\/[^\s"'<>`\\]+$/i;

const escapeText = (text: string) => text.replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (text: string) => text.replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function hrefOf(attrs: string): string | null {
  const match = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(attrs);
  if (!match) return null;
  const value = (match[1] ?? match[2] ?? match[3] ?? "").trim();
  return SAFE_HREF.test(value) ? value : null;
}

/**
 * HTML reduced to paragraphs, lists, headings, emphasis, code, quotes, rules
 * and https links (opened outside the app). No attributes survive apart from
 * a link's href; scripts, styles, images, handlers and comments go; stray
 * angle brackets are escaped. The same rules as the desktop shell's.
 */
export function sanitizeNotesHtml(input: unknown): string {
  if (typeof input !== "string" || input.length === 0) return "";
  let html = input
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/gi, "")
    .replace(/<![^>]*>/g, "")
    .replace(/<\?[^>]*>/g, "");
  for (let i = 0; i < 5; i += 1) {
    const next = html.replace(DROPPED_WITH_CONTENT, "");
    if (next === html) break;
    html = next;
  }
  let out = "";
  let last = 0;
  const tag = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^<>]*)>/g;
  let match: RegExpExecArray | null;
  while ((match = tag.exec(html)) !== null) {
    out += escapeText(html.slice(last, match.index));
    last = tag.lastIndex;
    const closing = match[1] === "/";
    const name = match[2].toLowerCase();
    if (!ALLOWED_TAGS.has(name)) continue;
    if (closing) {
      if (!VOID_TAGS.has(name)) out += `</${name}>`;
      continue;
    }
    if (name === "a") {
      const href = hrefOf(match[3]);
      out += href ? `<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer">` : "<a>";
      continue;
    }
    out += `<${name}>`;
  }
  out += escapeText(html.slice(last));
  return out.trim();
}
