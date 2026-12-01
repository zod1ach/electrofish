#!/usr/bin/env node
/**
 * Prints one version's section of CHANGELOG.md: the release notes.
 *
 *   node tools/release-notes.mjs 2.7.0          the section's body, without its heading
 *   node tools/release-notes.mjs --self-check   tests the parser and the changelog itself
 *
 * Exits with 1 and a message on stderr when the version has no section, or
 * the section is empty. The installer workflow uses it for the notes of the
 * release in the downloads repository.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const CHANGELOG = join(dirname(fileURLToPath(import.meta.url)), "..", "CHANGELOG.md");

/** The version of a "## [2.7.0] - 2026-11-19" (or "## 2.7.0") heading, else null. */
export function headingVersion(line) {
  const match = /^##\s+\[?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]?(?:\s|$)/.exec(line);
  return match ? match[1] : null;
}

/** The body of `version`'s section in `text`, trimmed, or null when it has none. */
export function sectionFor(text, version) {
  const wanted = String(version).replace(/^v/, "");
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const start = lines.findIndex((line) => headingVersion(line) === wanted);
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s/.test(lines[i])) {
      end = i;
      break;
    }
  }
  // Link references at the foot of the file ("[2.7.0]: https://...") are not notes.
  const body = lines
    .slice(start + 1, end)
    .filter((line) => !/^\[[^\]]+\]:\s*\S+/.test(line))
    .join("\n")
    .trim();
  return body || null;
}

/** Every version with a section, newest first as written. */
export function versionsIn(text) {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map(headingVersion)
    .filter(Boolean);
}

function selfCheck() {
  const sample = [
    "# Changelog",
    "",
    "## [Unreleased]",
    "",
    "- Not yet",
    "",
    "## [2.7.0] - 2026-11-19",
    "",
    "### Added",
    "",
    "- One",
    "",
    "## 2.6.1",
    "",
    "- Two",
    "",
    "[2.7.0]: https://example.org/compare",
  ].join("\n");
  assert.equal(headingVersion("## [2.7.0] - 2026-11-19"), "2.7.0");
  assert.equal(headingVersion("## v2.6.1"), "2.6.1");
  assert.equal(headingVersion("## [Unreleased]"), null);
  assert.equal(headingVersion("### 2.7.0"), null);
  assert.equal(sectionFor(sample, "2.7.0"), "### Added\n\n- One");
  assert.equal(sectionFor(sample, "v2.6.1"), "- Two");
  assert.equal(sectionFor(sample, "2.5.0"), null);
  assert.equal(sectionFor("## [3.0.0]\n\n## [2.0.0]\n- x", "3.0.0"), null);
  assert.deepEqual(versionsIn(sample), ["2.7.0", "2.6.1"]);

  const real = readFileSync(CHANGELOG, "utf-8");
  const versions = versionsIn(real);
  assert.ok(versions.length > 0, "CHANGELOG.md has no version sections");
  assert.equal(new Set(versions).size, versions.length, "CHANGELOG.md repeats a version");
  for (const v of versions) assert.ok(sectionFor(real, v), `CHANGELOG.md: the section for ${v} is empty`);
  const pkg = JSON.parse(readFileSync(join(dirname(CHANGELOG), "package.json"), "utf-8"));
  if (!versions.includes(pkg.version)) {
    console.warn(`Note: CHANGELOG.md has no section for the package.json version ${pkg.version} yet.`);
  }
  console.log(`release-notes self-check passed (${versions.length} versions in CHANGELOG.md)`);
}

function main(argv) {
  const arg = argv[0];
  if (arg === "--self-check") {
    selfCheck();
    return;
  }
  if (!arg) {
    console.error("Usage: node tools/release-notes.mjs <version> | --self-check");
    process.exit(2);
  }
  let text;
  try {
    text = readFileSync(CHANGELOG, "utf-8");
  } catch (err) {
    console.error(`Could not read ${CHANGELOG}: ${err.message}`);
    process.exit(1);
  }
  const notes = sectionFor(text, arg);
  if (!notes) {
    console.error(
      `CHANGELOG.md has no notes for ${arg}. Add a "## [${arg.replace(/^v/, "")}]" section with the changes before releasing.`
    );
    process.exit(1);
  }
  process.stdout.write(`${notes}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2));
}
