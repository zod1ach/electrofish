/**
 * "About this model" — the long form of an analysis.
 *
 * The dropdown's one-line `description` says what the analysis *produces*. This
 * panel says how it gets there, what it assumes, and what nobody has cited yet.
 * Its content lives on the `AnalysisDef` (`lib/analyses.ts`) and is written from
 * `docs/models.md`, so the app and the document say the same thing.
 *
 * Two pieces, so the text gets a readable measure: a quiet toggle under the
 * Analysis dropdown (`AboutModelToggle`), and the panel itself
 * (`AboutModelPanel`), which the setup card renders across its full width
 * rather than inside a one-third column. Closed by default.
 *
 * Deliberately plain about missing citations. `docs/models.md` leaves every
 * reference block as a TODO, and those TODOs are surfaced here as "Reference
 * not yet supplied by the physics authors" rather than filled with a plausible
 * guess: a fabricated citation in a research tool is worse than none.
 */

import { useState } from "react";
import { BookOpen, ChevronDown, ChevronRight, ExternalLink, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { useNodeWidth } from "@/components/run/run-section";
import type { AnalysisDef } from "@/lib/analyses";

/** True when the analysis has anything to show in the panel. */
export function hasAboutContent(analysis: AnalysisDef | null | undefined): analysis is AnalysisDef {
  if (!analysis) return false;
  return (
    !!analysis.method ||
    (analysis.assumptions?.length ?? 0) > 0 ||
    (analysis.references?.length ?? 0) > 0
  );
}

/* ── Toggle ── */

export interface AboutModelToggleProps {
  analysis: AnalysisDef | null | undefined;
  open: boolean;
  onToggle: () => void;
  /** id of the panel element, for `aria-controls`. */
  controls: string;
}

export function AboutModelToggle({ analysis, open, onToggle, controls }: AboutModelToggleProps) {
  // Nothing written for this analysis yet: no affordance rather than a toggle
  // that opens on an empty box.
  if (!hasAboutContent(analysis)) return null;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-controls={controls}
      data-tip={
        open
          ? "Hide the notes on this model."
          : "Show how this analysis computes its results, its assumptions and its references."
      }
      className="ui-btn ui-btn-ghost ui-btn-sm -ml-2.5 self-start"
    >
      {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
      About this model
    </button>
  );
}

/* ── Panel ── */

function PanelHeading({ children }: { children: string }) {
  return (
    <h4 className="ui-label" title={children}>
      {children}
    </h4>
  );
}

function Bullets({ lines, muted = false }: { lines: React.ReactNode[]; muted?: boolean }) {
  return (
    <ul className="space-y-1.5">
      {lines.map((line, i) => (
        <li
          key={i}
          className={cn("flex gap-2 text-body", muted ? "text-ink-3" : "text-ink-2")}
        >
          <span aria-hidden className="shrink-0 text-ink-3">
            –
          </span>
          <span className="min-w-0">{line}</span>
        </li>
      ))}
    </ul>
  );
}

export interface AboutModelPanelProps {
  analysis: AnalysisDef | null | undefined;
  id: string;
  onClose: () => void;
  className?: string;
}

export function AboutModelPanel({ analysis, id, onClose, className }: AboutModelPanelProps) {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const width = useNodeWidth(node);
  if (!hasAboutContent(analysis)) return null;

  const method = analysis.method;
  const assumptions = analysis.assumptions ?? [];
  const references = analysis.references ?? [];
  const twoColumns = width >= 900 && assumptions.length > 0;

  return (
    <div ref={setNode} id={id} className={cn("ui-well min-w-0", className)}>
      <div className="flex h-10 min-w-0 items-center gap-2 border-b border-rule pl-4 pr-2">
        <BookOpen className="h-4 w-4 shrink-0 text-ink-3" aria-hidden />
        <span className="ui-heading min-w-0" title={`About this model: ${analysis.label}`}>
          About this model
        </span>
        <span className="ui-meta ui-truncate" title={analysis.label}>
          {analysis.label}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="ui-icon-btn ml-auto"
          aria-label="Close about this model"
          title="Close"
          data-tip="Hide the notes on this model."
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div
        className={cn(
          "grid gap-x-10 gap-y-5 p-4",
          twoColumns ? "grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" : "grid-cols-1",
        )}
      >
        <div className="min-w-0 space-y-5">
          {method && (
            <section className="space-y-1.5">
              <PanelHeading>Method</PanelHeading>
              <p className="max-w-[72ch] text-body text-ink-2">{method}</p>
            </section>
          )}
          {references.length > 0 && (
            <section className="space-y-1.5">
              <PanelHeading>References</PanelHeading>
              <Bullets
                muted
                lines={references.map((ref) =>
                  ref.url ? (
                    <a
                      href={ref.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-start gap-1 rounded text-ink-2 underline decoration-rule-strong underline-offset-2 hover:text-ink"
                    >
                      <span>{ref.text}</span>
                      <ExternalLink className="mt-[3px] h-3 w-3 shrink-0" />
                    </a>
                  ) : (
                    ref.text
                  ),
                )}
              />
            </section>
          )}
        </div>

        {assumptions.length > 0 && (
          <section className="min-w-0 space-y-1.5">
            <PanelHeading>Assumptions</PanelHeading>
            <Bullets lines={assumptions} />
          </section>
        )}
      </div>
    </div>
  );
}
