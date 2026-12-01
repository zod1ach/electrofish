import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { availableSteps, type TourStep } from "@/lib/tour";

const PAD = 6;
const CARD_WIDTH = 340;
const EDGE = 12;

/** The element a step points at, if it is on screen. */
function anchorElement(anchor: string | undefined): HTMLElement | null {
  if (!anchor) return null;
  const el = document.querySelector<HTMLElement>(`[data-tour="${anchor}"]`);
  return el && el.getClientRects().length > 0 ? el : null;
}

/**
 * A walk round the screen: the page dims, one part of it is lit and outlined,
 * and a card beside it says what it is. Steps whose part is not on screen are
 * skipped. Back, Next and Skip (or the arrow keys and Escape) move through it.
 * With one step it is a "show me" for "I want to…".
 */
export function GuidedTour({
  open,
  steps,
  onClose,
  finishLabel = "Finish",
}: {
  open: boolean;
  steps: readonly TourStep[];
  onClose: () => void;
  /** The last step's button. */
  finishLabel?: string;
}) {
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardSize, setCardSize] = useState({ width: CARD_WIDTH, height: 180 });

  // The steps are fixed when the tour opens, so it does not jump about.
  const shown = useMemo(
    () => (open ? availableSteps(steps, (a) => anchorElement(a) !== null) : []),
    [open, steps],
  );
  useEffect(() => {
    if (open) setIndex(0);
  }, [open]);

  const step = shown[index];

  const measure = useCallback(() => {
    const el = anchorElement(step?.anchor);
    setRect(el ? el.getBoundingClientRect() : null);
  }, [step]);

  useLayoutEffect(() => {
    if (!open || !step) return;
    const el = anchorElement(step.anchor);
    el?.scrollIntoView({ block: "nearest", inline: "nearest" });
    measure();
    nextRef.current?.focus();
  }, [open, step, measure]);

  useLayoutEffect(() => {
    const box = cardRef.current?.getBoundingClientRect();
    if (box) setCardSize({ width: box.width, height: box.height });
  }, [step, rect]);

  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, measure]);

  const last = index >= shown.length - 1;
  const next = useCallback(() => (last ? onClose() : setIndex((i) => i + 1)), [last, onClose]);
  const back = useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        next();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        back();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, next, back, onClose]);

  if (!open || !step) return null;

  const lit = rect
    ? {
        left: rect.left - PAD,
        top: rect.top - PAD,
        width: rect.width + 2 * PAD,
        height: rect.height + 2 * PAD,
      }
    : null;
  const card = cardPlace(lit, cardSize);

  return createPortal(
    <div className="fixed inset-0 z-[95]" data-tip-off>
      {lit ? (
        <div
          aria-hidden
          className="pointer-events-none fixed rounded-lg outline outline-2 outline-signal transition-all duration-200"
          style={{ ...lit, boxShadow: "0 0 0 9999px rgba(5, 8, 10, 0.62)" }}
        />
      ) : (
        <div aria-hidden className="fixed inset-0 bg-[rgba(5,8,10,0.62)]" />
      )}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        className="ui-card fixed flex flex-col gap-2 p-4 shadow-xl shadow-black/50"
        style={{ width: CARD_WIDTH, maxWidth: `calc(100vw - ${2 * EDGE}px)`, left: card.left, top: card.top }}
      >
        {shown.length > 1 && (
          <p className="ui-meta">
            Step {index + 1} of {shown.length}
          </p>
        )}
        <h2 id="tour-title" className="text-heading font-medium text-ink">
          {step.title}
        </h2>
        <p id="tour-body" className="text-body leading-relaxed text-ink-2">
          {step.body}
        </p>
        <div className="mt-2 flex items-center gap-2">
          {shown.length > 1 && !last && (
            <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm -ml-2" onClick={onClose} data-tip="Leave the tour. It is in the Help menu whenever you want it.">
              Skip the tour
            </button>
          )}
          <span className="flex-1" />
          {index > 0 && (
            <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={back} data-tip="The previous step" data-tip-keys="←">
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
              Back
            </button>
          )}
          <button
            ref={nextRef}
            type="button"
            className="ui-btn ui-btn-primary ui-btn-sm"
            onClick={next}
            data-tip={last ? "Close the tour" : "The next step"}
            data-tip-keys={last ? "Esc" : "→"}
          >
            {last ? finishLabel : "Next"}
            {!last && <ArrowRight className="h-3.5 w-3.5" aria-hidden />}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Beside the lit part: below it, else above, else to its right or left; in the middle with none. */
function cardPlace(
  lit: { left: number; top: number; width: number; height: number } | null,
  size: { width: number; height: number },
): { left: number; top: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clampX = (x: number) => Math.max(EDGE, Math.min(x, vw - size.width - EDGE));
  const clampY = (y: number) => Math.max(EDGE, Math.min(y, vh - size.height - EDGE));
  if (!lit) return { left: clampX((vw - size.width) / 2), top: clampY((vh - size.height) / 2) };
  const gap = 12;
  if (lit.top + lit.height + gap + size.height <= vh - EDGE) {
    return { left: clampX(lit.left), top: lit.top + lit.height + gap };
  }
  if (lit.top - gap - size.height >= EDGE) {
    return { left: clampX(lit.left), top: lit.top - gap - size.height };
  }
  if (lit.left + lit.width + gap + size.width <= vw - EDGE) {
    return { left: lit.left + lit.width + gap, top: clampY(lit.top) };
  }
  return { left: clampX(lit.left - gap - size.width), top: clampY(lit.top) };
}
