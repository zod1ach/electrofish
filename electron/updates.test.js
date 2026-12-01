/**
 * Tests for the pure parts of electron/updates.js. Run with `node --test electron/`
 * (no Electron and no install needed: the module loads Electron only inside
 * createUpdates).
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const u = require("./updates");

test("the module loads without Electron", () => {
  assert.equal(typeof u.createUpdates, "function");
  assert.equal(u.DOWNLOADS_OWNER, "zod1ach");
  assert.equal(u.DOWNLOADS_REPO, "em-calculator-downloads");
});

test("sanitiser keeps the allowed tags and drops attributes", () => {
  assert.equal(
    u.sanitizeNotesHtml('<p class="x" style="color:red">Hello <strong id=a>there</strong></p>'),
    "<p>Hello <strong>there</strong></p>"
  );
  assert.equal(u.sanitizeNotesHtml("<ul><li>One</li><li>Two<br/></li></ul><hr />"), "<ul><li>One</li><li>Two<br></li></ul><hr>");
  assert.equal(u.sanitizeNotesHtml("<H2>Title</H2>"), "<h2>Title</h2>");
});

test("sanitiser removes scripts, handlers, styles and images", () => {
  const hostile = [
    '<script>alert(1)</script>',
    '<SCRIPT src="https://evil.example/x.js"></SCRIPT>',
    '<img src=x onerror="alert(1)">',
    '<style>body{display:none}</style>',
    '<iframe src="https://evil.example"></iframe>',
    '<svg onload=alert(1)><circle/></svg>',
    '<p onclick="alert(1)">x</p>',
    '<!-- <script>alert(1)</script> -->',
  ].join("");
  const out = u.sanitizeNotesHtml(hostile);
  assert.ok(!/script|onerror|onclick|onload|style|iframe|img|svg|alert\(1\)<\/p>/i.test(out.replace("<p>x</p>", "")), out);
  assert.ok(out.includes("<p>x</p>"));
});

test("sanitiser cannot be tricked by nesting or broken tags", () => {
  assert.equal(u.sanitizeNotesHtml("<scr<script>x</script>ipt>alert(1)</script>"), "");
  // A ">" inside the quoted href ends the tag early: the link loses its href
  // and the rest is plain, escaped text.
  assert.equal(
    u.sanitizeNotesHtml('<a href="https://ok.example/>"onclick=alert(1)>x</a>'),
    '<a>"onclick=alert(1)&gt;x</a>'
  );
  assert.equal(u.sanitizeNotesHtml("1 < 2 and 3 > 2"), "1 &lt; 2 and 3 &gt; 2");
});

test("links keep only https hrefs and open outside the app", () => {
  assert.equal(
    u.sanitizeNotesHtml('<a href="https://example.org/a?b=1&amp;c=2" onclick="x()">Docs</a>'),
    '<a href="https://example.org/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">Docs</a>'
  );
  for (const href of ["javascript:alert(1)", "http://example.org", "data:text/html,x", " javascript:x", "//evil.example", "https://x\" onmouseover=\"y"]) {
    const out = u.sanitizeNotesHtml(`<a href='${href}'>x</a>`);
    assert.ok(out.startsWith("<a>"), `${href} -> ${out}`);
  }
});

test("markdown converts the release-notes subset", () => {
  const md = [
    "## Added",
    "",
    "- **Basic** and *Advanced* modes",
    "- A `code` bit and a [link](https://example.org/x)",
    "",
    "1. First",
    "2. Second",
    "",
    "Plain paragraph",
    "on two lines.",
    "",
    "> A quote",
    "",
    "```",
    "<b>not bold</b>",
    "```",
  ].join("\n");
  const html = u.markdownToHtml(md);
  assert.ok(html.includes("<h2>Added</h2>"), html);
  assert.ok(html.includes("<ul>\n<li><strong>Basic</strong> and <em>Advanced</em> modes</li>"), html);
  assert.ok(html.includes("<code>code</code>"), html);
  assert.ok(html.includes('<a href="https://example.org/x" target="_blank" rel="noopener noreferrer">link</a>'), html);
  assert.ok(html.includes("<ol>\n<li>First</li>\n<li>Second</li>\n</ol>"), html);
  assert.ok(html.includes("<p>Plain paragraph on two lines.</p>"), html);
  assert.ok(html.includes("<blockquote><p>A quote</p></blockquote>"), html);
  assert.ok(html.includes("<pre><code>&lt;b&gt;not bold&lt;/b&gt;</code></pre>"), html);
});

test("markdown escapes raw HTML and refuses unsafe links", () => {
  const html = u.markdownToHtml('<script>alert(1)</script>\n\n[x](javascript:alert(1)) <img src=x onerror=y>');
  assert.ok(!/<script|<img|href="javascript/i.test(html), html);
  assert.ok(html.includes("&lt;script&gt;"), html);
});

test("release notes of each shape become one HTML string", () => {
  assert.equal(u.normaliseReleaseNotes(null), "");
  assert.equal(u.normaliseReleaseNotes(undefined), "");
  assert.equal(u.normaliseReleaseNotes(42), "");
  assert.equal(u.normaliseReleaseNotes("<p>Hi</p><script>x</script>"), "<p>Hi</p>");
  assert.equal(u.normaliseReleaseNotes("- One"), "<ul>\n<li>One</li>\n</ul>");
  const joined = u.normaliseReleaseNotes([
    { version: "2.8.0", note: "<p>New</p>" },
    { version: "2.7.1", note: null },
    null,
  ]);
  assert.ok(joined.startsWith("<h3>Version 2.8.0</h3>\n<p>New</p>"), joined);
  assert.ok(joined.includes("<h3>Version 2.7.1</h3>"), joined);
});

test("versions", () => {
  assert.equal(u.compareVersions("2.10.0", "2.9.9"), 1);
  assert.equal(u.compareVersions("v2.7.0", "2.7.0"), 0);
  assert.equal(u.compareVersions("2.7.0-beta.1", "2.7.0"), -1);
  assert.equal(u.compareVersions("2.6.1", "2.7.0"), -1);
  assert.ok(u.isVersionString("2.7.0"));
  assert.ok(u.isVersionString("2.7.0-rc.1"));
  assert.ok(!u.isVersionString("2.7"));
  assert.ok(!u.isVersionString("../../etc"));
  assert.ok(!u.isVersionString(7));
});

test("saved state is read defensively", () => {
  assert.deepEqual(u.parseState("not json"), u.defaultState());
  assert.deepEqual(u.parseState("null"), u.defaultState());
  const s = u.parseState(
    JSON.stringify({
      skippedVersion: "2.8.0",
      lastCheck: "2026-11-19T10:00:00.000Z",
      lastSeenVersion: "bad version",
      notes: { "2.7.0": "<p>x</p><script>y</script>", "nope": "<p>z</p>" },
    })
  );
  assert.equal(s.skippedVersion, "2.8.0");
  assert.equal(s.lastCheck, "2026-11-19T10:00:00.000Z");
  assert.equal(s.lastSeenVersion, null);
  assert.deepEqual(s.notes, { "2.7.0": "<p>x</p>" });
});

test("a skipped version is offered only when asked for", () => {
  const s = { ...u.defaultState(), skippedVersion: "2.8.0" };
  assert.equal(u.shouldAnnounce(s, "2.8.0", false), false);
  assert.equal(u.shouldAnnounce(s, "2.8.0", true), true);
  assert.equal(u.shouldAnnounce(s, "2.8.1", false), true);
  assert.equal(u.shouldAnnounce(u.defaultState(), "2.8.0", false), true);
});

test("notes cache keeps the newest versions", () => {
  let s = u.defaultState();
  for (const v of ["2.1.0", "2.2.0", "2.10.0", "2.3.0"]) s = u.rememberNotes(s, v, `<p>${v}</p>`, 3);
  assert.deepEqual(Object.keys(s.notes).sort(), ["2.10.0", "2.2.0", "2.3.0"]);
});

test("what's new is due after a version change, not on a fresh install", () => {
  const s = u.defaultState();
  assert.equal(u.whatsNewDue(s, "2.7.0", false), false);
  assert.equal(u.whatsNewDue(s, "2.7.0", true), true);
  assert.equal(u.whatsNewDue({ ...s, lastSeenVersion: "2.7.0" }, "2.7.0", true), false);
  assert.equal(u.whatsNewDue({ ...s, lastSeenVersion: "2.7.0" }, "2.8.0", false), true);
});

test("safety copies are named by version and time, and the newest three kept", () => {
  const name = u.backupFileName("2.7.0", new Date(2026, 10, 19, 9, 5, 7));
  assert.equal(name, "before-update-2.7.0-20261119-090507.db");
  const names = [
    "before-update-2.7.0-20261119-090507.db",
    "before-update-2.10.0-20261201-120000.db",
    "before-update-2.7.0-20261118-235959.db",
    "before-update-2.6.1-20250101-000000.db",
    "before-update-2.9.0-20261125-080000.db",
    "my-own-backup.db",
    "before-update-2.7.0-20261119-090507.db.partial",
  ];
  assert.deepEqual(u.backupsToPrune(names, 3).sort(), [
    "before-update-2.6.1-20250101-000000.db",
    "before-update-2.7.0-20261118-235959.db",
  ]);
  assert.deepEqual(u.backupsToPrune(names.slice(0, 2), 3), []);
});

test("errors read as short sentences", () => {
  assert.match(u.describeError(new Error("getaddrinfo ENOTFOUND github.com")), /could not be reached/);
  assert.match(u.describeError(new Error("HttpError: 404 Not Found")), /No release is published/);
  assert.match(u.describeError(new Error("HttpError: 403 rate limit exceeded")), /rate limit/);
  assert.equal(u.describeError("Something odd\nstack"), "Something odd");
});
