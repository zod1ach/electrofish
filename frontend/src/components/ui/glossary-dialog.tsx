import { useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { ModalShell } from "@/components/ui/modal-shell";
import { GLOSSARY, searchGlossary } from "@/lib/glossary";

/** The glossary: every term with its unit and definition, searchable. */
export function GlossaryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return open ? <GlossaryBody onClose={onClose} /> : null;
}

function GlossaryBody({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const found = useMemo(() => searchGlossary(query), [query]);
  return (
    <ModalShell
      open
      onClose={onClose}
      title="Glossary"
      description="The quantities and terms used in the plots, results and forms, with their units."
      size="lg"
      className="h-[min(86vh,760px)] max-w-2xl"
    >
      <div className="sticky top-0 z-10 -mx-4 bg-panel px-4 pb-3 pt-1">
        <div className="flex h-8 min-w-0 items-center gap-2 rounded-md border border-rule bg-sunken px-2.5 focus-within:border-ink-3 hover:border-rule-strong">
          <Search className="h-4 w-4 shrink-0 text-ink-3" aria-hidden="true" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search terms, symbols and units"
            aria-label="Search the glossary"
            data-tip="Type a word, symbol or unit to show only the terms that mention it"
            autoFocus
            spellCheck={false}
            className="h-full min-w-0 flex-1 bg-transparent text-body text-ink outline-none placeholder:text-ink-3 focus-visible:shadow-none"
          />
          {query && (
            <button
              type="button"
              className="ui-icon-btn h-6 w-6"
              aria-label="Clear the search"
              title="Clear the search"
              data-tip="Empty the search box and list every term again"
              onClick={() => setQuery("")}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
        <p className="ui-meta mt-1.5" aria-live="polite">
          {query.trim() ? `Terms matching the search: ${found.length} of ${GLOSSARY.length}` : `Terms: ${GLOSSARY.length}`}
        </p>
      </div>

      {found.length === 0 ? (
        <p className="ui-help py-6 text-center">No term matches “{query.trim()}”. Try a symbol such as |B| or a unit such as nT.</p>
      ) : (
        <dl className="divide-y divide-rule">
          {found.map((entry) => (
            <div key={entry.term} className="py-3 first:pt-1">
              <dt className="flex min-w-0 items-center gap-2">
                <span className="ui-heading" title={entry.term}>
                  {entry.term}
                </span>
                {entry.unit && (
                  <span className="ui-chip ui-num" title={`Unit: ${entry.unit}`}>
                    {entry.unit}
                  </span>
                )}
              </dt>
              <dd className="mt-1 max-w-[72ch] text-body text-ink-2">{entry.definition}</dd>
            </div>
          ))}
        </dl>
      )}
    </ModalShell>
  );
}
