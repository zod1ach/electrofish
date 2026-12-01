/**
 * The software citation: one constant, two forms, and a visible placeholder
 * wherever something is not known.
 */

import { describe, expect, it } from "vitest";
import {
  AUTHORS_PLACEHOLDER,
  SOFTWARE_CITATION,
  VERSION_PLACEHOLDER,
  authorList,
  bibtexEscape,
  citationBibtex,
  citationText,
  citationYear,
  doiUrl,
  hasAuthors,
} from "@/lib/citation";

/** A citation with nothing but its title and institution. */
const BARE = {
  title: SOFTWARE_CITATION.title,
  institution: SOFTWARE_CITATION.institution,
  authors: [] as string[],
};

describe("the citation constant", () => {
  it("names the software, the group, the authors and the archive", () => {
    expect(SOFTWARE_CITATION.title).toBe("ElectroFISH");
    expect(SOFTWARE_CITATION.institution).toBe("University of Southampton, Electrical Power Engineering group");
    expect(SOFTWARE_CITATION.authors).toHaveLength(6);
    expect(hasAuthors()).toBe(true);
    expect(authorList()).toBe(
      "Joanna Rzempoluch, Sunny Chaudhary, George Callender, Kevin Goddard, Justin Dix and Paul Lewin",
    );
    expect(SOFTWARE_CITATION.doi).toMatch(/^10\.5281\/zenodo\.\d+$/);
    expect(SOFTWARE_CITATION.licence).toBe("MIT");
    expect(doiUrl("10.1/x")).toBe("https://doi.org/10.1/x");
  });

  it("shows the placeholder when a citation has no authors", () => {
    expect(hasAuthors(BARE)).toBe(false);
    expect(authorList(BARE)).toBe(AUTHORS_PLACEHOLDER);
  });
});

describe("the citation as text", () => {
  it("shows the placeholder authors, the version and the year", () => {
    expect(citationText({ version: "2.4.2", year: 2026 }, BARE)).toBe(
      "[Authors] (2026). ElectroFISH (version 2.4.2) [Computer software]. University of Southampton, Electrical Power Engineering group.",
    );
  });

  it("ends with the address of the archive", () => {
    const text = citationText({ version: "2.8.0", year: 2026 });
    expect(text).toMatch(/^Joanna Rzempoluch, .* and Paul Lewin \(2026\)\. ElectroFISH \(version 2\.8\.0\)/);
    expect(text.endsWith(` ${doiUrl(SOFTWARE_CITATION.doi ?? "")}`)).toBe(true);
  });

  it("says when the version is not known", () => {
    expect(citationText({ version: " ", year: 2026 })).toContain(`(version ${VERSION_PLACEHOLDER})`);
  });

  it("lists authors once they are given", () => {
    const withAuthors = { ...SOFTWARE_CITATION, authors: ["First Author", "Second Author", "Third Author"] };
    expect(authorList(withAuthors)).toBe("First Author, Second Author and Third Author");
    expect(citationText({ version: "1.0", year: 2025 }, withAuthors)).toMatch(/^First Author, Second Author and Third Author \(2025\)\./);
    expect(authorList({ ...SOFTWARE_CITATION, authors: ["First Author", "Second Author"] })).toBe("First Author and Second Author");
  });
});

describe("the citation as BibTeX", () => {
  it("is a @misc entry with the placeholder kept as written", () => {
    const bib = citationBibtex({ version: "2.4.2", year: 2026 }, BARE);
    expect(bib.split("\n")[0]).toBe("@misc{electrofish2026,");
    expect(bib).toContain("author       = {{[Authors]}},");
    expect(bib).toContain("title        = {{ElectroFISH}},");
    expect(bib).toContain("year         = {2026},");
    expect(bib).toContain("version      = {2.4.2},");
    expect(bib).toContain("howpublished = {University of Southampton, Electrical Power Engineering group},");
    expect(bib).toContain("note         = {Computer software, version 2.4.2},");
    expect(bib.endsWith("\n}")).toBe(true);
    expect(bib).not.toContain("doi");
  });

  it("carries the authors and the archive of the software", () => {
    const bib = citationBibtex({ version: "2.8.0", year: 2026 });
    expect(bib).toContain("author       = {Joanna Rzempoluch and Sunny Chaudhary and ");
    expect(bib).toContain(`doi          = {${SOFTWARE_CITATION.doi}},`);
    expect(bib).toContain(`url          = {${doiUrl(SOFTWARE_CITATION.doi ?? "")}},`);
  });

  it("joins authors with 'and' and escapes what BibTeX would read as commands", () => {
    const bib = citationBibtex({ version: "1_0", year: 2025 }, { ...SOFTWARE_CITATION, authors: ["A. B", "C & D"] });
    expect(bib).toContain("author       = {A. B and C \\& D},");
    expect(bib).toContain("version      = {1\\_0},");
    expect(bibtexEscape("50% of $x#_{y}~^\\")).toBe(
      "50\\% of \\$x\\#\\_\\{y\\}\\textasciitilde{}\\textasciicircum{}\\textbackslash{}",
    );
  });
});

describe("the year of a run", () => {
  it("takes the first readable date", () => {
    expect(citationYear([null, "not a date", "2025-03-02T10:00:00+00:00", "2026-01-01T00:00:00Z"])).toBe(2025);
    expect(citationYear([undefined, ""])).toBeNull();
  });
});
