import { useEffect, useId, useRef, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { motion, MotionConfig } from "motion/react";
import { cn } from "@/lib/utils";

/**
 * The one modal frame: `ui-card` + `shadow-pop`, a `ui-title`
 * header, a scrolling body and a right-aligned footer (ghost Cancel, then
 * the primary action).
 *
 * Rendered into `document.body` so a transformed ancestor (a tree row, an
 * animated panel) can never become its containing block. Escape closes only
 * the top-most open modal; focus moves in on open, is kept inside while open,
 * and returns to where it was on close.
 */

const SIZES = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-lg",
} as const;

/** Open modals, bottom → top. Only the top one reacts to Escape. */
const openStack: string[] = [];

const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** One short line under the title (prose, may wrap). */
  description?: ReactNode;
  children?: ReactNode;
  /** Footer actions, already in order: ghost Cancel first, primary last. */
  footer?: ReactNode;
  size?: keyof typeof SIZES;
  /** Confirmations opened from inside another modal sit above it. */
  layer?: "base" | "top";
  /** Hide the corner close button (dialogs whose footer already has Cancel). */
  hideClose?: boolean;
  /** Wraps body and footer in a `<form>`; give the primary button `type="submit"`. */
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
  /** Extra classes for the card (e.g. a fixed height). */
  className?: string;
}

export function ModalShell({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = "md",
  layer = "base",
  hideClose = false,
  onSubmit,
  className,
}: ModalShellProps) {
  const id = useId();
  const titleId = `${id}-title`;
  const descId = `${id}-desc`;
  const cardRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  /* Stack membership, Escape, focus in / focus back. */
  useEffect(() => {
    if (!open) return;
    openStack.push(id);
    const previouslyFocused = document.activeElement as HTMLElement | null;

    const onKey = (e: KeyboardEvent) => {
      // A Radix select or menu inside the dialog consumes its own Escape (and
      // marks it handled); only an unhandled Escape closes the top-most modal.
      if (e.key !== "Escape" || e.defaultPrevented || openStack[openStack.length - 1] !== id) return;
      e.stopPropagation();
      onCloseRef.current();
    };
    document.addEventListener("keydown", onKey);

    // After mount: respect an `autoFocus` child, otherwise focus the card.
    const raf = requestAnimationFrame(() => {
      const card = cardRef.current;
      if (card && !card.contains(document.activeElement)) card.focus();
    });

    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("keydown", onKey);
      const at = openStack.lastIndexOf(id);
      if (at >= 0) openStack.splice(at, 1);
      if (previouslyFocused && document.contains(previouslyFocused)) previouslyFocused.focus();
    };
  }, [open, id]);

  if (!open) return null;

  /* Keep Tab inside the card. */
  const trapTab = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab" || !cardRef.current) return;
    const nodes = [...cardRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (n) => n.offsetParent !== null,
    );
    if (nodes.length === 0) {
      e.preventDefault();
      return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === cardRef.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  const body = (
    <>
      {children && <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>}
      {footer && (
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-rule px-4 py-3">
          {footer}
        </div>
      )}
    </>
  );

  return createPortal(
    <MotionConfig reducedMotion="user">
      <div
        className={cn(
          "fixed inset-0 flex items-center justify-center p-4",
          layer === "top" ? "z-[90]" : "z-[80]",
        )}
      >
        <motion.div
          className="absolute inset-0 bg-abyss/75"
          onClick={() => onCloseRef.current()}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.15, ease: "easeOut" }}
          aria-hidden="true"
        />
        <motion.div
          ref={cardRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={description ? descId : undefined}
          tabIndex={-1}
          onKeyDown={trapTab}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.16, ease: "easeOut" }}
          className={cn(
            "ui-card relative flex max-h-[min(86vh,760px)] w-full flex-col shadow-pop outline-none",
            SIZES[size],
            className,
          )}
        >
          <div className="flex shrink-0 items-start gap-3 px-4 pb-3 pt-4">
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="ui-title" title={title}>
                {title}
              </h2>
              {description && (
                <p id={descId} className="ui-help mt-0.5 max-w-[60ch]">
                  {description}
                </p>
              )}
            </div>
            {!hideClose && (
              <button
                type="button"
                onClick={() => onCloseRef.current()}
                className="ui-icon-btn -mr-1 -mt-0.5"
                aria-label="Close"
                title="Close"
                data-tip="Close this dialog without saving anything in it"
                data-tip-keys="Esc"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
          {onSubmit ? (
            <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
              {body}
            </form>
          ) : (
            body
          )}
        </motion.div>
      </div>
    </MotionConfig>,
    document.body,
  );
}
