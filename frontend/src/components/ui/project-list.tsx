import { useEffect, useState, type ReactNode } from "react";
import { LayoutGrid, LayoutList } from "lucide-react";
import { cn } from "@/lib/utils";
import { ProjectAvatar } from "@/components/ui/project-avatar";

/**
 * The projects page body.
 *
 * List: one quiet row per project — mark, name, description, updated date,
 * and actions that appear on hover / focus without moving anything.
 * Grid: cards that flow into as many 260 px columns as fit.
 */

export type ProjectsLayout = "list" | "grid";

const LAYOUT_KEY = "em_projects_layout";

/** The list / grid choice, remembered per machine. */
export function useProjectsLayout(): [ProjectsLayout, (l: ProjectsLayout) => void] {
  const [layout, setLayout] = useState<ProjectsLayout>(() => {
    try {
      return localStorage.getItem(LAYOUT_KEY) === "grid" ? "grid" : "list";
    } catch {
      return "list"; // storage unavailable: default layout
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(LAYOUT_KEY, layout);
    } catch {
      /* storage unavailable — the choice just won't persist */
    }
  }, [layout]);
  return [layout, setLayout];
}

export function LayoutToggle({
  value,
  onChange,
}: {
  value: ProjectsLayout;
  onChange: (l: ProjectsLayout) => void;
}) {
  return (
    <div className="ui-segmented" role="group" aria-label="Layout">
      <button
        type="button"
        className="ui-segment inline-flex items-center gap-1.5"
        aria-pressed={value === "list"}
        data-tip="Show the projects as a compact list, one per row"
        onClick={() => onChange("list")}
      >
        <LayoutList className="h-3.5 w-3.5" aria-hidden="true" />
        List
      </button>
      <button
        type="button"
        className="ui-segment inline-flex items-center gap-1.5"
        aria-pressed={value === "grid"}
        data-tip="Show the projects as cards in a grid"
        onClick={() => onChange("grid")}
      >
        <LayoutGrid className="h-3.5 w-3.5" aria-hidden="true" />
        Grid
      </button>
    </div>
  );
}

/** "5 Oct 2026" from an ISO or SQLite timestamp. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "";
  const normalised = /[zZ]|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso.replace(" ", "T")}Z`;
  const t = Date.parse(normalised);
  if (!Number.isFinite(t)) return "";
  return new Date(t).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export interface ProjectListItem {
  id: string;
  name: string;
  description?: string | null;
  updatedAt?: string | null;
  /** Replaces the description line (e.g. owner avatar and name). */
  meta?: ReactNode;
  /** Right-hand extras that are always visible (role chip, collaborators). */
  aside?: ReactNode;
}

interface ProjectListProps {
  items: ProjectListItem[];
  layout: ProjectsLayout;
  onOpen: (item: ProjectListItem) => void;
  /** Icon buttons (settings, export, delete). Shown on hover / focus. */
  renderActions?: (item: ProjectListItem) => ReactNode;
}

export function ProjectList({ items, layout, onOpen, renderActions }: ProjectListProps) {
  if (layout === "grid") {
    return (
      <ul className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(260px,1fr))]">
        {items.map((item) => {
          const actions = renderActions?.(item);
          return (
            <li
              key={item.id}
              onClick={() => onOpen(item)}
              className="ui-card group relative flex min-w-0 cursor-pointer flex-col overflow-hidden hover:border-rule-strong"
            >
              <ProjectAvatar projectId={item.id} className="h-16 w-full rounded-none" />
              <div className="flex min-w-0 flex-col gap-0.5 p-3">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen(item);
                  }}
                  className="truncate text-left text-body font-medium text-ink"
                  title={item.name}
                  data-tip="Open this project to see its models, batches and runs"
                >
                  {item.name}
                </button>
                {item.meta ?? (
                  <span className="truncate text-meta text-ink-3" title={item.description || undefined}>
                    {item.description || "No description"}
                  </span>
                )}
                <div className="mt-2 flex min-w-0 items-center gap-2">
                  {item.updatedAt && (
                    <span className="ui-num truncate text-meta text-ink-3">
                      Updated {formatDate(item.updatedAt)}
                    </span>
                  )}
                  {item.aside && <span className="ml-auto flex shrink-0 items-center gap-2">{item.aside}</span>}
                </div>
              </div>
              {actions && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute right-2 top-2 flex items-center gap-0.5 rounded-md border border-rule bg-panel p-0.5 opacity-0 shadow-pop group-hover:opacity-100 group-focus-within:opacity-100"
                >
                  {actions}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <ul className="ui-card divide-y divide-rule overflow-hidden">
      {items.map((item) => {
        const actions = renderActions?.(item);
        return (
          <li
            key={item.id}
            onClick={() => onOpen(item)}
            className="group flex min-w-0 cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-raised"
          >
            <ProjectAvatar projectId={item.id} className="h-8 w-8 shrink-0" />
            <div className="flex min-w-0 flex-1 flex-col">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpen(item);
                }}
                className="max-w-full truncate text-left text-body font-medium text-ink"
                title={item.name}
                data-tip="Open this project to see its models, batches and runs"
              >
                {item.name}
              </button>
              {item.meta ?? (
                <span className="truncate text-meta text-ink-3" title={item.description || undefined}>
                  {item.description || "No description"}
                </span>
              )}
            </div>
            {item.aside && <div className="flex shrink-0 items-center gap-2">{item.aside}</div>}
            {item.updatedAt && (
              <span
                className="ui-num hidden shrink-0 whitespace-nowrap text-meta text-ink-3 sm:inline"
                title={`Last updated ${formatDate(item.updatedAt)}`}
              >
                {formatDate(item.updatedAt)}
              </span>
            )}
            {actions && (
              <div
                onClick={(e) => e.stopPropagation()}
                className={cn(
                  "flex shrink-0 items-center gap-0.5",
                  "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
                )}
              >
                {actions}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
