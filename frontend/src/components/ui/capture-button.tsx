import { useEffect, useRef, useState, type ComponentType } from "react";
import { Check, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A button for an asynchronous action that reports what happened: idle →
 * working (spinner + `workingText`) → done (check + `successText`, 2 s) → idle.
 * `minDuration` keeps the working state on screen for at least that long so a
 * fast action still reads as having happened.
 */
interface CaptureButtonProps {
  onCapture: () => Promise<void>;
  text?: string;
  workingText?: string;
  successText?: string;
  minDuration?: number;
  className?: string;
  disabled?: boolean;
  icon?: ComponentType<{ className?: string }>;
  variant?: "primary" | "secondary";
  title?: string;
  /** Hover help: what the action does. */
  tip?: string;
}

export function CaptureButton({
  onCapture,
  text = "Capture",
  workingText = "Working…",
  successText = "Done",
  minDuration = 400,
  className,
  disabled = false,
  icon: Icon,
  variant = "secondary",
  title,
  tip,
}: CaptureButtonProps) {
  const [state, setState] = useState<"idle" | "working" | "success">("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleClick = async () => {
    if (state !== "idle" || disabled) return;
    setState("working");

    const start = Date.now();
    try {
      await onCapture();
    } catch (err) {
      console.error("Capture failed:", err);
    }

    const elapsed = Date.now() - start;
    const remaining = Math.max(0, minDuration - elapsed);

    timerRef.current = setTimeout(() => {
      setState("success");
      timerRef.current = setTimeout(() => setState("idle"), 2000);
    }, remaining);
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={disabled || state !== "idle"}
      title={title}
      data-tip={tip}
      aria-live="polite"
      className={cn(
        "ui-btn",
        variant === "primary" ? "ui-btn-primary" : "ui-btn-secondary",
        state !== "idle" && "disabled:opacity-100",
        className,
      )}
    >
      {state === "working" ? (
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      ) : state === "success" ? (
        <Check className="h-4 w-4 text-good" aria-hidden="true" />
      ) : (
        Icon && <Icon className="h-4 w-4" />
      )}
      <span>{state === "working" ? workingText : state === "success" ? successText : text}</span>
    </button>
  );
}
