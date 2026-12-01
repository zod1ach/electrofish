import { useElementWidth } from "@/components/plot/use-element-width";
import { fitHints, type GestureHint, type HintLine } from "@/lib/gesture-hints";
import { cn } from "@/lib/utils";

/**
 * A line of gesture hints — `[Scroll] Zoom   [Drag] Pan` — fitted to the room
 * it has (the least important hints give way first), with an optional
 * sentence in front of them.
 *
 * Give `width` when the caller already measures the space; otherwise the line
 * measures itself.
 */
export function GestureHints({
  note,
  hints,
  width,
  className,
}: {
  note?: string;
  hints: GestureHint[];
  width?: number;
  className?: string;
}) {
  const [ref, measured] = useElementWidth<HTMLSpanElement>();
  const line: HintLine = fitHints({ note, hints }, width ?? measured);
  const label = [note, ...hints.map((h) => `${h.gesture}: ${h.action}`)].filter(Boolean).join(". ");
  return (
    <span
      ref={width === undefined ? ref : undefined}
      className={cn("flex min-w-0 items-center gap-4 overflow-hidden whitespace-nowrap font-sans text-label text-ink-2", className)}
      title={label}
    >
      {line.note && <span className="min-w-0 truncate">{line.note}</span>}
      {line.hints.map((h) => (
        <span key={`${h.gesture}-${h.action}`} className="inline-flex shrink-0 items-center gap-1.5">
          <kbd className="ui-kbd">{h.gesture}</kbd>
          <span>{h.action}</span>
        </span>
      ))}
    </span>
  );
}
