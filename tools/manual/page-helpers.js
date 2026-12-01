/*
 * Helpers the screenshot script runs inside the app page (window.__m).
 *
 * Targets are strings:
 *   "css:<selector>"   the first visible match
 *   "tour:<name>"      an element marked data-tour="<name>"
 *   "label:<name>"     aria-label equal to <name>
 *   "text:<text>"      the innermost visible element whose text is exactly <text>
 *   "starts:<text>"    ... whose text starts with <text>
 *   "has:<text>"       ... whose text contains <text>
 * and may be scoped with " >> ": "css:[role=dialog] >> text:Run".
 */
(() => {
  if (window.__m) return;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => {
    if (!el || el.getClientRects().length === 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && Number(cs.opacity) > 0.05;
  };
  const TEXTY =
    "button,a,[role=tab],[role=menuitem],[role=option],[role=treeitem],[role=radio],h1,h2,h3,h4,label,span,p,div,li,th,td,dt,dd,section,aside,nav,header";

  function findIn(root, spec) {
    const i = spec.indexOf(":");
    const kind = spec.slice(0, i);
    const v = spec.slice(i + 1);
    let els = [];
    if (kind === "css") els = [...root.querySelectorAll(v)];
    else if (kind === "tour") els = [...root.querySelectorAll(`[data-tour="${v}"]`)];
    else if (kind === "label") els = [...root.querySelectorAll(`[aria-label="${v}"]`)];
    else {
      const text = (e) => (e.innerText || e.textContent || "").replace(/\s+/g, " ").trim();
      els = [...root.querySelectorAll(TEXTY)].filter((e) => {
        const t = text(e);
        return kind === "text" ? t === v : kind === "starts" ? t.startsWith(v) : t.includes(v);
      });
      els = els.filter((e) => !els.some((o) => o !== e && e.contains(o)));
    }
    return els.filter(visible);
  }

  function find(spec) {
    if (spec instanceof Element) return spec;
    const parts = spec.split(" >> ");
    let roots = [document];
    for (const part of parts) {
      const next = [];
      for (const r of roots) next.push(...findIn(r, part));
      roots = next;
      if (!roots.length) return null;
    }
    return roots[0] || null;
  }

  async function waitFor(spec, timeout = 20000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      const el = typeof spec === "function" ? spec() : find(spec);
      if (el) return el;
      await sleep(100);
    }
    throw new Error("Not found: " + spec);
  }

  /** A press: pointer down and up, then click (Radix menus open on pointer down). */
  async function click(spec, wait = 350) {
    const el = await waitFor(spec);
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    el.dispatchEvent(new PointerEvent("pointerdown", at));
    el.dispatchEvent(new MouseEvent("mousedown", at));
    el.dispatchEvent(new PointerEvent("pointerup", at));
    el.dispatchEvent(new MouseEvent("mouseup", at));
    el.click();
    await sleep(wait);
    return el;
  }

  /** Just a click event (for buttons that react badly to pointer down). */
  async function press(spec, wait = 350) {
    const el = await waitFor(spec);
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
    el.click();
    await sleep(wait);
    return el;
  }

  /** Choose an option of a Radix select, by the start of its text. */
  async function pick(trigger, option, wait = 600) {
    const t = await waitFor(trigger);
    t.focus();
    t.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await sleep(400);
    const o = await waitFor(() =>
      [...document.querySelectorAll("[role=option]")].find((x) => x.textContent.trim().startsWith(option)),
    );
    o.click();
    await sleep(wait);
  }

  /** Open a Radix select and leave it open. */
  async function openSelect(trigger) {
    const t = await waitFor(trigger);
    t.focus();
    t.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await sleep(500);
  }

  async function type(spec, value) {
    const el = await waitFor(spec);
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    await sleep(200);
  }

  /** Rest the pointer on an element (shows its hover tip after the delay). */
  async function hover(spec, wait = 700) {
    const el = await waitFor(spec);
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, pointerType: "mouse", clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    el.dispatchEvent(new PointerEvent("pointerover", at));
    el.dispatchEvent(new PointerEvent("pointermove", at));
    el.dispatchEvent(new MouseEvent("mouseover", at));
    el.dispatchEvent(new MouseEvent("mousemove", at));
    await sleep(wait);
  }

  /** Move the pointer over a plot at a fraction of its width and height (reads a value). */
  async function hoverAt(spec, fx, fy, wait = 500) {
    const el = await waitFor(spec);
    const r = el.getBoundingClientRect();
    const at = { bubbles: true, pointerType: "mouse", clientX: r.left + r.width * fx, clientY: r.top + r.height * fy };
    const target = document.elementFromPoint(at.clientX, at.clientY) || el;
    for (const type of ["pointerover", "pointerenter", "pointermove"]) target.dispatchEvent(new PointerEvent(type, at));
    for (const type of ["mouseover", "mouseenter", "mousemove"]) target.dispatchEvent(new MouseEvent(type, at));
    await sleep(wait);
  }

  function key(k, target = document.activeElement || document.body) {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  }

  function rect(spec, pad = 0) {
    const el = find(spec);
    if (!el) throw new Error("No rect: " + spec);
    const r = el.getBoundingClientRect();
    const x = Math.max(0, Math.floor(r.left - pad));
    const y = Math.max(0, Math.floor(r.top - pad));
    return {
      x,
      y,
      width: Math.min(window.innerWidth - x, Math.ceil(r.width + 2 * pad)),
      height: Math.min(window.innerHeight - y, Math.ceil(r.height + 2 * pad)),
    };
  }

  /* ── Markers: a pink ring round a control and a numbered badge ── */
  const PINK = "#FF3D8B";
  function layer() {
    let l = document.getElementById("manual-marks");
    if (!l) {
      l = document.createElement("div");
      l.id = "manual-marks";
      l.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647;";
      document.body.appendChild(l);
    }
    return l;
  }
  function clear() {
    document.getElementById("manual-marks")?.remove();
    document.querySelectorAll("[role=tooltip]").forEach(() => {});
  }
  /**
   * specs: [{ t: target, n: 1, pad: 4, at: "tl" | "tr" | "bl" | "br" | "l" | "r", label: "optional text", ring: true }]
   */
  function mark(specs) {
    const l = layer();
    for (const s of specs) {
      const el = find(s.t);
      if (!el) throw new Error("Mark target not found: " + s.t);
      const r = el.getBoundingClientRect();
      const pad = s.pad ?? 4;
      if (s.ring !== false) {
        const ring = document.createElement("div");
        ring.style.cssText = `position:fixed;left:${r.left - pad}px;top:${r.top - pad}px;width:${r.width + 2 * pad}px;height:${r.height + 2 * pad}px;border:3px solid ${PINK};border-radius:${s.radius ?? 8}px;box-shadow:0 0 0 2px rgba(0,0,0,0.55), 0 0 18px rgba(255,61,139,0.45);`;
        l.appendChild(ring);
      }
      const size = 26;
      const at = s.at || "tl";
      let bx = r.left - pad - size / 2;
      let by = r.top - pad - size / 2;
      if (at === "tr") bx = r.right + pad - size / 2;
      if (at === "bl") by = r.bottom + pad - size / 2;
      if (at === "br") {
        bx = r.right + pad - size / 2;
        by = r.bottom + pad - size / 2;
      }
      if (at === "l") {
        bx = r.left - pad - size - 6;
        by = r.top + r.height / 2 - size / 2;
      }
      if (at === "r") {
        bx = r.right + pad + 6;
        by = r.top + r.height / 2 - size / 2;
      }
      bx = Math.max(2, Math.min(bx, window.innerWidth - size - 2));
      by = Math.max(2, Math.min(by, window.innerHeight - size - 2));
      const badge = document.createElement("div");
      badge.textContent = String(s.n);
      badge.style.cssText = `position:fixed;left:${bx}px;top:${by}px;width:${size}px;height:${size}px;border-radius:50%;background:${PINK};color:#fff;font:700 14px/26px "IBM Plex Sans",system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px #0A0E10, 0 2px 6px rgba(0,0,0,0.6);`;
      l.appendChild(badge);
      if (s.label) {
        const tag = document.createElement("div");
        tag.textContent = s.label;
        tag.style.cssText = `position:fixed;left:${bx + size + 6}px;top:${by + 2}px;padding:2px 8px;border-radius:6px;background:${PINK};color:#fff;font:600 13px/18px "IBM Plex Sans",system-ui,sans-serif;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.6);`;
        l.appendChild(tag);
      }
    }
  }

  window.__m = { sleep, find, waitFor, click, press, pick, openSelect, type, hover, hoverAt, key, rect, mark, clear };
})();
