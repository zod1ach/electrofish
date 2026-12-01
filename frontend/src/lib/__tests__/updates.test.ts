import { describe, expect, it } from "vitest";
import {
  cardKey,
  cardVisible,
  compareVersions,
  etaText,
  formatBytes,
  formatReleaseDate,
  formatSpeed,
  isDesktop,
  sanitizeNotesHtml,
  type UpdateState,
} from "@/lib/updates";

const base: UpdateState = { status: "idle", currentVersion: "2.7.0", manual: false, enabled: true };

describe("formatting", () => {
  it("sizes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(120 * 1024 * 1024)).toBe("120 MB");
    expect(formatBytes(2.5 * 1024 ** 3)).toBe("2.5 GB");
    expect(formatBytes(null)).toBe("unknown size");
    expect(formatBytes(Number.NaN)).toBe("unknown size");
  });

  it("speeds", () => {
    expect(formatSpeed(2.4 * 1024 * 1024)).toBe("2.4 MB/s");
    expect(formatSpeed(0)).toBe("Measuring");
    expect(formatSpeed(undefined)).toBe("Measuring");
  });

  it("time left, always starting with a capital", () => {
    expect(etaText(0, 100)).toBe("Almost done");
    expect(etaText(1000, 0)).toBe("Working out the time left");
    expect(etaText(1000, 100)).toBe("Less than a minute left");
    expect(etaText(60 * 100, 100)).toBe("About 1 minute left");
    expect(etaText(150 * 100, 100)).toBe("About 3 minutes left");
    expect(etaText(65 * 60 * 100, 100)).toBe("About 1 hour 5 min left");
    expect(etaText(2 * 3600 * 100, 100)).toBe("About 2 hours left");
  });

  it("release dates", () => {
    expect(formatReleaseDate("2026-11-19T10:00:00.000Z")).toBe("19 November 2026");
    expect(formatReleaseDate(null)).toBeNull();
    expect(formatReleaseDate("not a date")).toBeNull();
  });
});

describe("compareVersions", () => {
  it("orders numerically, not as text", () => {
    expect(compareVersions("2.10.0", "2.9.0")).toBe(1);
    expect(compareVersions("2.7.0", "2.7.1")).toBe(-1);
    expect(compareVersions("v2.7.0", "2.7.0")).toBe(0);
    expect(compareVersions("3.0.0", "2.99.99")).toBe(1);
  });
  it("puts a pre-release before its release", () => {
    expect(compareVersions("2.8.0-beta.1", "2.8.0")).toBe(-1);
    expect(compareVersions("2.8.0", "2.8.0-rc.1")).toBe(1);
    expect(compareVersions("2.8.0-alpha", "2.8.0-beta")).toBe(-1);
  });
});

describe("sanitizeNotesHtml", () => {
  it("keeps the allowed tags without their attributes", () => {
    expect(sanitizeNotesHtml('<h2 id="x">New</h2><ul class="a"><li><strong>One</strong></li></ul>')).toBe(
      "<h2>New</h2><ul><li><strong>One</strong></li></ul>",
    );
    expect(sanitizeNotesHtml("Line<br/>break<hr>")).toBe("Line<br>break<hr>");
  });

  it("keeps https links and sends them out of the app", () => {
    expect(sanitizeNotesHtml('<a href="https://example.org/x" onclick="steal()">Docs</a>')).toBe(
      '<a href="https://example.org/x" target="_blank" rel="noopener noreferrer">Docs</a>',
    );
  });

  it("drops unsafe links", () => {
    for (const href of ["javascript:alert(1)", "JAVASCRIPT:alert(1)", "http://example.org", "data:text/html,<b>", "//evil.example", "vbscript:x"]) {
      expect(sanitizeNotesHtml(`<a href="${href}">x</a>`)).not.toMatch(/<a\s/);
    }
  });

  it("removes hostile markup", () => {
    const cases = [
      "<script>alert(1)</script>",
      '<img src="x" onerror="alert(1)">',
      "<svg><script>alert(1)</script></svg>",
      "<svg onload=alert(1)>",
      '<iframe src="https://evil.example"></iframe>',
      "<style>*{display:none}</style>",
      '<p style="background:url(javascript:alert(1))" onmouseover="alert(1)">x</p>',
      "<!-- <img src=x onerror=alert(1)> -->",
      '<math><mi xlink:href="javascript:alert(1)">x</mi></math>',
      "<object data=x></object><embed src=x>",
      '<form action="https://evil.example"><input name=x></form>',
      '<meta http-equiv="refresh" content="0;url=https://evil.example">',
      '<base href="https://evil.example/">',
    ];
    for (const html of cases) {
      const out = sanitizeNotesHtml(html);
      expect(out).not.toMatch(/<(script|img|svg|iframe|style|object|embed|form|input|meta|base|math)\b/i);
      expect(out).not.toMatch(/\son\w+\s*=/i);
      expect(out).not.toMatch(/style=|javascript:/i);
    }
  });

  it("cannot be rebuilt by nesting or broken tags", () => {
    expect(sanitizeNotesHtml("<scr<script>x</script>ipt>alert(1)</script>")).toBe("");
    expect(sanitizeNotesHtml('<a href="https://ok.example/>"onclick=alert(1)>x</a>')).toBe('<a>"onclick=alert(1)&gt;x</a>');
    expect(sanitizeNotesHtml("<<b>p onclick=x>")).toBe("&lt;<b>p onclick=x&gt;");
    expect(sanitizeNotesHtml("a < b > c")).toBe("a &lt; b &gt; c");
  });

  it("handles nothing", () => {
    expect(sanitizeNotesHtml("")).toBe("");
    expect(sanitizeNotesHtml(null)).toBe("");
    expect(sanitizeNotesHtml(42)).toBe("");
  });
});

describe("cardVisible", () => {
  it("shows an offer, a download and a finished download", () => {
    expect(cardVisible({ state: { ...base, status: "available", version: "2.8.0" }, hiddenKey: null })).toBe(true);
    expect(cardVisible({ state: { ...base, status: "downloading", version: "2.8.0", percent: 10 }, hiddenKey: null })).toBe(true);
    expect(cardVisible({ state: { ...base, status: "downloaded", version: "2.8.0" }, hiddenKey: null })).toBe(true);
  });

  it("stays away for checks, nothing found and failed checks", () => {
    for (const status of ["idle", "checking", "not-available"] as const) {
      expect(cardVisible({ state: { ...base, status }, hiddenKey: null })).toBe(false);
    }
    expect(cardVisible({ state: { ...base, status: "error", message: "Offline" }, hiddenKey: null })).toBe(false);
    expect(cardVisible({ state: { ...base, status: "error", version: "2.8.0", message: "Offline" }, hiddenKey: null })).toBe(true);
    expect(cardVisible({ state: null, hiddenKey: null })).toBe(false);
    expect(cardVisible({ state: { ...base, enabled: false, status: "available", version: "2.8.0" }, hiddenKey: null })).toBe(false);
  });

  it("Later hides that card only", () => {
    const offer: UpdateState = { ...base, status: "available", version: "2.8.0" };
    expect(cardVisible({ state: offer, hiddenKey: cardKey(offer) })).toBe(false);
    expect(cardVisible({ state: { ...offer, version: "2.8.1" }, hiddenKey: cardKey(offer) })).toBe(true);
    expect(cardVisible({ state: { ...offer, status: "downloaded" }, hiddenKey: cardKey(offer) })).toBe(true);
  });

  it("keeps one key through a download", () => {
    const a: UpdateState = { ...base, status: "downloading", version: "2.8.0", percent: 10 };
    expect(cardKey(a)).toBe(cardKey({ ...a, percent: 90, transferred: 5 }));
  });
});

describe("outside the desktop app", () => {
  it("there is no bridge and nothing throws", () => {
    expect(isDesktop()).toBe(false);
  });
});
