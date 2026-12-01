import { Fragment } from "react";
import { cn } from "@/lib/utils";

export interface BreadcrumbItem {
  label: string;
  onClick?: () => void;
}

interface BreadcrumbsProps {
  items: BreadcrumbItem[];
  className?: string;
}

/**
 * `Projects / North Sea Cable Study`. One line, always: earlier crumbs keep
 * their width and the last one truncates, with its full text in `title`.
 */
export function Breadcrumbs({ items, className }: BreadcrumbsProps) {
  return (
    <nav aria-label="Breadcrumb" className={cn("flex min-w-0 items-center", className)}>
      <ol className="flex min-w-0 items-center gap-1.5 text-body">
        {items.map((item, i) => {
          const last = i === items.length - 1;
          return (
            <Fragment key={`${i}-${item.label}`}>
              {i > 0 && (
                <li aria-hidden="true" className="shrink-0 text-ink-3">
                  /
                </li>
              )}
              <li className={cn("flex min-w-0 items-center", !last && "shrink-0")}>
                {item.onClick ? (
                  <button
                    type="button"
                    onClick={item.onClick}
                    title={item.label}
                    data-tip="Go back to this level"
                    className="max-w-[16rem] truncate rounded px-1 -mx-1 text-ink-2 hover:text-ink"
                  >
                    {item.label}
                  </button>
                ) : (
                  <span
                    className={cn("truncate", last ? "text-ink font-medium" : "text-ink-2")}
                    title={item.label}
                    aria-current={last ? "page" : undefined}
                  >
                    {item.label}
                  </span>
                )}
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
