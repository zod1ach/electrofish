import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { getHoverHelp, subscribeHoverHelp, tipContent, tipPosition, type TipContent } from "@/lib/hover-help";

/** Rest time before a tip shows, and before the next one once one has shown (ms). */
const DELAY = 450;
const QUICK = 120;
/** Where a hidden native title waits while the styled tip shows it. */
const HELD = "data-tip-title";

/**
 * One layer for the whole app: rest the pointer on any control with a
 * `data-tip` or a `title` (or tab to it with the keyboard) and a short
 * explanation appears beside it. The native tooltip is held back while the
 * styled one shows, and put back afterwards. Turned off from Preferences.
 */
export function TooltipLayer() {
  const enabled = useSyncExternalStore(subscribeHoverHelp, getHoverHelp, getHoverHelp);
  const [tip, setTip] = useState<{ content: TipContent; anchor: DOMRect } | null>(null);

  useEffect(() => {
    if (!enabled) {
      setTip(null);
      return;
    }
    let timer = 0;
    let current: HTMLElement | null = null;
    let lastHidden = 0;

    const restoreTitle = (el: HTMLElement | null) => {
      if (!el) return;
      const held = el.getAttribute(HELD);
      if (held !== null) {
        if (!el.hasAttribute("title")) el.setAttribute("title", held);
        el.removeAttribute(HELD);
      }
    };
    const hide = () => {
      window.clearTimeout(timer);
      if (current) lastHidden = Date.now();
      restoreTitle(current);
      current = null;
      setTip(null);
    };
    const show = (el: HTMLElement) => {
      if (!el.isConnected || el !== current) return;
      const content = contentOf(el);
      if (!content) return;
      setTip({ content, anchor: el.getBoundingClientRect() });
    };
    const begin = (el: HTMLElement, holdTitle: boolean) => {
      current = el;
      if (holdTitle && el.hasAttribute("title")) {
        el.setAttribute(HELD, el.getAttribute("title") ?? "");
        el.removeAttribute("title");
      }
      const wait = Date.now() - lastHidden < 600 ? QUICK : DELAY;
      timer = window.setTimeout(() => show(el), wait);
    };

    const onOver = (e: PointerEvent) => {
      if (e.pointerType === "touch") return;
      const el = targetOf(e.target);
      if (el === current) return;
      hide();
      if (el && !typing(el)) begin(el, true);
    };
    const onOut = (e: PointerEvent) => {
      if (!e.relatedTarget) hide();
    };
    const onFocus = (e: FocusEvent) => {
      const el = targetOf(e.target);
      if (!el || el === current) return;
      hide();
      // Keyboard focus only: a click also focuses, and the tip would follow it.
      if (el.matches(":focus-visible") && !typing(el)) begin(el, false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && current) hide();
    };

    document.addEventListener("pointerover", onOver, true);
    document.addEventListener("pointerout", onOut, true);
    document.addEventListener("pointerdown", hide, true);
    document.addEventListener("focusin", onFocus, true);
    document.addEventListener("focusout", hide, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("wheel", hide, { capture: true, passive: true });
    window.addEventListener("scroll", hide, true);
    window.addEventListener("blur", hide);
    return () => {
      hide();
      document.removeEventListener("pointerover", onOver, true);
      document.removeEventListener("pointerout", onOut, true);
      document.removeEventListener("pointerdown", hide, true);
      document.removeEventListener("focusin", onFocus, true);
      document.removeEventListener("focusout", hide, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("wheel", hide, true);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("blur", hide);
    };
  }, [enabled]);

  if (!tip) return null;
  return createPortal(<Bubble content={tip.content} anchor={tip.anchor} />, document.body);
}

/** The nearest element that explains itself, unless hover help is switched off for that part of the page. */
function targetOf(node: EventTarget | null): HTMLElement | null {
  if (!(node instanceof Element)) return null;
  const el = node.closest<HTMLElement>(`[data-tip],[title],[${HELD}]`);
  if (!el || el.closest("[data-tip-off]") || el instanceof SVGElement) return null;
  return el;
}

/** A text box the viewer is typing in: its tip would sit over what they type. */
function typing(el: HTMLElement): boolean {
  return document.activeElement === el && (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type !== "checkbox" && el.type !== "radio" && el.type !== "range"));
}

function contentOf(el: HTMLElement): TipContent | null {
  const text = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? "" : (el.innerText || el.textContent || "");
  return tipContent({
    tip: el.getAttribute("data-tip"),
    title: el.getAttribute("title") ?? el.getAttribute(HELD),
    ariaLabel: el.getAttribute("aria-label"),
    keys: el.getAttribute("data-tip-keys"),
    text: text.trim(),
    truncated: el.scrollWidth > el.clientWidth + 1 || hasTruncatedChild(el),
  });
}

function hasTruncatedChild(el: HTMLElement): boolean {
  const child = el.querySelector<HTMLElement>(".truncate");
  return !!child && child.scrollWidth > child.clientWidth + 1;
}

function Bubble({ content, anchor }: { content: TipContent; anchor: DOMRect }) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const at = tipPosition(
      { left: anchor.left, top: anchor.top, width: anchor.width, height: anchor.height },
      { width: box.width, height: box.height },
      { width: window.innerWidth, height: window.innerHeight },
    );
    setPlace({ left: at.left, top: at.top });
  }, [anchor, content]);

  return (
    <div
      ref={ref}
      role="tooltip"
      className="pointer-events-none fixed z-[100] max-w-[300px] rounded-md border border-rule-strong bg-raised px-2.5 py-2 text-label text-ink-2 shadow-lg shadow-black/40"
      style={place ? { left: place.left, top: place.top } : { left: -9999, top: 0, visibility: "hidden" }}
    >
      {content.heading && <p className="mb-0.5 font-medium text-ink">{content.heading}</p>}
      <p className="leading-snug">{content.body}</p>
      {content.keys && (
        <p className="mt-1.5 flex flex-wrap items-center gap-1">
          {content.keys.map((key, i) => (
            <span key={`${key}-${i}`} className="ui-kbd">
              {key}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
