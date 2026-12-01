/**
 * Built-in updates: checks the public downloads repository for a newer
 * release, tells the window about it, and downloads and installs it only when
 * the user asks.
 *
 * The first half of this file is pure (no `electron` import), so
 * `node --test electron/` can test it without Electron: the release-notes
 * sanitiser and Markdown converter, the saved state (skipped version, last
 * check, last version seen), and the naming and pruning of the safety copies
 * made before an update. `createUpdates()` wires those to electron-updater,
 * IPC and the menu.
 *
 * States the window sees:
 *   idle | checking | available | not-available | downloading | downloaded | error
 */
"use strict";

const fs = require("fs");
const path = require("path");

const DOWNLOADS_OWNER = "zod1ach";
const DOWNLOADS_REPO = "em-calculator-downloads";
const DOWNLOADS_URL = `https://github.com/${DOWNLOADS_OWNER}/${DOWNLOADS_REPO}/releases`;

const STATE_FILE = "update-state.json";
const BACKUP_DIR = "backups";
const BACKUP_PREFIX = "before-update-";
const BACKUPS_KEPT = 3;
const NOTES_KEPT = 6;

const FIRST_CHECK_DELAY_MS = 15_000;
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const NOTES_FETCH_TIMEOUT_MS = 10_000;

/* ─────────────────────────── release-notes HTML ───────────────────────────── */

/** Tags allowed in release notes; everything else is dropped (its text kept). */
const ALLOWED_TAGS = new Set([
  "p", "br", "ul", "ol", "li", "h1", "h2", "h3", "h4",
  "strong", "b", "em", "i", "code", "pre", "a", "blockquote", "hr",
]);
const VOID_TAGS = new Set(["br", "hr"]);

/** Elements removed together with everything inside them. */
const DROPPED_WITH_CONTENT =
  /<(script|style|iframe|object|embed|template|noscript|textarea|title|xmp|svg|math|select|head|frameset|noembed|plaintext)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

/** An https link with nothing in it that could break out of the attribute. */
const SAFE_HREF = /^https:\/\/[^\s"'<>`\\]+$/i;

function escapeText(text) {
  return text.replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(text) {
  return text.replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** The href of an `<a ...>` tag's attribute text, when it is a safe https link. */
function hrefOf(attrs) {
  const match = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(attrs);
  if (!match) return null;
  const value = (match[1] ?? match[2] ?? match[3] ?? "").trim();
  return SAFE_HREF.test(value) ? value : null;
}

/**
 * Release notes reduced to a small set of tags with no attributes, apart from
 * an https `href` on links (which also get `target="_blank"` so they open in
 * the system browser, never in the app window). Scripts, styles, event
 * handlers, images and comments are removed; stray angle brackets are escaped.
 */
function sanitizeNotesHtml(input) {
  if (typeof input !== "string" || input.length === 0) return "";
  let html = input
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?(?:\]\]>|$)/gi, "")
    .replace(/<![^>]*>/g, "")
    .replace(/<\?[^>]*>/g, "");
  // Repeat until stable, so nesting cannot rebuild a removed element.
  for (let i = 0; i < 5; i += 1) {
    const next = html.replace(DROPPED_WITH_CONTENT, "");
    if (next === html) break;
    html = next;
  }

  let out = "";
  let last = 0;
  const tag = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^<>]*)>/g;
  let match;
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
      out += href
        ? `<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer">`
        : "<a>";
      continue;
    }
    out += `<${name}>`;
  }
  out += escapeText(html.slice(last));
  return out.trim();
}

/* ───────────────────────── Markdown → safe HTML ───────────────────────────── */

function escapeHtml(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Inline Markdown on already-escaped text: code, links, bold, italic. */
function inlineMarkdown(escaped) {
  const codes = [];
  let text = escaped.replace(/`([^`]+)`/g, (_m, code) => {
    codes.push(`<code>${code}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, url) => {
    const href = url.replace(/&amp;/g, "&");
    return SAFE_HREF.test(href)
      ? `<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`
      : label;
  });
  text = text
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[^_\w])_([^_\s][^_]*)_(?!\w)/g, "$1<em>$2</em>");
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u0000(\d+)\u0000/g, (_m, i) => codes[Number(i)]);
}

/**
 * The Markdown used in release notes as HTML: headings (#–####), bullet and
 * numbered lists, bold, italic, inline code, fenced code, links, quotes, rules
 * and paragraphs. Anything else is shown as text. The output is sanitised.
 */
function markdownToHtml(markdown) {
  if (typeof markdown !== "string" || !markdown.trim()) return "";
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let paragraph = [];
  let list = null; // "ul" | "ol"
  let quote = [];

  const flushParagraph = () => {
    if (paragraph.length) out.push(`<p>${inlineMarkdown(escapeHtml(paragraph.join(" ")))}</p>`);
    paragraph = [];
  };
  const closeList = () => {
    if (list) out.push(`</${list}>`);
    list = null;
  };
  const flushQuote = () => {
    if (quote.length) out.push(`<blockquote><p>${inlineMarkdown(escapeHtml(quote.join(" ")))}</p></blockquote>`);
    quote = [];
  };
  const flushAll = () => {
    flushParagraph();
    closeList();
    flushQuote();
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = /^\s*```/.exec(line);
    if (fence) {
      flushAll();
      const body = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      out.push(`<pre><code>${escapeHtml(body.join("\n"))}</code></pre>`);
      continue;
    }
    if (!line.trim()) {
      flushAll();
      continue;
    }
    const heading = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      flushAll();
      const level = Math.min(heading[1].length, 4);
      out.push(`<h${level}>${inlineMarkdown(escapeHtml(heading[2]))}</h${level}>`);
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushAll();
      out.push("<hr>");
      continue;
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flushParagraph();
      flushQuote();
      const kind = bullet ? "ul" : "ol";
      if (list !== kind) {
        closeList();
        out.push(`<${kind}>`);
        list = kind;
      }
      out.push(`<li>${inlineMarkdown(escapeHtml((bullet || numbered)[1]))}</li>`);
      continue;
    }
    const quoted = /^\s*>\s?(.*)$/.exec(line);
    if (quoted) {
      flushParagraph();
      closeList();
      quote.push(quoted[1]);
      continue;
    }
    if (list && /^\s{2,}\S/.test(line)) {
      // A continuation line of the last list item.
      const lastIndex = out.length - 1;
      out[lastIndex] = out[lastIndex].replace(/<\/li>$/, ` ${inlineMarkdown(escapeHtml(line.trim()))}</li>`);
      continue;
    }
    closeList();
    flushQuote();
    paragraph.push(line.trim());
  }
  flushAll();
  return sanitizeNotesHtml(out.join("\n"));
}

/** Whether a notes string is HTML (GitHub's release feed) rather than Markdown. */
function looksLikeHtml(text) {
  return /<\/?(p|ul|ol|li|h[1-6]|strong|em|code|pre|a|br|div|blockquote)\b[^>]*>/i.test(text);
}

/**
 * electron-updater's `releaseNotes` (a string of HTML or Markdown, an array of
 * `{version, note}`, or nothing) as one sanitised HTML string.
 */
function normaliseReleaseNotes(notes) {
  if (notes == null) return "";
  if (Array.isArray(notes)) {
    return notes
      .filter((entry) => entry && typeof entry === "object")
      .map((entry) => {
        const version = typeof entry.version === "string" ? entry.version : "";
        const body = normaliseReleaseNotes(typeof entry.note === "string" ? entry.note : "");
        return `${version ? `<h3>Version ${escapeHtml(version)}</h3>\n` : ""}${body}`;
      })
      .filter((part) => part.trim())
      .join("\n");
  }
  if (typeof notes !== "string") return "";
  return looksLikeHtml(notes) ? sanitizeNotesHtml(notes) : markdownToHtml(notes);
}

/* ─────────────────────────────── versions ─────────────────────────────────── */

const VERSION_PATTERN = /^v?\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,32})?$/;

function isVersionString(value) {
  return typeof value === "string" && value.length <= 48 && VERSION_PATTERN.test(value);
}

/** -1, 0 or 1. A pre-release sorts before its release. */
function compareVersions(a, b) {
  const parse = (v) => {
    const [core, pre] = String(v).replace(/^v/, "").split("-", 2);
    return { nums: core.split(".").map((n) => parseInt(n, 10) || 0), pre: pre || "" };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i += 1) {
    const d = (x.nums[i] || 0) - (y.nums[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/* ─────────────────────────────── saved state ──────────────────────────────── */

function defaultState() {
  return { skippedVersion: null, lastCheck: null, lastSeenVersion: null, notes: {} };
}

/** update-state.json's text as a state object; anything unreadable is replaced by defaults. */
function parseState(text) {
  const state = defaultState();
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return state;
  }
  if (!raw || typeof raw !== "object") return state;
  if (isVersionString(raw.skippedVersion)) state.skippedVersion = raw.skippedVersion;
  if (typeof raw.lastCheck === "string" && !Number.isNaN(Date.parse(raw.lastCheck))) {
    state.lastCheck = raw.lastCheck;
  }
  if (isVersionString(raw.lastSeenVersion)) state.lastSeenVersion = raw.lastSeenVersion;
  if (raw.notes && typeof raw.notes === "object") {
    for (const [version, html] of Object.entries(raw.notes)) {
      if (isVersionString(version) && typeof html === "string") {
        state.notes[version] = sanitizeNotesHtml(html);
      }
    }
  }
  return state;
}

/**
 * Whether a found version is offered. A background check stays quiet about a
 * version the user skipped; a check the user asked for always offers it.
 */
function shouldAnnounce(state, version, manual) {
  if (manual) return true;
  return !(state.skippedVersion && state.skippedVersion === version);
}

/** The state with `version`'s notes cached, keeping the newest few versions. */
function rememberNotes(state, version, html, keep = NOTES_KEPT) {
  const notes = { ...state.notes, [version]: html };
  const versions = Object.keys(notes).sort((a, b) => compareVersions(b, a)).slice(0, keep);
  return { ...state, notes: Object.fromEntries(versions.map((v) => [v, notes[v]])) };
}

/**
 * Whether "What's new" is due: the version changed since the app last
 * recorded one. On a fresh install (no version recorded and no database
 * before this start) there is nothing new to tell, so it is not.
 */
function whatsNewDue(state, currentVersion, hadDataBefore) {
  if (state.lastSeenVersion) return state.lastSeenVersion !== currentVersion;
  return Boolean(hadDataBefore);
}

/* ─────────────────────────── safety copies ────────────────────────────────── */

function pad(n, width = 2) {
  return String(n).padStart(width, "0");
}

/** before-update-<version>-<yyyymmdd>-<hhmmss>.db, in local time. */
function backupFileName(version, date = new Date()) {
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  const safeVersion = String(version).replace(/[^0-9A-Za-z.-]/g, "_");
  return `${BACKUP_PREFIX}${safeVersion}-${stamp}.db`;
}

const BACKUP_NAME = /^before-update-(.+)-(\d{8}-\d{6})\.db$/;

/** The safety copies to delete so that only the newest `keep` remain (other files are ignored). */
function backupsToPrune(names, keep = BACKUPS_KEPT) {
  const ours = names
    .map((name) => ({ name, match: BACKUP_NAME.exec(name) }))
    .filter((entry) => entry.match)
    .sort((a, b) => (a.match[2] < b.match[2] ? 1 : a.match[2] > b.match[2] ? -1 : a.name < b.name ? 1 : -1));
  return ours.slice(keep).map((entry) => entry.name);
}

/** A short, readable reason for a failed check or download. */
function describeError(err) {
  const text = String((err && err.message) || err || "Unknown error");
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|net::ERR_/i.test(text)) {
    return "The downloads site could not be reached. Check the internet connection and try again.";
  }
  if (/\b404\b|No published versions|Unable to find latest version|latest\.yml/i.test(text)) {
    return "No release is published yet in the downloads repository.";
  }
  if (/\b403\b|rate limit/i.test(text)) {
    return "GitHub refused the request for now (rate limit). Try again later.";
  }
  if (/sha512 checksum mismatch/i.test(text)) {
    return "The downloaded installer did not match its checksum, so it was discarded. Try again.";
  }
  const firstLine = text.split("\n")[0].trim();
  return firstLine.length > 240 ? `${firstLine.slice(0, 237)}...` : firstLine;
}

/* ─────────────────────────── Electron wiring ──────────────────────────────── */

/**
 * Starts the updater. `deps`:
 *   dataDir()          the app's data folder
 *   mainWindow()       the main BrowserWindow, or null
 *   isAppUrl(url)      whether a URL is the app's own origin
 *   log(line)          appends a line to the app's log
 *   backupDatabase(destination) -> Promise<{ok, status}>
 *   stopBackend()      -> Promise, stops the backend before installing
 *   relaunch()         restarts the app (when the installer could not start)
 *   hadDataBefore      whether a projects database existed before this start
 */
function createUpdates(deps) {
  // Required here, not at the top, so the pure parts load without Electron.
  const { app, dialog, ipcMain } = require("electron");
  const { autoUpdater, CancellationToken } = require("electron-updater");

  const currentVersion = app.getVersion();
  const testMode = process.env.EM_UPDATE_TEST === "1";
  // macOS only installs an update into a signed app, and the Mac build is not
  // signed, so the updater stays off there.
  const active = (app.isPackaged && process.platform !== "darwin") || testMode;

  const log = (line) => {
    try {
      deps.log(`[updates] ${line}`);
    } catch {
      /* logging never stops an update */
    }
  };

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.allowDowngrade = false;
  autoUpdater.logger = {
    info: (m) => log(String(m)),
    warn: (m) => log(`warning: ${m}`),
    error: (m) => log(`error: ${m}`),
    debug: () => {},
  };
  if (!app.isPackaged && testMode) {
    // Running from source: no app-update.yml next to the app, so name the feed here.
    autoUpdater.forceDevUpdateConfig = true;
    autoUpdater.setFeedURL({
      provider: "github",
      owner: DOWNLOADS_OWNER,
      repo: DOWNLOADS_REPO,
      releaseType: "release",
    });
  }
  // An 'error' event with no listener would be thrown; the promises below report errors.
  autoUpdater.on("error", (err) => log(`error event: ${describeError(err)}`));

  /* ── Saved state ── */
  const statePath = () => path.join(deps.dataDir(), STATE_FILE);
  let saved = defaultState();
  try {
    saved = parseState(fs.readFileSync(statePath(), "utf-8"));
  } catch {
    /* first start, or unreadable: defaults */
  }
  const unseen = whatsNewDue(saved, currentVersion, deps.hadDataBefore);
  if (!saved.lastSeenVersion && !unseen) saved.lastSeenVersion = currentVersion;

  function save() {
    try {
      const target = statePath();
      const temp = `${target}.tmp`;
      fs.writeFileSync(temp, JSON.stringify(saved, null, 2));
      fs.renameSync(temp, target);
    } catch (err) {
      log(`could not save ${STATE_FILE}: ${err.message}`);
    }
  }
  save();

  /* ── Live state, sent to the window on every change ── */
  let state = { status: "idle", currentVersion, manual: false, enabled: active };
  let offer = null; // {version, notes, date, size} of the update found
  let token = null;
  let timer = null;
  let interval = null;

  function setState(next) {
    state = { currentVersion, enabled: active, manual: false, ...next };
    const win = deps.mainWindow();
    if (win && !win.isDestroyed()) win.webContents.send("em:updates:state", state);
  }

  function offerFrom(info) {
    const files = Array.isArray(info.files) ? info.files : [];
    const size = files.reduce((sum, f) => sum + (Number.isFinite(f && f.size) ? f.size : 0), 0);
    return {
      version: String(info.version),
      notes: normaliseReleaseNotes(info.releaseNotes),
      date: typeof info.releaseDate === "string" ? info.releaseDate : null,
      size: size > 0 ? size : null,
    };
  }

  let inflight = null;
  let upgradedToManual = false;

  async function check(origin) {
    const manual = origin !== "background";
    if (!active) {
      if (manual) {
        setState({ status: "error", manual, message: "Updates are available only in the installed app." });
      }
      if (origin === "menu") answerMenuCheck();
      return state;
    }
    if (state.status === "downloading" || state.status === "downloaded") {
      if (manual) setState({ ...state, manual: true });
      if (origin === "menu") answerMenuCheck();
      return state;
    }
    if (inflight) {
      // A check is already running: a manual request joins it and gets its answer.
      if (manual) {
        upgradedToManual = true;
        setState({ status: "checking", manual: true });
      }
      await inflight;
    } else {
      upgradedToManual = false;
      inflight = runCheck(manual).finally(() => {
        inflight = null;
      });
      await inflight;
    }
    if (origin === "menu") answerMenuCheck();
    return state;
  }

  async function runCheck(manualAtStart) {
    const before = state;
    if (manualAtStart) setState({ status: "checking", manual: true });
    try {
      const result = await autoUpdater.checkForUpdates();
      const manual = manualAtStart || upgradedToManual;
      saved.lastCheck = new Date().toISOString();
      const info = result && result.updateInfo;
      // Only an available update comes back with a cancellation token.
      const available = Boolean(result && result.cancellationToken && info);
      if (available) {
        offer = offerFrom(info);
        saved = rememberNotes(saved, offer.version, offer.notes);
        save();
        if (shouldAnnounce(saved, offer.version, manual)) {
          setState({ status: "available", manual, ...offer });
        } else {
          log(`version ${offer.version} is available but was skipped`);
          setState({ status: "idle" });
        }
      } else {
        save();
        setState(manual ? { status: "not-available", manual } : { status: "idle" });
      }
    } catch (err) {
      const manual = manualAtStart || upgradedToManual;
      log(`check failed: ${(err && err.message) || err}`);
      // A background check that fails says nothing; the log has it.
      if (manual) setState({ status: "error", manual, message: describeError(err) });
      else setState(before.status === "checking" || before.status === "error" ? { status: "idle" } : before);
    }
  }

  /** A check started from the native menu answers in a native dialog when there is no card to show. */
  function answerMenuCheck() {
    const win = deps.mainWindow();
    if (state.status === "not-available") {
      dialog.showMessageBox(win || undefined, {
        type: "info",
        title: "No update",
        message: `You have the latest version, ${currentVersion}.`,
        buttons: ["OK"],
        noLink: true,
      });
    } else if (state.status === "error") {
      dialog.showMessageBox(win || undefined, {
        type: "warning",
        title: "Could not check for updates",
        message: "Could not check for updates.",
        detail: `${state.message}\n\nReleases: ${DOWNLOADS_URL}`,
        buttons: ["OK"],
        noLink: true,
      });
    } else if (win && !win.isDestroyed()) {
      win.focus();
    }
  }

  async function download() {
    if (!offer || !active) return state;
    if (state.status === "downloading" || state.status === "downloaded") return state;
    token = new CancellationToken();
    setState({ status: "downloading", manual: true, ...offer, percent: 0, transferred: 0, total: offer.size || 0, bytesPerSecond: 0 });
    try {
      await autoUpdater.downloadUpdate(token);
      token = null;
      setState({ status: "downloaded", manual: true, ...offer });
    } catch (err) {
      const cancelled = token && token.cancelled;
      token = null;
      if (cancelled || (err && err.name === "CancellationError")) {
        log("download cancelled");
        setState({ status: "available", manual: true, ...offer });
      } else {
        log(`download failed: ${(err && err.message) || err}`);
        setState({ status: "error", manual: true, ...offer, message: describeError(err) });
      }
    }
    return state;
  }

  function cancel() {
    if (token && state.status === "downloading") token.cancel();
    return state;
  }

  autoUpdater.on("download-progress", (progress) => {
    if (state.status !== "downloading") return;
    setState({
      ...state,
      percent: Number(progress.percent) || 0,
      transferred: Number(progress.transferred) || 0,
      total: Number(progress.total) || state.total || 0,
      bytesPerSecond: Number(progress.bytesPerSecond) || 0,
    });
  });

  function skip(version) {
    saved.skippedVersion = version;
    save();
    if (offer && offer.version === version && state.status === "available") setState({ status: "idle" });
    return state;
  }

  /** A consistent copy of the projects database, written before installing. Resolves with its path. */
  async function safetyCopy() {
    const dir = path.join(deps.dataDir(), BACKUP_DIR);
    fs.mkdirSync(dir, { recursive: true });
    const destination = path.join(dir, backupFileName(currentVersion));
    const partial = `${destination}.partial`;
    const response = await deps.backupDatabase(partial);
    if (!response || !response.ok) {
      fs.rmSync(partial, { force: true });
      throw new Error(`The backend answered with HTTP ${response ? response.status : "nothing"}.`);
    }
    if (!(fs.statSync(partial).size > 0)) {
      fs.rmSync(partial, { force: true });
      throw new Error("The backup copy came back empty.");
    }
    fs.renameSync(partial, destination);
    for (const name of backupsToPrune(fs.readdirSync(dir))) {
      try {
        fs.rmSync(path.join(dir, name), { force: true });
      } catch (err) {
        log(`could not remove old backup ${name}: ${err.message}`);
      }
    }
    return destination;
  }

  async function install() {
    if (state.status !== "downloaded") return { ok: false, reason: "not-downloaded" };
    const win = deps.mainWindow();
    try {
      const copy = await safetyCopy();
      log(`safety copy written: ${copy}`);
    } catch (err) {
      log(`safety copy failed: ${(err && err.message) || err}`);
      const choice = dialog.showMessageBoxSync(win || undefined, {
        type: "warning",
        title: "Backup copy failed",
        message: "The backup copy of your projects could not be made.",
        detail:
          `${(err && err.message) || err}\n\n` +
          "Installing an update keeps your projects, so continuing is normally safe. " +
          "To be careful, cancel and use File, Back up data first.",
        buttons: ["Cancel", "Install anyway"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (choice !== 1) return { ok: false, reason: "cancelled" };
    }
    // Remember these notes for "What's new" after the restart.
    if (offer) {
      saved = rememberNotes(saved, offer.version, offer.notes);
      save();
    }
    await deps.stopBackend();
    log(`installing ${offer ? offer.version : "update"}`);
    // If the installer cannot be started the app would be left without its
    // backend, so say so and start again.
    const onInstallError = (err) => {
      log(`install failed: ${(err && err.message) || err}`);
      dialog.showErrorBox(
        "The update could not be started",
        `${describeError(err)}

ElectroFISH will restart. The installer can also be downloaded from ${DOWNLOADS_URL}`
      );
      deps.relaunch();
    };
    autoUpdater.once("error", onInstallError);
    setImmediate(() => {
      autoUpdater.quitAndInstall(false, true);
      setTimeout(() => autoUpdater.removeListener("error", onInstallError), 10_000);
    });
    return { ok: true };
  }

  /** The current version's release notes, from the cache or the downloads repository. */
  async function notesForCurrentVersion() {
    if (saved.notes[currentVersion]) return saved.notes[currentVersion];
    try {
      const response = await fetch(
        `https://api.github.com/repos/${DOWNLOADS_OWNER}/${DOWNLOADS_REPO}/releases/tags/v${currentVersion}`,
        {
          headers: { "User-Agent": "ElectroFISH-Updater", Accept: "application/vnd.github+json" },
          signal: AbortSignal.timeout(NOTES_FETCH_TIMEOUT_MS),
        }
      );
      if (!response.ok) {
        log(`release notes for ${currentVersion}: HTTP ${response.status}`);
        return null;
      }
      const body = await response.json();
      const html = markdownToHtml(typeof body.body === "string" ? body.body : "");
      if (html) {
        saved = rememberNotes(saved, currentVersion, html);
        save();
      }
      return html || null;
    } catch (err) {
      log(`release notes for ${currentVersion} could not be fetched: ${(err && err.message) || err}`);
      return null;
    }
  }

  async function whatsNew() {
    const due = whatsNewDue(saved, currentVersion, deps.hadDataBefore);
    return { version: currentVersion, notes: await notesForCurrentVersion(), unseen: due, releasesUrl: DOWNLOADS_URL };
  }

  function dismissWhatsNew() {
    saved.lastSeenVersion = currentVersion;
    save();
    return true;
  }

  /* ── IPC: only the main window's own top frame, on the app's own origin ── */
  function trusted(event) {
    const win = deps.mainWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents) return false;
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame) return false;
    return deps.isAppUrl(frame.url);
  }

  function handle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!trusted(event)) throw new Error("Not allowed");
      return fn(...args);
    });
  }

  handle("em:updates:get-state", () => state);
  handle("em:updates:check", () => check("manual"));
  handle("em:updates:download", () => download());
  handle("em:updates:cancel", () => cancel());
  handle("em:updates:install", () => install());
  handle("em:updates:skip", (version) => {
    if (!isVersionString(version)) throw new Error("Not a version");
    return skip(version);
  });
  handle("em:updates:whats-new", () => whatsNew());
  handle("em:updates:dismiss-whats-new", () => dismissWhatsNew());

  /* ── Schedule ── */
  function start() {
    if (!active || timer) return;
    timer = setTimeout(() => {
      void check("background");
      interval = setInterval(() => void check("background"), CHECK_INTERVAL_MS);
    }, FIRST_CHECK_DELAY_MS);
  }

  function stop() {
    if (timer) clearTimeout(timer);
    if (interval) clearInterval(interval);
    timer = null;
    interval = null;
  }

  return {
    start,
    stop,
    /** Help, Check for updates: answered in the window, or in a dialog when nothing is found. */
    checkFromMenu: () => check("menu"),
    /** Help, What's new in this version: the window opens its dialog. */
    showWhatsNew: () => {
      const win = deps.mainWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send("em:updates:show-whats-new");
        win.focus();
      }
    },
  };
}

module.exports = {
  DOWNLOADS_OWNER,
  DOWNLOADS_REPO,
  DOWNLOADS_URL,
  sanitizeNotesHtml,
  markdownToHtml,
  normaliseReleaseNotes,
  isVersionString,
  compareVersions,
  defaultState,
  parseState,
  shouldAnnounce,
  rememberNotes,
  whatsNewDue,
  backupFileName,
  backupsToPrune,
  describeError,
  createUpdates,
};
