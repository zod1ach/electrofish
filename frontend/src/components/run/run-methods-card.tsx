/**
 * Methods and citation cards for the File info tab.
 *
 * `RunMethodsCard` is a paragraph describing what the run did — the model, the
 * mesh, the harmonics, the geomagnetic model and date, the bathymetry, the
 * software and its version — ready for a report's methods section
 * (`lib/report/methods.ts`).
 *
 * `RunCiteCard` gives the software citation as text and as BibTeX, both built
 * from the one constant in `lib/citation.ts`, under a row of tags for the
 * version, the licence, the archive and the source code.
 */

import { useMemo } from "react";
import { AlertTriangle, ExternalLink } from "lucide-react";
import { CopyButton } from "@/components/run/copy-button";
import { RunPanel } from "@/components/run/run-section";
import { useAppVersion } from "@/components/run/use-app-version";
import {
  AUTHORS_PLACEHOLDER,
  SOFTWARE_CITATION,
  authorList,
  citationBibtex,
  citationText,
  citationYear,
  doiUrl,
  hasAuthors,
} from "@/lib/citation";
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

/**
 * A two-part tag: what it is on the left, its value on the right. With `href`
 * the whole tag is a link that opens in the browser.
 */
function CiteTag({ label, value, href, tip }: { label: string; value: string; href?: string; tip: string }) {
  const body = (
    <>
      <span className="flex h-full items-center bg-raised px-2 text-ink-2">{label}</span>
      <span className="ui-num flex h-full min-w-0 items-center gap-1.5 bg-sunken px-2 text-ink">
        <span className="truncate">{value}</span>
        {href && <ExternalLink className="h-3 w-3 shrink-0 text-ink-3" aria-hidden />}
      </span>
    </>
  );
  const frame =
    "inline-flex h-6 min-w-0 max-w-full items-stretch overflow-hidden rounded border border-rule text-meta whitespace-nowrap";
  if (!href) {
    return (
      <span className={frame} title={`${label}: ${value}`} data-tip={tip}>
        {body}
      </span>
    );
  }
  return (
    <a
      className={`${frame} transition-colors duration-100 hover:border-rule-strong`}
      href={href}
      target="_blank"
      rel="noreferrer"
      title={`${label}: ${value}`}
      data-tip={tip}
    >
      {body}
    </a>
  );
}

export function RunCiteCard({ run }: { run: Run }) {
  const version = useAppVersion(run);
  const year = citationYear([run.provenance?.recorded_at, run.finished_at, run.created_at]);
  const facts = { version, year };
  const { doi, repository, licence } = SOFTWARE_CITATION;
  return (
    <RunPanel title="Cite this software" bodyClassName="space-y-3 py-3">
      <div className="space-y-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {version && (
            <CiteTag label="Version" value={version} tip="The version of the app this run was calculated with." />
          )}
          {licence && (
            <CiteTag label="Licence" value={licence} tip="The licence the source code is released under." />
          )}
          {doi && (
            <CiteTag
              label="DOI"
              value={doi}
              href={doiUrl(doi)}
              tip="Opens the archived copy of the software on Zenodo. This DOI always leads to the newest version."
            />
          )}
          {repository && (
            <CiteTag
              label="Source code"
              value={repository.replace(/^https?:\/\//, "")}
              href={repository}
              tip="Opens the repository that holds the source code."
            />
          )}
        </div>
        {hasAuthors() && (
          <p className="max-w-[100ch] text-body leading-relaxed text-ink-2">
            <span className="text-ink-3">Authors: </span>
            {authorList()}
          </p>
        )}
      </div>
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
