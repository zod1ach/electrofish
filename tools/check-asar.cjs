#!/usr/bin/env node
/**
 * Checks that an app.asar contains the given paths.
 *
 *   node tools/check-asar.cjs <app.asar> electron/preload.js node_modules/electron-updater/package.json
 *
 * Uses @electron/asar, which electron-builder installs. Exits with 1 and a
 * GitHub Actions error line for each missing path.
 */
"use strict";

const { listPackage } = require("@electron/asar");

const [archive, ...wanted] = process.argv.slice(2);
if (!archive || wanted.length === 0) {
  console.error("Usage: node tools/check-asar.cjs <app.asar> <path> [<path> ...]");
  process.exit(2);
}

// Compared without a leading slash: Git Bash on Windows rewrites "/x" arguments into Windows paths.
const bare = (name) => name.replace(/\\/g, "/").replace(/^\/+/, "");
const files = new Set(listPackage(archive).map(bare));
const missing = wanted.filter((name) => !files.has(bare(name)));
for (const name of missing) console.error(`::error::${archive} is missing ${name}`);
if (missing.length) process.exit(1);
console.log(`${archive} has ${wanted.join(", ")}`);
