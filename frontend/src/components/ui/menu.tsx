import * as RadixMenu from "@radix-ui/react-dropdown-menu";
import { ChevronDown } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Action menu (Radix DropdownMenu): the "Analyse" / "Export" pattern.
 *
 *   <Menu label="Export" icon={Download} items={[
 *     { label: "Image (PNG)", icon: ImageDown, onSelect: savePng },
 *     { label: "Data (CSV)",  icon: FileDown,  onSelect: saveCsv },
 *   ]} />
 *
 * `iconOnly` collapses the trigger to an icon button (the label moves to the
 * tooltip and the accessible name) for tight headers.
 */

export interface MenuItemDef {
  label: string;
  icon?: ComponentType<{ className?: string }>;
  onSelect: () => void;
  disabled?: boolean;
  /** Short hint shown right-aligned in the item (e.g. a shortcut). */
  hint?: string;
  /** What the item does, shown as hover help. */
  tip?: string;
  /** Keyboard shortcut drawn as key caps in the hover help, such as "Ctrl /". */
  keys?: string;
  /** Draws the item as checked / currently active. */
  active?: boolean;
  tone?: "default" | "danger";
}

export interface MenuGroupDef {
  label?: string;
  items: MenuItemDef[];
}

export interface MenuProps {
  label: string;
  icon?: ComponentType<{ className?: string }>;
  /** Flat list, or groups separated by a rule. */
  items?: MenuItemDef[];
  groups?: MenuGroupDef[];
  iconOnly?: boolean;
  /** Trigger style. `ghost` (default) for card headers, `secondary` for toolbars. */
  variant?: "ghost" | "secondary";
  align?: "start" | "center" | "end";
  disabled?: boolean;
  /** Marks the trigger active (e.g. while one of its panels is open). */
  active?: boolean;
  className?: string;
  /** Extra content rendered at the bottom of the menu. */
  footer?: ReactNode;
  /** What the menu offers, shown as hover help on its button. */
  tip?: string;
  /** Names the button for the guided tour. */
  dataTour?: string;
}

export function Menu({
  label,
  icon: Icon,
  items,
  groups,
  iconOnly = false,
  variant = "ghost",
  align = "end",
  disabled = false,
  active = false,
  className,
  footer,
  tip,
  dataTour,
}: MenuProps) {
  const allGroups: MenuGroupDef[] = groups ?? [{ items: items ?? [] }];
  return (
    <RadixMenu.Root modal={false}>
      <RadixMenu.Trigger
        disabled={disabled}
        aria-label={label}
        title={label}
        data-tip={tip}
        data-tour={dataTour}
        data-active={active || undefined}
        className={cn(
          iconOnly
            ? "ui-icon-btn"
            : cn("ui-btn ui-btn-sm", variant === "secondary" ? "ui-btn-secondary" : "ui-btn-ghost"),
          active && !iconOnly && "bg-signal/10 text-signal hover:bg-signal/15 hover:text-signal",
          "data-[state=open]:bg-raised data-[state=open]:text-ink",
          className,
        )}
      >
        {Icon && <Icon className="h-4 w-4" />}
        {!iconOnly && (
          <>
            <span>{label}</span>
            <ChevronDown className="h-3.5 w-3.5 opacity-70" />
          </>
        )}
      </RadixMenu.Trigger>
      <RadixMenu.Portal>
        <RadixMenu.Content align={align} sideOffset={4} collisionPadding={8} className="ui-menu">
          {allGroups.map((group, gi) => (
            <RadixMenu.Group key={group.label ?? `g${gi}`}>
              {gi > 0 && <RadixMenu.Separator className="ui-menu-sep" />}
              {group.label && <RadixMenu.Label className="ui-menu-label">{group.label}</RadixMenu.Label>}
              {group.items.map((item) => {
                const ItemIcon = item.icon;
                return (
                  <RadixMenu.Item
                    key={item.label}
                    disabled={item.disabled}
                    onSelect={item.onSelect}
                    data-tip={item.tip}
                    data-tip-keys={item.keys}
                    className={cn(
                      "ui-menu-item",
                      item.tone === "danger" && "text-alert",
                      item.active && "text-signal",
                    )}
                  >
                    {ItemIcon && <ItemIcon className="h-4 w-4 shrink-0 text-ink-2" />}
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {item.hint && <span className="ui-num text-meta text-ink-3">{item.hint}</span>}
                  </RadixMenu.Item>
                );
              })}
            </RadixMenu.Group>
          ))}
          {footer}
        </RadixMenu.Content>
      </RadixMenu.Portal>
    </RadixMenu.Root>
  );
}
