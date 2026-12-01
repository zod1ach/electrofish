/**
 * The sidebar filter: narrow a tree of sections, files, batch folders and
 * runs to the rows that match what was typed.
 *
 * Matching is by words, in any order and case: "hvac 2" finds "Cable HVAC #2".
 * Each word must appear in the row's label or in its `keywords` (tag,
 * analysis, notes…). Top-level rows are sections: they never match by their
 * own name, they are kept only for what they contain. A row that matches is
 * kept with everything beneath it; a row that does not is kept only to show
 * a descendant that does, and is then listed in `expand` so it opens.
 *
 * Pure, so `lib/__tests__/tree-filter.test.ts` can pin it down.
 */

export interface FilterableNode {
  id: string;
  label: string;
  /** Extra text the row is found by, besides its label. */
  keywords?: string;
  children?: FilterableNode[];
}

export interface TreeFilterResult<T> {
  nodes: T[];
  /** Rows to open so every match is in view (sections and parents of matches). */
  expand: string[];
  /** Rows that matched on their own. */
  matches: number;
}

/** The words of a query, lower-cased; empty when there is nothing to filter by. */
export function queryTerms(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** True when every term is in the node's label or keywords. */
export function nodeMatches(node: FilterableNode, terms: readonly string[]): boolean {
  if (terms.length === 0) return true;
  const haystack = `${node.label} ${node.keywords ?? ""}`.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

export function filterTree<T extends FilterableNode>(nodes: readonly T[], query: string): TreeFilterResult<T> {
  const terms = queryTerms(query);
  if (terms.length === 0) return { nodes: [...nodes], expand: [], matches: 0 };

  const expand: string[] = [];
  let matches = 0;

  const visit = (node: T, depth: number): T | null => {
    if (depth > 0 && nodeMatches(node, terms)) {
      matches += 1;
      return node;
    }
    if (!node.children || node.children.length === 0) return null;
    const kept = node.children
      .map((child) => visit(child as T, depth + 1))
      .filter((child): child is T => child !== null);
    if (kept.length === 0) return null;
    expand.push(node.id);
    return { ...node, children: kept };
  };

  const kept = nodes.map((node) => visit(node, 0)).filter((node): node is T => node !== null);
  return { nodes: kept, expand, matches };
}

/**
 * The first `limit` children of a long list, plus how many were left out —
 * so a project with hundreds of runs stays quick to draw and to scan.
 */
export function firstOf<T>(items: readonly T[], limit: number): { shown: T[]; hidden: number } {
  if (items.length <= limit) return { shown: [...items], hidden: 0 };
  return { shown: items.slice(0, limit), hidden: items.length - limit };
}
