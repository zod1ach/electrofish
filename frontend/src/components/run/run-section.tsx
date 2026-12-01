/**
 * Shared layout pieces for the Run Builder.
 *
 * - `RunSection`  one column of the "Set up a run" card: step number + heading.
 * - `RunPanel`    a `ui-card` with a heading row, used by the output tabs.
 * - `KvGrid`      the key/value grammar every run number is shown in: label on
 *                 the left (`ink-2`), value on the right (mono, tabular), unit
 *                 after the value in `ink-3`. Splits itself into 1–3 columns by
 *                 its *own* width, so it reads the same in a narrow column and
 *                 across a 1600 px output area.
 * - `useNodeWidth`  the ResizeObserver hook behind the container-width rules.
 *
 * Text rules: every single-line string truncates and carries a `title`; nothing
 * here is set in capitals, letter-spaced or smaller than `text-meta`.
 */

import { useId, useLayoutEffect, useState, type ReactNode } from "react";
import { phraseCase } from "@/lib/text-case";
import { cn } from "@/lib/utils";

/* ── Container width ── */

/**
 * Width of an element in CSS pixels, kept current with a ResizeObserver. Takes
 * the node from a callback ref (`ref={setNode}`) so it re-measures when the
 * element remounts, and measures synchronously on mount so the first paint
 * already uses the right layout (no one-frame flash from 1 column to 3).
 */
export function useNodeWidth(node: HTMLElement | null): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (!node) return;
    setWidth(node.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width;
      if (typeof next === "number") setWidth((prev) => (Math.abs(prev - next) < 0.5 ? prev : next));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [node]);
  return width;
}

/* ── Setup-card column ── */

export interface RunSectionProps {
  index: number;
  title: string;
  /** Short meta on the right of the heading. Truncates, full text in the tooltip. */
  note?: string;
  children: ReactNode;
  className?: string;
  /** Names the section for the guided tour. */
  dataTour?: string;
}

export function RunSection({ index, title, note, children, className, dataTour }: RunSectionProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} data-tour={dataTour} className={cn("flex min-w-0 flex-col gap-3", className)}>
      <div className="flex h-5 min-w-0 items-center gap-2">
        <span aria-hidden className="ui-num w-3 shrink-0 text-label text-ink-3">
          {index}
        </span>
        <h3 id={headingId} className="ui-heading min-w-0" title={title}>
          {title}
        </h3>
        {note && (
          <span className="ui-meta ui-truncate ml-auto" title={note}>
            {note}
          </span>
        )}
      </div>
      {children}
    </section>
  );
}

/* ── Output panel ── */

export interface RunPanelProps {
  title: string;
  /** Hover help for the title: what the panel holds. */
  tip?: string;
  /** Quiet word before the title, e.g. "Input" before the file name. */
  eyebrow?: string;
  /** Chips straight after the title. */
  badges?: ReactNode;
  /** Quiet text after the title (e.g. a timestamp). */
  meta?: string;
  /** Buttons on the right of the heading row. */
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}

export function RunPanel({
  title,
  tip,
  eyebrow,
  badges,
  meta,
  actions,
  children,
  className,
  bodyClassName,
}: RunPanelProps) {
  return (
    <section className={cn("ui-card min-w-0", className)}>
      <header className="flex h-11 min-w-0 items-center gap-2 border-b border-rule px-4">
        {eyebrow && <span className="shrink-0 whitespace-nowrap text-body text-ink-3">{eyebrow}</span>}
        <h3 className="ui-heading min-w-0" title={title} data-tip={tip}>
          {title}
        </h3>
        {badges}
        {meta && (
          <span className="ui-meta ui-truncate ml-1" title={phraseCase(meta)}>
            {phraseCase(meta)}
          </span>
        )}
        {actions && <div className="ml-auto flex shrink-0 items-center gap-1 pl-2">{actions}</div>}
      </header>
      <div className={cn("min-w-0 px-4 py-1", bodyClassName)}>{children}</div>
    </section>
  );
}

/* ── Key / value ── */

export interface KvItem {
  key: string;
  label: string;
  /** Formatted value, without its unit. */
  value: ReactNode;
  unit?: string;
  /** Tooltip for the value; defaults to "value unit" when `value` is a string. */
  title?: string;
  /** Hover help for the label: what the number means. */
  tip?: string;
  /** Value set in the interface face rather than mono (prose-like values). */
  plain?: boolean;
  /** Colours the value (status-only tokens). */
  tone?: "alert" | "caution" | "good" | "muted";
}

const TONE: Record<NonNullable<KvItem["tone"]>, string> = {
  alert: "text-alert",
  caution: "text-caution",
  good: "text-good",
  muted: "text-ink-3",
};

function KvRow({ item }: { item: KvItem }) {
  const text =
    typeof item.value === "string" || typeof item.value === "number"
      ? [String(item.value), item.unit].filter(Boolean).join(" ")
      : undefined;
  return (
    <div className="flex h-8 min-w-0 items-center gap-4">
      <dt className="min-w-0 flex-1 truncate text-body text-ink-2" title={item.label} data-tip={item.tip}>
        {item.label}
      </dt>
      <dd
        className={cn(
          "min-w-0 max-w-[68%] shrink truncate text-right text-body",
          item.plain ? "" : "ui-num",
          item.tone ? TONE[item.tone] : "text-ink",
        )}
        title={item.title ?? text}
      >
        {item.value}
        {item.unit && <span className="ml-1 text-ink-3">{item.unit}</span>}
      </dd>
    </div>
  );
}

export interface KvGridProps {
  items: KvItem[];
  /** Upper bound on the number of columns (default 3). */
  maxColumns?: number;
  /** Minimum column width in px before another column is added (default 300). */
  minColumnWidth?: number;
  className?: string;
}

/**
 * Key/value rows split into columns by the grid's own width. Each column is a
 * separate list with hairline dividers, so no column ends in a stray rule.
 */
export function KvGrid({ items, maxColumns = 3, minColumnWidth = 300, className }: KvGridProps) {
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const width = useNodeWidth(node);
  const gap = 32;
  const fit = width > 0 ? Math.floor((width + gap) / (minColumnWidth + gap)) : 1;
  const columns = Math.max(1, Math.min(maxColumns, fit, items.length));
  const perColumn = Math.ceil(items.length / columns);
  const chunks = Array.from({ length: columns }, (_, i) =>
    items.slice(i * perColumn, (i + 1) * perColumn),
  ).filter((chunk) => chunk.length > 0);

  return (
    <div
      ref={setNode}
      className={cn("grid min-w-0 gap-x-8", className)}
      style={{ gridTemplateColumns: `repeat(${chunks.length}, minmax(0, 1fr))` }}
    >
      {chunks.map((chunk, i) => (
        <dl key={i} className="min-w-0 divide-y divide-rule">
          {chunk.map((item) => (
            <KvRow key={item.key} item={item} />
          ))}
        </dl>
      ))}
    </div>
  );
}

/* ── Small shared bits ── */

/**
 * "Cable Radius" → "Cable radius". Only plain capitalised words are lowered, so
 * acronyms (HVAC, WMM, B_EARTH_X), symbols and words with digits stay as they are.
 */
export function sentenceCase(text: string): string {
  return text
    .split(" ")
    .map((word, i) => (i > 0 && /^[A-Z][a-z]+$/.test(word) ? word.toLowerCase() : word))
    .join(" ");
}

/** Calm centred message for an empty tab or panel. */
export function RunEmpty({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "flex min-h-[8rem] items-center justify-center rounded-lg border border-dashed border-rule px-6 py-8",
        className,
      )}
    >
      <p className="max-w-[60ch] text-center text-body text-ink-3">{children}</p>
    </div>
  );
}

/** Subheading inside a panel ("Packages", "Swept axes"). */
export function RunSubheading({ children }: { children: string }) {
  return (
    <h4 className="ui-label pb-1 pt-3" title={children}>
      {children}
    </h4>
  );
}
