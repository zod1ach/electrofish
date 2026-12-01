/**
 * Shared wizard chrome: the header X, the stepper, the footer (Back + the
 * step's primary action) and the combination counter.
 *
 * Kept in one place so every step of the batch wizard closes, steps back and
 * reports its size with the same affordance.
 */

import type { ReactNode } from "react";
import { ArrowLeft, Check, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { BATCH_CAP } from "@/lib/shared-param-defs";
import { formatBytes } from "@/lib/sweep-utils";

/** Header close button — top-right of a wizard or form panel. */
export function WizardCloseButton({
  onClose,
  className,
  label = "Close",
  tip = "Leaves this panel without saving anything.",
}: {
  onClose: () => void;
  className?: string;
  label?: string;
  /** Hover help: what closing does here. */
  tip?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClose}
      aria-label={label}
      title={label}
      data-tip={tip}
      className={cn("ui-icon-btn h-8 w-8", className)}
    >
      <X className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}

/** Footer back button — sits to the left of the step's primary action. */
export function WizardBackButton({
  onBack,
  className,
  label = "Back",
}: {
  onBack: () => void;
  className?: string;
  label?: string;
}) {
  return (
    <button
      type="button"
      onClick={onBack}
      className={cn("ui-btn ui-btn-ghost", className)}
      data-tip="Returns to the previous step. What you have entered so far is kept."
    >
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      {label}
    </button>
  );
}

/** Footer: information on the left, Back + the primary action bottom-right. */
export function WizardFooter({
  onBack,
  info,
  children,
}: {
  onBack?: () => void;
  info?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mt-4 flex min-w-0 items-center justify-between gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-2">{info}</div>
      <div className="flex shrink-0 items-center gap-2">
        {onBack && <WizardBackButton onBack={onBack} />}
        {children}
      </div>
    </div>
  );
}

/* ── Stepper ── */

export const WIZARD_STEPS = ["Name", "Type", "Sweeps", "Review"] as const;

/**
 * 1 Name · 2 Type · 3 Sweeps · 4 Review. Never wraps: at narrow widths the
 * step names truncate (full name in the tooltip) and the numbers stay.
 * Visited steps are buttons that go back to them.
 */
export function WizardStepper({
  step,
  onGoTo,
  names = WIZARD_STEPS,
}: {
  step: number;
  onGoTo: (step: 1 | 2 | 3 | 4) => void;
  names?: readonly string[];
}) {
  return (
    <ol className="flex min-w-0 items-center gap-2" aria-label="Batch wizard steps">
      {names.map((name, i) => {
        const n = (i + 1) as 1 | 2 | 3 | 4;
        const current = n === step;
        const visited = n < step;
        const last = i === names.length - 1;
        return (
          <li key={name} className={cn("flex min-w-0 items-center gap-2", !last && "flex-1")}>
            <button
              type="button"
              disabled={!visited}
              onClick={() => visited && onGoTo(n)}
              aria-current={current ? "step" : undefined}
              title={visited ? `Back to step ${n}: ${name}` : `Step ${n}: ${name}`}
              data-tip={
                visited
                  ? "Goes back to this step to change it. Later steps keep their settings."
                  : current
                    ? "The step you are on now."
                    : "Reached with Next once the steps before it are complete."
              }
              className={cn(
                "group flex min-w-0 items-center gap-2 rounded-md py-1 pr-1 text-label",
                "disabled:cursor-default disabled:opacity-100",
              )}
            >
              <span
                className={cn(
                  "ui-num flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-meta",
                  current && "bg-signal text-signal-ink",
                  visited && "border border-rule-strong bg-raised text-ink group-hover:border-ink-3",
                  !current && !visited && "border border-rule text-ink-3",
                )}
              >
                {visited ? <Check className="h-3 w-3" aria-hidden="true" /> : n}
              </span>
              <span
                className={cn(
                  "min-w-0 truncate whitespace-nowrap",
                  current ? "font-medium text-ink" : visited ? "text-ink-2 group-hover:text-ink" : "text-ink-3",
                )}
              >
                {name}
              </span>
            </button>
            {!last && <span aria-hidden="true" className={cn("h-px min-w-3 flex-1", visited ? "bg-rule-strong" : "bg-rule")} />}
          </li>
        );
      })}
    </ol>
  );
}

/* ── Combination counter ── */

export type CapStatus = "empty" | "ok" | "large" | "very-large" | "blocked";

export function capStatusOf(total: number): CapStatus {
  if (total <= 0) return "empty";
  if (total > BATCH_CAP.MAX) return "blocked";
  if (total > BATCH_CAP.AMBER) return "very-large";
  if (total > BATCH_CAP.GREEN) return "large";
  return "ok";
}

const STATUS_TEXT: Record<Exclude<CapStatus, "empty">, string> = {
  ok: "Within limits",
  large: "Large batch",
  "very-large": "Very large batch",
  blocked: `Over the ${BATCH_CAP.MAX}-file limit`,
};

const STATUS_CHIP: Record<CapStatus, string> = {
  empty: "",
  ok: "bg-good/10 text-good",
  large: "bg-caution/10 text-caution",
  "very-large": "bg-alert/10 text-alert",
  blocked: "bg-alert/15 text-alert",
};

/**
 * "9 files · ≈ 90.0 KB · Within limits" — the chip is coloured good (≤ 100),
 * caution (≤ 250) or alert (≤ 500, and over the 500 cap, which blocks Next).
 * With nothing to generate, `zeroReason` says what is missing.
 */
export function ComboCounter({
  total,
  sizeBytes,
  zeroReason,
}: {
  total: number;
  sizeBytes: number;
  zeroReason?: string | null;
}) {
  const status = capStatusOf(total);
  const note = status === "empty" ? (zeroReason ?? "Nothing to generate yet") : STATUS_TEXT[status];
  return (
    <div className="flex min-w-0 items-center gap-2 text-meta" aria-live="polite">
      <span
        className={cn("ui-chip ui-num", STATUS_CHIP[status])}
        title={`${total} file${total === 1 ? "" : "s"} will be generated`}
        data-tip={`Files this batch will create, one per run. Green is up to ${BATCH_CAP.GREEN}, amber up to ${BATCH_CAP.AMBER}, red up to ${BATCH_CAP.MAX}, and over ${BATCH_CAP.MAX} cannot be generated.`}
      >
        {total} file{total === 1 ? "" : "s"}
      </span>
      {total > 0 && (
        <span
          className="ui-num shrink-0 text-ink-3"
          data-tip="Rough disk space the generated files will take in the project. Results from running them add more."
        >
          ≈ {formatBytes(sizeBytes)}
        </span>
      )}
      <span
        className={cn("min-w-0 truncate", status === "blocked" ? "text-alert" : "text-ink-3")}
        title={note}
        data-tip={
          status === "empty"
            ? "What is still needed before the batch has any files to generate."
            : status === "blocked"
              ? `Too many files. Narrow a range, use a larger step or untick a parameter to get to ${BATCH_CAP.MAX} or fewer.`
              : "How the batch size compares with the limits. Larger batches take longer to generate and run."
        }
      >
        {note}
      </span>
    </div>
  );
}
