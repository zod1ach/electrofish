import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { AlertTriangle, FileUp } from "lucide-react";
import { ModalShell } from "@/components/ui/modal-shell";
import type { ImportResult } from "@/lib/local-db";
import { cn } from "@/lib/utils";

/**
 * Importing a project file: the drop target over the Projects page and the
 * dialog that says what came in (or why nothing did).
 */

export type ImportOutcome =
  | { kind: "importing"; fileName: string }
  | { kind: "done"; fileName: string; result: ImportResult }
  | { kind: "failed"; fileName: string; message: string };

/** "3 Files", "1 Batch" — the counts an import reports, as lines for the dialog. */
export function importCountRows(result: ImportResult): { label: string; value: number }[] {
  const counts = result.counts ?? ({} as Partial<ImportResult["counts"]>);
  const rows = [
    { label: "Files", value: counts.files ?? 0 },
    { label: "Batches", value: counts.batch_folders ?? 0 },
    { label: "Runs", value: counts.runs ?? 0 },
  ];
  return rows;
}

export function ImportResultDialog({
  outcome,
  onClose,
  onOpenProject,
}: {
  outcome: ImportOutcome | null;
  onClose: () => void;
  onOpenProject: (projectId: string, name: string) => void;
}) {
  const open = !!outcome;
  const title =
    outcome?.kind === "done"
      ? "Project imported"
      : outcome?.kind === "failed"
        ? "Could not import the file"
        : "Importing…";

  return (
    <ModalShell
      open={open}
      onClose={() => {
        if (outcome?.kind !== "importing") onClose();
      }}
      title={title}
      description={outcome ? `From ${outcome.fileName}` : undefined}
      size="md"
      footer={
        outcome?.kind === "done" ? (
          <>
            <button
              type="button"
              className="ui-btn ui-btn-ghost"
              onClick={onClose}
              data-tip="Stay on the projects page. The imported project is in the list."
            >
              Close
            </button>
            <button
              type="button"
              className="ui-btn ui-btn-primary"
              onClick={() => onOpenProject(outcome.result.id, outcome.result.name)}
              data-tip="Open the imported project to see its models, batches and runs"
            >
              Open project
            </button>
          </>
        ) : outcome?.kind === "failed" ? (
          <button
            type="button"
            className="ui-btn ui-btn-secondary"
            onClick={onClose}
            data-tip="Close this message. Nothing was added."
          >
            Close
          </button>
        ) : null
      }
    >
      {outcome?.kind === "importing" && (
        <p className="ui-help" role="status">
          Reading the file and adding its project…
        </p>
      )}
      {outcome?.kind === "failed" && (
        <div className="flex items-start gap-2.5" role="alert">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-alert" aria-hidden="true" />
          <p className="text-body text-ink-2 break-words">{outcome.message}</p>
        </div>
      )}
      {outcome?.kind === "done" && <ImportSummary result={outcome.result} />}
    </ModalShell>
  );
}

function ImportSummary({ result }: { result: ImportResult }) {
  const skipped = result.skipped ?? [];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="ui-label">Name</span>
        <span className="truncate text-body text-ink" title={result.name}>
          {result.name}
        </span>
      </div>
      <dl className="grid grid-cols-3 gap-2">
        {importCountRows(result).map((row) => (
          <div key={row.label} className="ui-well flex min-w-0 flex-col gap-0.5 px-3 py-2">
            <dt className="ui-label" data-tip="How many of these the file brought into the new project">
              {row.label}
            </dt>
            <dd className="ui-num text-title text-ink">{row.value.toLocaleString()}</dd>
          </div>
        ))}
      </dl>
      {skipped.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="ui-label text-caution">Left out: {skipped.length}</span>
          <ul className="ui-help flex max-h-32 list-disc flex-col gap-0.5 overflow-y-auto pl-4">
            {skipped.map((line) => (
              <li key={line} className="break-words">
                {line.charAt(0).toUpperCase() + line.slice(1)}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="ui-help">Everything in the file came in.</p>
      )}
    </div>
  );
}

/**
 * Lets a project file be dropped anywhere on `children`. While a file is
 * dragged over, a dashed outline and a line of text say what dropping does.
 */
export function ProjectDropZone({
  onFile,
  disabled = false,
  children,
  className,
}: {
  onFile: (file: File) => void;
  disabled?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const [over, setOver] = useState(false);
  /* dragenter/dragleave fire for every child crossed; count them. */
  const depth = useRef(0);

  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

  return (
    <div
      className={cn("relative", className)}
      onDragEnter={(e) => {
        if (disabled || !hasFiles(e)) return;
        e.preventDefault();
        depth.current += 1;
        setOver(true);
      }}
      onDragOver={(e) => {
        if (disabled || !hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(e) => {
        if (disabled || !hasFiles(e)) return;
        depth.current = Math.max(0, depth.current - 1);
        if (depth.current === 0) setOver(false);
      }}
      onDrop={(e) => {
        if (disabled || !hasFiles(e)) return;
        e.preventDefault();
        depth.current = 0;
        setOver(false);
        const file = e.dataTransfer.files?.[0];
        if (file) onFile(file);
      }}
    >
      {children}
      {over && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-3 z-10 flex flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed border-ink-3 bg-abyss/85"
        >
          <FileUp className="h-6 w-6 text-ink-2" />
          <span className="text-heading text-ink">Drop a project file to import it</span>
          <span className="ui-help">A .emproj.json file exported from ElectroFISH</span>
        </div>
      )}
    </div>
  );
}
