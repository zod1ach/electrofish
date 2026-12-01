import { describe, expect, it } from "vitest";
import { ApiError } from "../http";
import {
  importFailureMessage,
  isProjectExportName,
  projectExportFilename,
  readProjectExport,
} from "../local-db";

describe("projectExportFilename", () => {
  it("is the project's own name with .emproj.json", () => {
    expect(projectExportFilename("North Sea cable study")).toBe("North Sea cable study.emproj.json");
  });

  it("replaces only the characters a file system refuses", () => {
    expect(projectExportFilename("North Sea / phase 2")).toBe("North Sea - phase 2.emproj.json");
    expect(projectExportFilename('A: "B" <C>?')).toBe("A - B - C.emproj.json");
    expect(projectExportFilename("Étude à Brest #3")).toBe("Étude à Brest #3.emproj.json");
  });

  it("never gives an empty, dotted or reserved name", () => {
    expect(projectExportFilename("   ")).toBe("Project.emproj.json");
    expect(projectExportFilename("...")).toBe("Project.emproj.json");
    expect(projectExportFilename("Report.")).toBe("Report.emproj.json");
    expect(projectExportFilename("CON")).toBe("CON project.emproj.json");
  });

  it("keeps long names to a sensible length", () => {
    expect(projectExportFilename("x".repeat(400)).length).toBeLessThanOrEqual(120 + ".emproj.json".length);
  });
});

describe("readProjectExport", () => {
  const good = JSON.stringify({ version: 2, project: { name: "P" }, files: [], runs: [] });

  it("accepts an export of version 1 or 2", () => {
    expect(readProjectExport(good, "p.emproj.json").project.name).toBe("P");
    expect(readProjectExport(JSON.stringify({ project: { name: "Old" } }), "old.json").project.name).toBe("Old");
  });

  const problem = (text: string) => {
    try {
      readProjectExport(text, "x.json");
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      return (error as ApiError).message;
    }
    throw new Error("expected a problem");
  };

  it("says plainly what is wrong with a file that is not one", () => {
    expect(problem("")).toBe("x.json is empty.");
    expect(problem("not json")).toBe("x.json is not a project export: it is not a JSON file.");
    expect(problem("[1, 2]")).toBe("x.json is not a project export: it holds no project.");
    expect(problem('{"version": 2}')).toBe("x.json is not a project export: it holds no project.");
    expect(problem('{"version": "2", "project": {}}')).toMatch(/format number is missing/);
    expect(problem('{"version": 2, "project": {}, "runs": {}}')).toBe('x.json is damaged: its "runs" section is not a list.');
  });

  it("names a newer format and what to do about it", () => {
    expect(problem('{"version": 3, "project": {"name": "P"}}')).toBe(
      "x.json was saved by a newer version of ElectroFISH (format 3). This one reads formats 1 and 2; update the app to import it.",
    );
  });
});

describe("importFailureMessage", () => {
  const api = (status: number, detail: string) =>
    new ApiError({ status, detail, body: null, url: "/api/local-projects/import", method: "POST" });

  it("keeps a message that already names the file", () => {
    expect(importFailureMessage(api(0, "x.json is empty."), "x.json")).toBe("x.json is empty.");
  });

  it("explains a validation failure and an unreachable server", () => {
    expect(importFailureMessage(api(422, "files: input should be a valid list"), "x.json")).toBe(
      "x.json could not be read as a project export (files: input should be a valid list).",
    );
    expect(importFailureMessage(api(0, "Failed to fetch"), "x.json")).toBe(
      "The app's server did not answer, so x.json was not imported. Failed to fetch",
    );
    expect(importFailureMessage(api(400, "Import failed, nothing was written: x"), "x.json")).toBe(
      "x.json was not imported: Import failed, nothing was written: x",
    );
  });
});

describe("isProjectExportName", () => {
  it("accepts .emproj.json and .json, nothing else", () => {
    expect(isProjectExportName("North Sea.emproj.json")).toBe(true);
    expect(isProjectExportName("old-export.JSON")).toBe(true);
    expect(isProjectExportName("backup.db")).toBe(false);
  });
});
