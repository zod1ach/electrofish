import type { ReactNode } from "react";
import { Check, CircleAlert, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Save status for the model forms: one calm line in the form header's meta row.
 *
 * Priority: error > saved > saving > unsaved changes. Nothing renders when
 * there is nothing to say.
 */
export interface UnsavedChangesProps {
  className?: string;
  /** There are edits that have not been saved. */
  dirty?: boolean;
  isSaving?: boolean;
  success?: boolean;
  error?: boolean;
  label?: string;
  savingLabel?: string;
  successLabel?: string;
  errorLabel?: string;
}

export function UnsavedChanges({
  className,
  dirty = false,
  isSaving = false,
  success = false,
  error = false,
  label = "Unsaved changes",
  savingLabel = "Saving…",
  successLabel = "Saved",
  errorLabel = "Save failed",
}: UnsavedChangesProps) {
  let content: ReactNode = null;
  if (error) {
    content = (
      <>
        <CircleAlert className="h-3.5 w-3.5 shrink-0 text-alert" aria-hidden="true" />
        <span className="truncate text-alert" title={errorLabel}>{errorLabel}</span>
      </>
    );
  } else if (success) {
    content = (
      <>
        <Check className="h-3.5 w-3.5 shrink-0 text-good" aria-hidden="true" />
        <span className="truncate text-ink-2" title={successLabel}>{successLabel}</span>
      </>
    );
  } else if (isSaving) {
    content = (
      <>
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-ink-3" aria-hidden="true" />
        <span className="truncate text-ink-2" title={savingLabel}>{savingLabel}</span>
      </>
    );
  } else if (dirty) {
    content = (
      <>
        <span className="ui-dot bg-caution" aria-hidden="true" />
        <span className="truncate text-ink-2" title={label} data-tip="Your edits are not saved yet. Press Save to keep them or Discard to drop them.">
          {label}
        </span>
      </>
    );
  }

  return (
    <span
      role="status"
      aria-live="polite"
      className={cn("inline-flex min-w-0 items-center gap-1.5 text-meta", !content && "hidden", className)}
    >
      {content}
    </span>
  );
}
