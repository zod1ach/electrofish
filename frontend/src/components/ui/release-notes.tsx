import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { sanitizeNotesHtml } from "@/lib/updates";

/**
 * A release's notes: HTML from the desktop shell, sanitised once more here,
 * in a scrolling well. Links carry target="_blank", which the desktop shell
 * turns into the system browser.
 */
export function ReleaseNotes({ html, className, label }: { html: string | null | undefined; className?: string; label: string }) {
  const safe = useMemo(() => sanitizeNotesHtml(html ?? ""), [html]);
  if (!safe) {
    return <p className={cn("ui-help", className)}>No release notes came with this version.</p>;
  }
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      data-tip-off
      className={cn(
        "ui-well overflow-y-auto px-3 py-2 text-body text-ink-2",
        "[&_a]:text-ink [&_a]:underline [&_a:hover]:text-signal",
        "[&_blockquote]:my-2 [&_blockquote]:border-l-2 [&_blockquote]:border-rule-strong [&_blockquote]:pl-3",
        "[&_code]:rounded-sm [&_code]:bg-raised [&_code]:px-1 [&_code]:font-mono [&_code]:text-label",
        "[&_h1]:mb-1 [&_h1]:mt-3 [&_h1]:text-title [&_h1]:text-ink",
        "[&_h2]:mb-1 [&_h2]:mt-3 [&_h2]:text-heading [&_h2]:font-medium [&_h2]:text-ink",
        "[&_h3]:mb-1 [&_h3]:mt-3 [&_h3]:text-heading [&_h3]:text-ink",
        "[&_h4]:mb-1 [&_h4]:mt-2 [&_h4]:text-body [&_h4]:font-medium [&_h4]:text-ink",
        "[&_hr]:my-3 [&_hr]:border-rule",
        "[&_li]:my-0.5 [&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-5",
        "[&_p]:my-1.5 [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-sunken [&_pre]:p-2",
        "[&_strong]:font-medium [&_strong]:text-ink [&_b]:font-medium [&_b]:text-ink",
        "[&>:first-child]:mt-0",
        className,
      )}
      // The HTML is reduced to a few tags without attributes (except https links) twice: in the shell and above.
      dangerouslySetInnerHTML={{ __html: safe }}
    />
  );
}
