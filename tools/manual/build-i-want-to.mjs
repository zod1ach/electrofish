#!/usr/bin/env node
/**
 * Writes the user manual's "I want to…" chapter from the app's own list of
 * jobs, so the two never say different things.
 *
 *   node tools/manual/build-i-want-to.mjs           rewrite the chapter in place
 *   node tools/manual/build-i-want-to.mjs --check   exit 1 when it is out of date
 *
 * The list lives in frontend/src/lib/i-want-to.json. The chapter is the block
 * of frontend/public/manual/index.html between the two marker comments; the
 * rest of the page (its styles and the filter box's script) is left alone.
 * A test in the frontend suite fails when the block and the list disagree.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const START = "<!-- i-want-to:start -->";
export const END = "<!-- i-want-to:end -->";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CATALOGUE = join(ROOT, "frontend", "src", "lib", "i-want-to.json");
const MANUAL = join(ROOT, "frontend", "public", "manual", "index.html");

function esc(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const TAG = '<span class="want-tag">Advanced</span>';

/** The text the page's filter box searches: the phrase, keywords and summary. */
function searchText(task) {
  return [task.want, ...task.keywords, task.summary].join(" ").toLowerCase();
}

/** The chapter for a catalogue `{ groups, tasks }`, markers included, lines joined with "\n". */
export function renderIWantTo(catalogue) {
  const { groups, tasks } = catalogue;
  const ordered = groups.flatMap((g) => tasks.filter((t) => t.group === g));
  const out = [
    START,
    "<!-- Made by tools/manual/build-i-want-to.mjs from frontend/src/lib/i-want-to.json. Change the list there and run the script; edits here are overwritten. -->",
    '<section class="chapter" id="i-want-to">',
    "  <h2>I want to…</h2>",
    "  <p>Find what you want to do, open it, and follow its steps. The same list is in the app: <span class=\"ui\">Help</span>, <span class=\"ui\">I want to…</span>, or <kbd>Ctrl</kbd> <kbd>/</kbd> at any time. Jobs marked Advanced need the Advanced mode (see <a href=\"#modes\">Basic and Advanced</a>).</p>",
    '  <div class="want-filter">',
    '    <label for="want-filter">Filter the list</label>',
    '    <input id="want-filter" type="search" placeholder="Describe what you want to do" autocomplete="off" spellcheck="false">',
    "  </div>",
    '  <p class="want-none" hidden>No task matches. Try other words, or browse the contents.</p>',
    '  <div class="want-index">',
  ];
  for (const group of groups) {
    const inGroup = tasks.filter((t) => t.group === group);
    if (inGroup.length === 0) continue;
    out.push('    <div class="want-group">', `      <h3>${esc(group)}</h3>`, "      <ul>");
    for (const t of inGroup) {
      out.push(
        `        <li data-want="${esc(t.id)}"><a href="#want-${esc(t.id)}">${esc(t.want)}</a>${t.mode === "advanced" ? ` ${TAG}` : ""}</li>`,
      );
    }
    out.push("      </ul>", "    </div>");
  }
  out.push("  </div>", '  <div class="want-list">');
  for (const t of ordered) {
    out.push(
      `    <details class="want" id="want-${esc(t.id)}" data-want="${esc(t.id)}" data-want-text="${esc(searchText(t))}">`,
      `      <summary>${esc(t.want)}${t.mode === "advanced" ? ` ${TAG}` : ""}</summary>`,
      `      <p>${esc(t.summary)}</p>`,
      '      <ol class="steps">',
    );
    for (const step of t.steps) {
      out.push(`        <li>${esc(step.text)}${step.advanced ? ` ${TAG}` : ""}</li>`);
    }
    out.push(
      "      </ol>",
      `      <p><b>What you get.</b> ${esc(t.outcome)}</p>`,
      `      <p class="back"><a href="#${esc(t.manual)}">More in this manual</a></p>`,
      "    </details>",
    );
  }
  out.push("  </div>", "</section>", END);
  return out.join("\n");
}

/** The block between the markers (markers included), with "\n" line ends, or null. */
export function currentBlock(html) {
  const text = html.replace(/\r\n/g, "\n");
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  if (start < 0 || end < start) return null;
  return text.slice(start, end + END.length);
}

/** `html` with its block replaced by `block`, keeping the page's line ends. */
export function replaceBlock(html, block) {
  const crlf = html.includes("\r\n");
  const text = html.replace(/\r\n/g, "\n");
  const start = text.indexOf(START);
  const end = text.indexOf(END);
  if (start < 0 || end < start) throw new Error(`The manual has no ${START} … ${END} block.`);
  const next = text.slice(0, start) + block + text.slice(end + END.length);
  return crlf ? next.replace(/\n/g, "\r\n") : next;
}

function main() {
  const catalogue = JSON.parse(readFileSync(CATALOGUE, "utf8"));
  const html = readFileSync(MANUAL, "utf8");
  const block = renderIWantTo(catalogue);
  if (process.argv.includes("--check")) {
    if (currentBlock(html) !== block) {
      console.error("The manual's I want to… chapter is out of date. Run node tools/manual/build-i-want-to.mjs");
      process.exit(1);
    }
    console.log("The manual's I want to… chapter is up to date.");
    return;
  }
  const next = replaceBlock(html, block);
  if (next === html) {
    console.log("The manual's I want to… chapter was already up to date.");
    return;
  }
  writeFileSync(MANUAL, next, "utf8");
  console.log(`Wrote the I want to… chapter: ${catalogue.tasks.length} jobs.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
