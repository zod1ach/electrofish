import React, { useCallback, useMemo, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The project sidebar tree.
 *
 *   ▾ Cable models  [3]                         +     ← section header (level 0)
 *     ▸ ⚡ Cable HVAC #1                               ← item row, h-8, truncates
 *       ▣ sweep_a                         9 runs      ← child row, idle trailing meta
 *   ▾ Runs  [12]                                +
 *     ● HVAC #1 cross-section                         ← two-line run row
 *       HVAC cross-section · 2m ago
 *
 * Rows never wrap and never push the sidebar wider: every label truncates and
 * carries its full text in `title`. Hover / focus actions are overlaid on the
 * row's right edge, so showing them never moves the text. Keyboard: a roving
 * tabindex over the visible rows (↑ ↓ Home End, → expand / first child,
 * ← collapse / parent, Enter / Space open).
 */

export type TreeNode = {
  id: string;
  label: string;
  icon?: React.ReactNode;
  /** Present (possibly empty) on folders; absent on leaves. */
  children?: TreeNode[];
  /** Whatever the owner needs to act on the row. Rows without data are inert. */
  data?: unknown;
  /** Tooltip for the row; defaults to `label`. */
  title?: string;
  /** Extra text a filter finds the row by (tag, analysis, notes); never shown. */
  keywords?: string;
  /** Accessible name for the row; defaults to `label`. */
  ariaLabel?: string;
  /** Rows with a meta line under the name (runs). */
  twoLine?: boolean;
  /** On a section: its rows never expand, so they skip the chevron slot (runs). */
  flatList?: boolean;
  /** Names the row for the guided tour. */
  tour?: string;
};

/** Passed to row renderers so inner buttons follow the roving tabindex. */
export type TreeRowContext = { tabIndex: 0 | -1; selected: boolean };

export type TreeViewProps = {
  data: TreeNode[];
  className?: string;
  /** Accessible name for the whole tree. */
  ariaLabel?: string;
  /** The row whose content is open in the main area. */
  selectedId?: string | null;
  defaultExpandedIds?: string[];
  onNodeClick?: (node: TreeNode) => void;
  /** Trailing content of a section header: count chip, add button. */
  renderSectionAside?: (node: TreeNode, ctx: TreeRowContext) => React.ReactNode;
  /** Shown under an expanded section that has no children. */
  renderEmpty?: (node: TreeNode) => React.ReactNode;
  /** Row body. Defaults to the label, truncated, with a tooltip. */
  renderLabel?: (node: TreeNode, ctx: TreeRowContext) => React.ReactNode;
  /** Idle trailing meta (e.g. "9 runs"); hidden while the row's actions show. */
  renderTrailing?: (node: TreeNode) => React.ReactNode;
  /** Hover / focus actions, overlaid on the row's right edge. */
  renderActions?: (node: TreeNode, ctx: TreeRowContext) => React.ReactNode;
  /** Horizontal step per nesting level, in px. */
  indent?: number;
  /**
   * While set (a filter is on), these rows start open instead of the ones the
   * user opened; the user's own choice comes back when it is cleared. Rows
   * can still be opened and closed while it is set.
   */
  forceExpandedIds?: readonly string[];
};

/** One row of the flattened, currently visible tree — the model the arrow keys walk. */
type FlatNode = {
  node: TreeNode;
  level: number;
  parentId: string | null;
  isFolder: boolean;
  hasChildren: boolean;
};

export function TreeView({
  data,
  className,
  ariaLabel = "Project files",
  selectedId = null,
  defaultExpandedIds = [],
  onNodeClick,
  renderSectionAside,
  renderEmpty,
  renderLabel,
  renderTrailing,
  renderActions,
  indent = 16,
  forceExpandedIds,
}: TreeViewProps) {
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [userExpandedIds, setUserExpandedIds] = useState<Set<string>>(() => new Set(defaultExpandedIds));
  /** Roving tabindex — the one row in the tree that is reachable with Tab. */
  const [activeId, setActiveId] = useState<string | null>(null);

  /* While filtering, open rows live in their own set, seeded from
     `forceExpandedIds` whenever that list changes (derived state, reset during
     render), so the user's own open rows are untouched underneath. */
  const filterKey = forceExpandedIds ? forceExpandedIds.join("\n") : null;
  const [filterOpen, setFilterOpen] = useState<{ key: string | null; ids: Set<string> }>(() => ({
    key: filterKey,
    ids: new Set(forceExpandedIds ?? []),
  }));
  if (filterOpen.key !== filterKey) {
    setFilterOpen({ key: filterKey, ids: new Set(forceExpandedIds ?? []) });
  }
  const filtering = filterKey !== null;
  const expandedIds = useMemo(
    () => (!filtering ? userExpandedIds : filterOpen.key === filterKey ? filterOpen.ids : new Set(forceExpandedIds)),
    [filtering, userExpandedIds, filterOpen, filterKey, forceExpandedIds],
  );

  const setExpanded = useCallback(
    (nodeId: string, next: boolean) => {
      const update = (prev: Set<string>) => {
        if (prev.has(nodeId) === next) return prev;
        const copy = new Set(prev);
        if (next) copy.add(nodeId);
        else copy.delete(nodeId);
        return copy;
      };
      if (filtering) setFilterOpen((prev) => ({ key: prev.key, ids: update(prev.ids) }));
      else setUserExpandedIds(update);
    },
    [filtering],
  );

  const toggle = useCallback(
    (nodeId: string) => setExpanded(nodeId, !expandedIds.has(nodeId)),
    [expandedIds, setExpanded],
  );

  /* Flatten the visible rows so ArrowUp/ArrowDown can walk them in view order. */
  const flat = useMemo<FlatNode[]>(() => {
    const out: FlatNode[] = [];
    const visit = (nodes: TreeNode[], level: number, parentId: string | null) => {
      for (const node of nodes) {
        const isFolder = node.children !== undefined;
        const hasChildren = (node.children?.length ?? 0) > 0;
        out.push({ node, level, parentId, isFolder, hasChildren });
        if (hasChildren && expandedIds.has(node.id)) visit(node.children!, level + 1, node.id);
      }
    };
    visit(data, 0, null);
    return out;
  }, [data, expandedIds]);

  const flatIndex = useMemo(() => {
    const map = new Map<string, number>();
    flat.forEach((f, i) => map.set(f.node.id, i));
    return map;
  }, [flat]);

  /* The active row may disappear (file deleted, folder collapsed) — fall back
     to the selected row, then the first row, so Tab always has somewhere to land. */
  const tabbableId = useMemo(() => {
    if (activeId && flatIndex.has(activeId)) return activeId;
    if (selectedId && flatIndex.has(selectedId)) return selectedId;
    return flat[0]?.node.id ?? null;
  }, [activeId, selectedId, flatIndex, flat]);

  const focusRow = useCallback((nodeId: string) => {
    setActiveId(nodeId);
    rowRefs.current.get(nodeId)?.focus();
  }, []);

  /** Sections toggle; everything else opens (and reveals its children). */
  const activate = useCallback(
    (entry: FlatNode) => {
      if (entry.level === 0 && entry.isFolder) {
        toggle(entry.node.id);
        return;
      }
      if (entry.hasChildren) setExpanded(entry.node.id, true);
      onNodeClick?.(entry.node);
    },
    [toggle, setExpanded, onNodeClick],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>, entry: FlatNode) => {
      // Keys pressed on a button inside the row belong to that button.
      if (e.target !== e.currentTarget) return;
      const index = flatIndex.get(entry.node.id);
      if (index === undefined) return;
      const isExpanded = expandedIds.has(entry.node.id);

      switch (e.key) {
        case "ArrowDown": {
          e.preventDefault();
          const next = flat[index + 1];
          if (next) focusRow(next.node.id);
          break;
        }
        case "ArrowUp": {
          e.preventDefault();
          const prev = flat[index - 1];
          if (prev) focusRow(prev.node.id);
          break;
        }
        case "ArrowRight": {
          e.preventDefault();
          if (entry.hasChildren && !isExpanded) setExpanded(entry.node.id, true);
          else if (entry.hasChildren) {
            const first = flat[index + 1];
            if (first && first.parentId === entry.node.id) focusRow(first.node.id);
          }
          break;
        }
        case "ArrowLeft": {
          e.preventDefault();
          if (entry.hasChildren && isExpanded) setExpanded(entry.node.id, false);
          else if (entry.parentId) focusRow(entry.parentId);
          break;
        }
        case "Home": {
          e.preventDefault();
          if (flat[0]) focusRow(flat[0].node.id);
          break;
        }
        case "End": {
          e.preventDefault();
          const last = flat[flat.length - 1];
          if (last) focusRow(last.node.id);
          break;
        }
        case "Enter":
        case " ": {
          e.preventDefault();
          activate(entry);
          break;
        }
        default:
          break;
      }
    },
    [flat, flatIndex, expandedIds, focusRow, setExpanded, activate],
  );

  const registerRow = (id: string) => (el: HTMLDivElement | null) => {
    if (el) rowRefs.current.set(id, el);
    else rowRefs.current.delete(id);
  };

  /* Stop clicks and keys on inner controls from reaching the row. */
  const shield = {
    onClick: (e: React.MouseEvent) => e.stopPropagation(),
    onKeyDown: (e: React.KeyboardEvent) => e.stopPropagation(),
  };

  const renderSection = (entry: FlatNode) => {
    const { node } = entry;
    const isExpanded = expandedIds.has(node.id);
    const ctx: TreeRowContext = { tabIndex: tabbableId === node.id ? 0 : -1, selected: false };
    const children = node.children ?? [];
    return (
      <div key={node.id} role="none" className="mt-3 first:mt-0">
        <div
          ref={registerRow(node.id)}
          role="treeitem"
          aria-level={1}
          aria-expanded={isExpanded}
          aria-label={node.ariaLabel ?? node.label}
          tabIndex={ctx.tabIndex}
          onFocus={(e) => { if (e.target === e.currentTarget) setActiveId(node.id); }}
          onKeyDown={(e) => handleKeyDown(e, entry)}
          onClick={() => {
            setActiveId(node.id);
            activate(entry);
          }}
          className="group flex h-8 select-none items-center gap-1.5 rounded-md pl-1.5 pr-1 hover:bg-raised/60"
        >
          <ChevronRight
            className={cn(
              "h-3.5 w-3.5 shrink-0 text-ink-3 transition-transform duration-150",
              isExpanded && "rotate-90",
            )}
            aria-hidden="true"
          />
          <span className="ui-label min-w-0 flex-1" title={node.title ?? node.label}>
            {node.label}
          </span>
          {renderSectionAside && (
            <span className="flex shrink-0 items-center gap-1" {...shield}>
              {renderSectionAside(node, ctx)}
            </span>
          )}
        </div>
        {isExpanded && (
          <div role="group">
            {children.length === 0
              ? renderEmpty && (
                  <div role="none" className="flex h-7 items-center pl-7 pr-2">
                    {renderEmpty(node)}
                  </div>
                )
              : renderItems(children, !node.flatList)}
          </div>
        )}
      </div>
    );
  };

  const renderItems = (nodes: TreeNode[], withChevron: boolean): React.ReactNode => {
    /* Every row of an expandable list keeps a chevron slot, so icons line up
       across sections; a flat list (runs) skips it and keeps 16 px of name. */
    return nodes.map((node) => {
      const index = flatIndex.get(node.id);
      const entry = index === undefined ? null : flat[index];
      if (!entry) return null;
      return renderItem(entry, withChevron);
    });
  };

  const renderItem = (entry: FlatNode, withChevron: boolean) => {
    const { node, level, hasChildren } = entry;
    const isExpanded = expandedIds.has(node.id);
    const selected = selectedId === node.id;
    const ctx: TreeRowContext = { tabIndex: tabbableId === node.id ? 0 : -1, selected };
    const inert = node.data === undefined;
    const trailing = renderTrailing?.(node);
    const actions = renderActions?.(node, ctx);

    return (
      <div key={node.id} role="none">
        <div
          ref={registerRow(node.id)}
          role="treeitem"
          data-tour={node.tour}
          aria-level={level + 1}
          aria-selected={selected}
          aria-label={node.ariaLabel ?? node.label}
          {...(hasChildren ? { "aria-expanded": isExpanded } : {})}
          tabIndex={ctx.tabIndex}
          onFocus={(e) => { if (e.target === e.currentTarget) setActiveId(node.id); }}
          onKeyDown={(e) => handleKeyDown(e, entry)}
          onClick={() => {
            setActiveId(node.id);
            if (!inert) activate(entry);
          }}
          /* `text-body` sits outside `cn()`: tailwind-merge does not know the
             custom size scale and would drop it next to a `text-ink*` colour. */
          className={"text-body " + cn(
            "group relative flex select-none items-center gap-1.5 rounded-md pr-2",
            node.twoLine ? "min-h-[44px] py-1" : "h-8",
            selected ? "bg-raised text-ink" : "text-ink-2",
            !inert && !selected && "hover:bg-raised hover:text-ink",
            inert && "cursor-default",
          )}
          style={{ paddingLeft: 6 + (level - 1) * indent }}
        >
          {selected && (
            <span aria-hidden="true" className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-signal" />
          )}

          {withChevron && (
            <span
              aria-hidden="true"
              className={cn(
                "flex h-4 w-4 shrink-0 items-center justify-center rounded-sm text-ink-3",
                hasChildren && "hover:bg-rule hover:text-ink",
                node.twoLine && "self-start mt-0.5",
              )}
              data-tip={hasChildren ? "Show or hide the items inside, such as the batches made from this model" : undefined}
              onClick={(e) => {
                if (!hasChildren) return;
                e.stopPropagation();
                toggle(node.id);
              }}
            >
              {hasChildren && (
                <ChevronRight
                  className={cn("h-3.5 w-3.5 transition-transform duration-150", isExpanded && "rotate-90")}
                />
              )}
            </span>
          )}

          {node.icon && (
            <span
              aria-hidden="true"
              className={cn(
                "flex h-4 w-4 shrink-0 items-center justify-center",
                selected ? "text-ink-2" : "text-ink-3",
                node.twoLine && "self-start mt-0.5",
              )}
            >
              {node.icon}
            </span>
          )}

          <span className="min-w-0 flex-1">
            {renderLabel ? (
              renderLabel(node, ctx)
            ) : (
              <span className="block truncate" title={node.title ?? node.label}>
                {node.label}
              </span>
            )}
          </span>

          {trailing && (
            <span
              className={cn(
                "shrink-0",
                actions && "group-hover:invisible group-focus-within:invisible",
              )}
            >
              {trailing}
            </span>
          )}

          {actions && (
            <span
              {...shield}
              className={cn(
                "absolute inset-y-0 right-0 flex items-center gap-0.5 rounded-r-md bg-raised pl-1 pr-1",
                "before:pointer-events-none before:absolute before:inset-y-0 before:-left-5 before:w-5",
                "before:bg-gradient-to-r before:from-transparent before:to-raised",
                "invisible opacity-0 group-hover:visible group-hover:opacity-100",
                "group-focus-within:visible group-focus-within:opacity-100",
              )}
            >
              {actions}
            </span>
          )}
        </div>
        {hasChildren && isExpanded && <div role="group">{renderItems(node.children!, true)}</div>}
      </div>
    );
  };

  return (
    <div role="tree" aria-label={ariaLabel} className={cn("flex flex-col", className)}>
      {flat.filter((f) => f.level === 0).map((entry) =>
        entry.isFolder ? renderSection(entry) : renderItem(entry, false),
      )}
    </div>
  );
}
