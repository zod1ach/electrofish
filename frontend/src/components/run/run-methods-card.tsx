/**
 * Methods and citation cards for the File info tab.
 *
 * `RunMethodsCard` is a paragraph describing what the run did — the model, the
 * mesh, the harmonics, the geomagnetic model and date, the bathymetry, the
 * software and its version — ready for a report's methods section
 * (`lib/report/methods.ts`).
 *
 * `RunCiteCard` gives the software citation as text and as BibTeX, both built
 * from the one constant in `lib/citation.ts`. Its authors are not filled in
 * yet, and the card says so rather than guessing.
 */

import { useMemo } from "react";
import { AlertTriangle } from "lucide-react";
import { CopyButton } from "@/components/run/copy-button";
import { RunPanel } from "@/components/run/run-section";
import { useAppVersion } from "@/components/run/use-app-version";
import { AUTHORS_PLACEHOLDER, citationBibtex, citationText, citationYear, hasAuthors } from "@/lib/citation";
import { methodsParagraph } from "@/lib/report/methods";
import type { Run } from "@/types/runs";

export function RunMethodsCard({ run }: { run: Run }) {
  const version = useAppVersion(run);
  const text = useMemo(() => methodsParagraph(run, version), [run, version]);
  return (
    <RunPanel
      title="Methods"
      meta="For the methods section of a report"
      actions={<CopyButton text={text} title="Copy the paragraph to the clipboard, ready to paste into a report or paper." />}
      bodyClassName="py-3"
    >
      <p className="max-w-[100ch] text-body leading-relaxed text-ink">{text}</p>
    </RunPanel>
  );
}

function CiteBlock({ label, text }: { label: string; text: string }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex h-7 min-w-0 items-center justify-between gap-3">
        <h4 className="ui-label" title={label}>
          {label}
        </h4>
        <CopyButton text={text} title={`Copy the citation as ${label === "Text" ? "plain text" : label} to the clipboard.`} />
      </div>
      <pre className="ui-well ui-num whitespace-pre-wrap break-words px-3 py-2 text-label text-ink">{text}</pre>
    </div>
  );
}

export function RunCiteCard({ run }: { run: Run }) {
  const version = useAppVersion(run);
  const year = citationYear([run.provenance?.recorded_at, run.finished_at, run.created_at]);
  const facts = { version, year };
  return (
    <RunPanel title="Cite this software" bodyClassName="space-y-3 py-3">
      {!hasAuthors() && (
        <p className="flex items-start gap-2 text-meta text-caution">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
          The authors have not been filled in yet. Replace {AUTHORS_PLACEHOLDER} before citing.
        </p>
      )}
      <CiteBlock label="Text" text={citationText(facts)} />
      <CiteBlock label="BibTeX" text={citationBibtex(facts)} />
    </RunPanel>
  );
}
