/**
 * Getting a report out of the app: as an HTML file, or to the printer (which
 * is also how it becomes a PDF).
 *
 * Printing goes through a hidden iframe in this page rather than a new
 * window: the desktop app lets a page open windows only on its own origin,
 * and a `blob:` or `data:` window may be refused, while an iframe's
 * `print()` opens the ordinary print dialog with "Save as PDF" among the
 * printers.
 */

import { slug } from "@/lib/plot-ops";

/** `<run name>-report.html`. */
export function reportFileName(runName: string): string {
  return `${slug(runName)}-report.html`;
}

/** Size of the document in bytes, as saved (UTF-8). */
export function htmlBytes(html: string): number {
  return new TextEncoder().encode(html).length;
}

/** "4.2 MB", "860 KB". */
export function formatBytes(bytes: number): string {
  if (!(bytes > 0)) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function downloadHtml(html: string, filename: string): void {
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

const FRAME_ID = "em-report-print-frame";
/** A print frame left behind (a print dialog that never reported closing) goes after this long. */
const FRAME_LIFETIME_MS = 10 * 60 * 1000;

/**
 * Open the print dialog on `html`. Resolves once the dialog has been asked
 * for; the frame removes itself after printing.
 */
export function printHtml(html: string): Promise<void> {
  document.getElementById(FRAME_ID)?.remove();
  const frame = document.createElement("iframe");
  frame.id = FRAME_ID;
  frame.title = "Report for printing";
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  Object.assign(frame.style, {
    position: "fixed",
    right: "0",
    bottom: "0",
    width: "0",
    height: "0",
    border: "0",
    opacity: "0",
    pointerEvents: "none",
  });
  return new Promise<void>((resolve, reject) => {
    frame.addEventListener(
      "load",
      () => {
        const win = frame.contentWindow;
        if (!win) {
          frame.remove();
          reject(new Error("The print view could not be opened."));
          return;
        }
        const remove = () => setTimeout(() => frame.remove(), 1000);
        win.addEventListener("afterprint", remove, { once: true });
        setTimeout(() => frame.remove(), FRAME_LIFETIME_MS);
        try {
          win.focus();
          win.print();
          resolve();
        } catch (e) {
          frame.remove();
          reject(e instanceof Error ? e : new Error("The print dialog could not be opened."));
        }
      },
      { once: true },
    );
    frame.srcdoc = html;
    document.body.appendChild(frame);
  });
}
