/**
 * How to cite this software, built from one constant.
 *
 * The File info tab, the run report and the BibTeX entry all read
 * `SOFTWARE_CITATION`. A citation with no authors shows `AUTHORS_PLACEHOLDER`
 * where the names go, so a gap is visible and never guessed.
 */

import { get } from "./http";

export interface SoftwareCitation {
  title: string;
  /** "Given Family" names, in citation order. */
  authors: readonly string[];
  institution: string;
  /** The archive's DOI for all versions (it resolves to the newest one). */
  doi?: string;
  /** Where the source code is published. */
  repository?: string;
  /** The licence the source is released under, as an SPDX identifier. */
  licence?: string;
}

export const SOFTWARE_CITATION: SoftwareCitation = {
  title: "ElectroFISH",
  authors: [
    "Joanna Rzempoluch",
    "Sunny Chaudhary",
    "George Callender",
    "Kevin Goddard",
    "Justin Dix",
    "Paul Lewin",
  ],
  institution: "University of Southampton, Electrical Power Engineering group",
  doi: "10.5281/zenodo.24720282",
  repository: "https://github.com/zod1ach/electrofish",
  licence: "MIT",
};

/** The address a DOI resolves at. */
export function doiUrl(doi: string): string {
  return `https://doi.org/${doi}`;
}

/** Stands in for the authors until `SOFTWARE_CITATION.authors` is filled in. */
export const AUTHORS_PLACEHOLDER = "[Authors]";
/** Stands in for the version when neither the run nor the backend says it. */
export const VERSION_PLACEHOLDER = "[Version]";

/** What a citation needs from the run it is shown with. */
export interface CitationFacts {
  /** The app version the run was computed with. */
  version?: string | null;
  /** Year of the run (or of the citation, when there is no run). */
  year?: number | null;
}

export function hasAuthors(citation: SoftwareCitation = SOFTWARE_CITATION): boolean {
  return citation.authors.some((name) => name.trim() !== "");
}

/** "A", "A and B", "A, B and C" — or the placeholder. */
export function authorList(citation: SoftwareCitation = SOFTWARE_CITATION): string {
  const names = citation.authors.map((name) => name.trim()).filter(Boolean);
  if (names.length === 0) return AUTHORS_PLACEHOLDER;
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function versionOf(facts: CitationFacts): string {
  const text = (facts.version ?? "").trim();
  return text || VERSION_PLACEHOLDER;
}

function yearOf(facts: CitationFacts): number {
  const year = facts.year;
  return typeof year === "number" && Number.isFinite(year) ? Math.round(year) : new Date().getFullYear();
}

/** The citation as one line of text, in an author–date style. */
export function citationText(facts: CitationFacts = {}, citation: SoftwareCitation = SOFTWARE_CITATION): string {
  const text = `${authorList(citation)} (${yearOf(facts)}). ${citation.title} (version ${versionOf(facts)}) [Computer software]. ${citation.institution}.`;
  return citation.doi ? `${text} ${doiUrl(citation.doi)}` : text;
}

/** Characters BibTeX treats as commands, escaped so they print as written. */
export function bibtexEscape(text: string): string {
  return text.replace(/[\\{}&%$#_~^]/g, (ch) => {
    switch (ch) {
      case "\\":
        return "\\textbackslash{}";
      case "~":
        return "\\textasciitilde{}";
      case "^":
        return "\\textasciicircum{}";
      default:
        return `\\${ch}`;
    }
  });
}

/**
 * The citation as a BibTeX `@misc` entry, which every style understands
 * (`version` is read by biblatex and ignored by plain BibTeX, so the version is
 * in `note` as well). The title and a placeholder author are double-braced so
 * BibTeX keeps them exactly as written.
 */
export function citationBibtex(facts: CitationFacts = {}, citation: SoftwareCitation = SOFTWARE_CITATION): string {
  const year = yearOf(facts);
  const version = versionOf(facts);
  const names = citation.authors.map((name) => name.trim()).filter(Boolean);
  const author = names.length ? names.map(bibtexEscape).join(" and ") : `{${AUTHORS_PLACEHOLDER}}`;
  const key = `${citation.title.toLowerCase().replace(/[^a-z0-9]+/g, "")}${year}`;
  const fields: [string, string][] = [
    ["author", author],
    ["title", `{${bibtexEscape(citation.title)}}`],
    ["year", String(year)],
    ["version", bibtexEscape(version)],
    ["howpublished", bibtexEscape(citation.institution)],
    ["note", `Computer software, version ${bibtexEscape(version)}`],
  ];
  if (citation.doi) {
    fields.push(["doi", citation.doi], ["url", doiUrl(citation.doi)]);
  }
  const width = Math.max(...fields.map(([name]) => name.length));
  const body = fields.map(([name, value]) => `  ${name.padEnd(width)} = {${value}},`).join("\n");
  return `@misc{${key},\n${body}\n}`;
}

/** The year a run belongs to: when its provenance was recorded, else when it ran. */
export function citationYear(dates: (string | null | undefined)[]): number | null {
  for (const iso of dates) {
    if (!iso) continue;
    const date = new Date(iso);
    if (!Number.isNaN(date.getTime())) return date.getFullYear();
  }
  return null;
}

/* ── The running app's version ── */

let appVersion: Promise<string | null> | null = null;

/**
 * The version the backend reports (`GET /api/health`), for a citation shown
 * with a run that recorded none. Asked once per page; null when unreachable.
 */
export function fetchAppVersion(): Promise<string | null> {
  if (!appVersion) {
    appVersion = get<{ version?: unknown }>("/api/health")
      .then((body) => (typeof body?.version === "string" && body.version.trim() ? body.version.trim() : null))
      .catch(() => {
        appVersion = null;
        return null;
      });
  }
  return appVersion;
}
