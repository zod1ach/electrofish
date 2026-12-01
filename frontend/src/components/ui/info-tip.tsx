import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

/** Widest the bubble grows, and its gap from the viewport edge (px). */
const BUBBLE_MAX = 320;
const EDGE = 8;

/**
 * A small info button next to a field's label that opens a short explanation
 * (a "toggletip"). Click or Enter/Space opens and closes it; Escape, a click
 * elsewhere or moving focus away closes it. The text is also put in a polite
 * live region beside the button, so a screen reader reads it when it opens.
 *
 * The bubble is drawn in `document.body`, below the button (above it when
 * there is no room), kept inside the viewport, and sits above dialogs.
 */
export function InfoTip({
  label,
  unit,
  text,
  className,
}: {
  /** What it explains, e.g. "Lay length". */
  label: string;
  /** Shown after the label in the bubble's heading. */
  unit?: string;
  /** The explanation: plain prose. */
  text: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const id = useId();

  /* Place the bubble once it has a size; again on resize. */
  useLayoutEffect(() => {
    if (!open) {
      setPlace(null);
      return;
    }
    const position = () => {
      const button = buttonRef.current?.getBoundingClientRect();
      const bubble = bubbleRef.current?.getBoundingClientRect();
      if (!button || !bubble) return;
      const left = Math.max(EDGE, Math.min(button.left - 10, window.innerWidth - bubble.width - EDGE));
      const below = button.bottom + 6;
      const top = below + bubble.height > window.innerHeight - EDGE ? Math.max(EDGE, button.top - 6 - bubble.height) : below;
      setPlace({ top, left });
    };
    position();
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  }, [open]);

  /* Escape (before a dialog sees it), a click elsewhere, or scrolling closes it. */
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node;
      if (buttonRef.current?.contains(target) || bubbleRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (bubbleRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  const heading = unit ? `${label} (${unit})` : label;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        aria-label={`About ${label}`}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        title={open ? undefined : `About ${label}`}
        data-tip={open ? undefined : "Click to read what this setting means and how it is used"}
        onClick={() => setOpen((v) => !v)}
        onBlur={(e) => {
          if (!bubbleRef.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
        }}
        className={cn(
          "ui-icon-btn h-4 w-4 rounded-sm text-ink-3 hover:bg-transparent hover:text-ink",
          open && "text-ink",
          className,
        )}
      >
        <Info className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      <span role="status" aria-live="polite" className="sr-only">
        {open ? `${heading}. ${text}` : ""}
      </span>
      {open &&
        createPortal(
          <div
            ref={bubbleRef}
            id={id}
            aria-hidden="true"
            style={{
              top: place?.top ?? -9999,
              left: place?.left ?? -9999,
              maxWidth: `min(${BUBBLE_MAX}px, calc(100vw - ${EDGE * 2}px))`,
            }}
            className="ui-card fixed z-[100] px-3 py-2 shadow-pop"
          >
            <p className="text-label font-medium text-ink">{heading}</p>
            <p className="mt-0.5 text-body text-ink-2">{text}</p>
          </div>,
          document.body,
        )}
    </>
  );
}
