import { describe, expect, it } from "vitest";
import { filterTree, firstOf, nodeMatches, queryTerms, type FilterableNode } from "../tree-filter";

const tree: FilterableNode[] = [
  {
    id: "folder-cable",
    label: "Cable models",
    children: [
      {
        id: "f1",
        label: "Cable HVAC #1",
        keywords: "export_cable HVAC cable",
        children: [{ id: "batch-1", label: "Current sweep", keywords: "current_sweep batch" }],
      },
      {
        id: "f2",
        label: "Cable DC #1",
        keywords: "dc_link DC cable",
        children: [{ id: "batch-2", label: "Depth sweep", keywords: "depth_sweep batch" }],
      },
    ],
  },
  { id: "folder-wmm", label: "WMM models", children: [{ id: "w1", label: "North Sea", keywords: "north_sea WMM grid" }] },
  {
    id: "folder-runs",
    label: "Runs",
    children: [
      { id: "run-1", label: "Cable HVAC #1 · Cross-section field map · #1", keywords: "HVAC cross-section Done" },
      { id: "run-2", label: "Cable DC #1 · Route profile · #1", keywords: "DC route profile Failed check the bearing" },
    ],
  },
];

describe("queryTerms / nodeMatches", () => {
  it("splits on spaces and ignores case", () => {
    expect(queryTerms("  HVAC   #1 ")).toEqual(["hvac", "#1"]);
    expect(queryTerms("   ")).toEqual([]);
  });

  it("needs every word, in any order, from the label or the keywords", () => {
    const node = { id: "x", label: "Cable HVAC #2", keywords: "north_sea_export" };
    expect(nodeMatches(node, ["#2", "hvac"])).toBe(true);
    expect(nodeMatches(node, ["north_sea"])).toBe(true);
    expect(nodeMatches(node, ["hvac", "dc"])).toBe(false);
  });
});

describe("filterTree", () => {
  it("returns the tree untouched for an empty query", () => {
    const out = filterTree(tree, "  ");
    expect(out.nodes).toEqual(tree);
    expect(out.expand).toEqual([]);
  });

  it("keeps a matching file with its children, and opens its section", () => {
    const out = filterTree(tree, "export_cable");
    expect(out.nodes.map((n) => n.id)).toEqual(["folder-cable"]);
    expect(out.nodes[0].children?.map((n) => n.id)).toEqual(["f1"]);
    expect(out.nodes[0].children?.[0].children?.map((n) => n.id)).toEqual(["batch-1"]);
    expect(out.expand).toEqual(["folder-cable"]);
    expect(out.matches).toBe(1);
  });

  it("shows a matching batch folder under its file and opens both", () => {
    const out = filterTree(tree, "depth");
    expect(out.nodes[0].children?.map((n) => n.id)).toEqual(["f2"]);
    expect(out.nodes[0].children?.[0].children?.map((n) => n.id)).toEqual(["batch-2"]);
    expect(out.expand.sort()).toEqual(["f2", "folder-cable"]);
  });

  it("finds runs by analysis and by notes", () => {
    expect(filterTree(tree, "route profile").nodes.map((n) => n.id)).toEqual(["folder-runs"]);
    const byNotes = filterTree(tree, "bearing");
    expect(byNotes.nodes[0].children?.map((n) => n.id)).toEqual(["run-2"]);
  });

  it("never matches a section by its own name", () => {
    const out = filterTree(tree, "models");
    expect(out.nodes).toEqual([]);
    expect(out.matches).toBe(0);
  });

  it("drops sections with nothing in them that matches", () => {
    const out = filterTree(tree, "hvac");
    expect(out.nodes.map((n) => n.id)).toEqual(["folder-cable", "folder-runs"]);
    expect(out.matches).toBe(2);
  });

  it("does not change the tree it was given", () => {
    const before = JSON.stringify(tree);
    filterTree(tree, "depth");
    expect(JSON.stringify(tree)).toBe(before);
  });
});

describe("firstOf", () => {
  it("takes a page and counts the rest", () => {
    const items = Array.from({ length: 250 }, (_, i) => i);
    expect(firstOf(items, 100).shown).toHaveLength(100);
    expect(firstOf(items, 100).hidden).toBe(150);
    expect(firstOf(items, 300)).toEqual({ shown: items, hidden: 0 });
  });
});
