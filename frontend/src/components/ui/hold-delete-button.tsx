import * as React from "react";
import { Trash2, Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

interface HoldDeleteButtonProps {
  onDelete: () => void | Promise<void>;
  holdDuration?: number;
  disabled?: boolean;
  disabledMessage?: string;
  className?: string;
  /**
   * What is being deleted, e.g. `run "HVAC #3"`. Used for the accessible name
   * and for the keyboard confirmation dialog.
   */
  label?: string;
  /** Lets a roving-tabindex container (the file tree) keep it out of the tab order. */
  tabIndex?: number;
}

type HoldState = "idle" | "holding" | "deleting" | "deleted" | "hint" | "denied";

/**
 * Delete by holding the pointer down (a ring fills in `alert`), or by pressing
 * Enter, which asks in a dialog instead. A quick click explains the gesture
 * rather than doing nothing.
 */
export function HoldDeleteButton({
  onDelete,
  holdDuration = 3000,
  disabled = false,
  disabledMessage,
  className,
  label,
  tabIndex,
}: HoldDeleteButtonProps) {
  const [state, setState] = React.useState<HoldState>("idle");
  const [progress, setProgress] = React.useState(0);
  /* Pointer users hold; keyboard users confirm. Holding a key down is not a
     reliable gesture (key repeat and sticky keys differ per platform), so the
     keyboard path gets an explicit dialog instead. */
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const holdTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const progressRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const resetRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const startTimeRef = React.useRef(0);

  const cleanup = () => {
    if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
    if (progressRef.current) clearInterval(progressRef.current);
  };

  React.useEffect(
    () => () => {
      cleanup();
      if (resetRef.current) clearTimeout(resetRef.current);
    },
    [],
  );

  const settleAfter = (next: HoldState, ms: number) => {
    setState(next);
    if (resetRef.current) clearTimeout(resetRef.current);
    resetRef.current = setTimeout(() => setState("idle"), ms);
  };

  const runDelete = async () => {
    setState("deleting");
    setProgress(100);
    try {
      await onDelete();
    } catch (err) {
      console.error("Delete failed:", err);
    }
    settleAfter("deleted", 1500);
  };

  const startHolding = () => {
    if (state !== "idle" && state !== "hint") return;
    if (disabled) {
      settleAfter("denied", 2500);
      return;
    }
    setState("holding");
    setProgress(0);
    startTimeRef.current = Date.now();

    progressRef.current = setInterval(() => {
      const elapsed = Date.now() - startTimeRef.current;
      const pct = Math.min((elapsed / holdDuration) * 100, 100);
      setProgress(pct);
      if (pct >= 100 && progressRef.current) clearInterval(progressRef.current);
    }, 30);

    holdTimerRef.current = setTimeout(() => { void runDelete(); }, holdDuration);
  };

  const cancelHolding = () => {
    if (state !== "holding") return;
    cleanup();
    setProgress(0);
    // Released almost at once: say how the button works instead of nothing.
    if (Date.now() - startTimeRef.current < 600) settleAfter("hint", 1800);
    else setState("idle");
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat || (state !== "idle" && state !== "hint")) return;
    if (disabled) {
      settleAfter("denied", 2500);
      return;
    }
    setConfirmOpen(true);
  };

  const accessibleName = disabled
    ? (disabledMessage ?? "Delete (not available)")
    : label
      ? `Delete ${label}: hold to delete, or press Enter to confirm`
      : "Delete: hold to delete, or press Enter to confirm";

  const bubble =
    state === "hint" ? "Hold to delete" : state === "denied" ? (disabledMessage ?? "Not available") : null;

  return (
    <div className={cn("relative inline-flex items-center", className)}>
      {bubble && (
        <span
          role="status"
          className="ui-chip pointer-events-none absolute right-full mr-1 shadow-pop text-ink"
        >
          {bubble}
        </span>
      )}
      <button
        type="button"
        onMouseDown={startHolding}
        onMouseUp={cancelHolding}
        onMouseLeave={cancelHolding}
        onTouchStart={startHolding}
        onTouchEnd={cancelHolding}
        onKeyDown={handleKeyDown}
        onClick={(e) => e.stopPropagation()}
        disabled={state === "deleting"}
        aria-label={accessibleName}
        title="Delete"
        data-tip={
          disabled
            ? disabledMessage
            : "Hold the button down until the ring fills to delete, or press Enter to confirm. Undo appears for a few seconds."
        }
        data-tip-keys={disabled ? undefined : "Enter"}
        tabIndex={tabIndex}
        className={cn(
          "ui-icon-btn relative h-6 w-6 select-none",
          (state === "idle" || state === "hint") && "text-ink-3 hover:text-alert",
          (state === "holding" || state === "deleting") && "text-alert hover:text-alert",
          state === "deleted" && "text-good hover:text-good",
          state === "denied" && "text-ink-3",
        )}
      >
        {state === "holding" && (
          <svg className="absolute inset-0 h-full w-full -rotate-90" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="10" fill="none" strokeWidth="1.5" className="stroke-rule-strong" />
            <circle
              cx="12"
              cy="12"
              r="10"
              fill="none"
              strokeWidth="1.5"
              strokeLinecap="round"
              pathLength={100}
              strokeDasharray={`${progress} 100`}
              className="stroke-alert"
            />
          </svg>
        )}
        {state === "deleted" ? (
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </button>

      {/* Keyboard confirmation */}
      <ConfirmDialog
        open={confirmOpen}
        mode="standard"
        title="Delete?"
        tone="danger"
        confirmLabel="Delete"
        cancelLabel="Keep"
        message={label ? `Delete ${label}? Undo appears for a few seconds afterwards.` : "Delete this item? Undo appears for a few seconds afterwards."}
        onClose={() => setConfirmOpen(false)}
        onConfirm={async () => {
          setConfirmOpen(false);
          await runDelete();
        }}
      />
    </div>
  );
}
