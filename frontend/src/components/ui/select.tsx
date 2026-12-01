import * as RadixSelect from "@radix-ui/react-select";
import { Check, ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Dropdown built on Radix Select: the one sanctioned select in the app.
 *
 * The trigger never wraps: the chosen label truncates and the full text is on
 * the trigger's `title`. Items keep their label on one line; an item's
 * description is prose and may wrap inside the (bounded) menu width.
 */

export interface SelectItemDef {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

export interface SelectGroupDef {
  label?: string;
  items: SelectItemDef[];
}

export interface SelectProps {
  value?: string;
  onValueChange?: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  /** Small line under the trigger: hint, or reason it is disabled. */
  hint?: string;
  /** Label above the trigger (sentence case). */
  label?: string;
  groups: SelectGroupDef[];
  className?: string;
  /** Renders the hint as a validation problem. */
  invalid?: boolean;
  name?: string;
  id?: string;
  /** `sm` = 28 px trigger for dense toolbars; default 32 px. */
  size?: "sm" | "md";
  /** Accessible name when there is no visible label. */
  "aria-label"?: string;
  /** What the choice does, shown as hover help on the trigger. */
  tip?: string;
  /** Names the trigger for the guided tour. */
  dataTour?: string;
}

export function Select({
  value,
  onValueChange,
  placeholder = "Select…",
  disabled = false,
  hint,
  label,
  groups,
  className,
  invalid = false,
  name,
  id,
  size = "md",
  "aria-label": ariaLabel,
  tip,
  dataTour,
}: SelectProps) {
  const hasItems = groups.some((g) => g.items.length > 0);
  const isDisabled = disabled || !hasItems;
  const selected = groups.flatMap((g) => g.items).find((i) => i.value === value);

  return (
    <div className={cn("ui-field", className)}>
      {label && (
        <span className="ui-label" title={label}>
          {label}
        </span>
      )}

      <RadixSelect.Root
        // Always controlled: `undefined` would make Radix switch modes when a
        // value arrives (the Input select starts empty and is filled later).
        value={value ?? ""}
        onValueChange={onValueChange}
        disabled={isDisabled}
        name={name}
      >
        <RadixSelect.Trigger
          id={id}
          aria-label={ariaLabel ?? label}
          aria-invalid={invalid || undefined}
          title={selected?.label ?? placeholder}
          data-tip={tip}
          data-tour={dataTour}
          className={cn(
            "group flex w-full min-w-0 items-center justify-between gap-2 rounded-md border bg-sunken text-left text-ink",
            size === "sm" ? "h-7 px-2 text-label" : "h-8 px-2.5 text-body",
            "outline-none",
            invalid ? "border-alert/70" : "border-rule",
            !isDisabled && "hover:border-rule-strong data-[state=open]:border-ink-3",
            isDisabled && "pointer-events-none opacity-50",
          )}
        >
          <span className="min-w-0 flex-1 truncate">
            <RadixSelect.Value placeholder={<span className="text-ink-3">{placeholder}</span>} />
          </span>
          <RadixSelect.Icon asChild>
            <ChevronDown className="h-4 w-4 shrink-0 text-ink-3 group-hover:text-ink-2" />
          </RadixSelect.Icon>
        </RadixSelect.Trigger>

        <RadixSelect.Portal>
          <RadixSelect.Content
            position="popper"
            sideOffset={4}
            collisionPadding={8}
            className={cn(
              "z-[120] overflow-hidden rounded-lg border border-rule bg-panel shadow-pop",
              "min-w-[var(--radix-select-trigger-width)] max-w-[min(30rem,calc(100vw-16px))]",
              "max-h-[min(24rem,var(--radix-select-content-available-height))]",
            )}
          >
            <RadixSelect.ScrollUpButton className="flex h-6 items-center justify-center text-ink-3">
              <ChevronUp className="h-3.5 w-3.5" />
            </RadixSelect.ScrollUpButton>

            <RadixSelect.Viewport className="p-1">
              {groups.map((group, gi) => (
                <RadixSelect.Group key={group.label ?? `group-${gi}`}>
                  {gi > 0 && <RadixSelect.Separator className="ui-menu-sep" />}
                  {group.label && (
                    <RadixSelect.Label className="ui-menu-label truncate" title={group.label}>
                      {group.label}
                    </RadixSelect.Label>
                  )}
                  {group.items.map((item) => (
                    <RadixSelect.Item
                      key={item.value}
                      value={item.value}
                      disabled={item.disabled}
                      title={item.label}
                      className={cn(
                        "relative flex select-none flex-col rounded-md py-1.5 pl-2.5 pr-8",
                        "text-body text-ink outline-none",
                        "data-[highlighted]:bg-raised",
                        "data-[disabled]:pointer-events-none data-[disabled]:opacity-40",
                      )}
                    >
                      <span className="truncate">
                        <RadixSelect.ItemText>{item.label}</RadixSelect.ItemText>
                      </span>
                      {item.description && (
                        <span className="text-meta text-ink-3">{item.description}</span>
                      )}
                      <RadixSelect.ItemIndicator className="absolute right-2.5 top-2">
                        <Check className="h-4 w-4 text-signal" />
                      </RadixSelect.ItemIndicator>
                    </RadixSelect.Item>
                  ))}
                </RadixSelect.Group>
              ))}
            </RadixSelect.Viewport>

            <RadixSelect.ScrollDownButton className="flex h-6 items-center justify-center text-ink-3">
              <ChevronDown className="h-3.5 w-3.5" />
            </RadixSelect.ScrollDownButton>
          </RadixSelect.Content>
        </RadixSelect.Portal>
      </RadixSelect.Root>

      {hint && <span className={cn("ui-help", invalid && "text-alert")}>{hint}</span>}
    </div>
  );
}

/** Convenience: a single ungrouped list of items. */
export function toGroup(items: SelectItemDef[], label?: string): SelectGroupDef[] {
  return [{ label, items }];
}
