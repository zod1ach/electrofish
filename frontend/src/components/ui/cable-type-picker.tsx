import * as RadixMenu from "@radix-ui/react-dropdown-menu";
import { Cable, Plus, Zap, type LucideIcon } from "lucide-react";

/**
 * "+" on a sidebar section that opens a small menu of model types. Shared by
 * the cable and WMM pickers. The trigger takes a `tabIndex` so the file tree's
 * roving tabindex can keep it out of the tab order until its row is active.
 */
export interface TypeMenuOption<T extends string> {
  id: T;
  label: string;
  hint: string;
  icon: LucideIcon;
  /** Hover help for the item: what it adds and when to choose it. */
  tip?: string;
}

interface TypeMenuProps<T extends string> {
  label: string;
  options: TypeMenuOption<T>[];
  onSelect: (id: T) => void;
  tabIndex?: number;
  disabled?: boolean;
  /** What the menu adds, shown as hover help on its button. */
  tip?: string;
  /** Names the button for the guided tour. */
  dataTour?: string;
}

export function TypeMenu<T extends string>({ label, options, onSelect, tabIndex, disabled, tip, dataTour }: TypeMenuProps<T>) {
  return (
    <RadixMenu.Root modal={false}>
      <RadixMenu.Trigger
        className="ui-icon-btn h-6 w-6 data-[state=open]:bg-raised data-[state=open]:text-ink"
        aria-label={label}
        title={label}
        data-tip={tip}
        data-tour={dataTour}
        tabIndex={tabIndex}
        disabled={disabled}
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
      </RadixMenu.Trigger>
      <RadixMenu.Portal>
        <RadixMenu.Content align="start" side="bottom" sideOffset={4} collisionPadding={8} className="ui-menu w-60">
          <RadixMenu.Label className="ui-menu-label">{label}</RadixMenu.Label>
          {options.map(({ id, label: itemLabel, hint, icon: Icon, tip: itemTip }) => (
            <RadixMenu.Item
              key={id}
              onSelect={() => onSelect(id)}
              data-tip={itemTip}
              className="ui-menu-item h-auto items-start py-1.5"
            >
              <Icon className="mt-0.5 h-4 w-4 shrink-0 text-ink-2" aria-hidden="true" />
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{itemLabel}</span>
                <span className="truncate text-meta text-ink-3" title={hint}>
                  {hint}
                </span>
              </span>
            </RadixMenu.Item>
          ))}
        </RadixMenu.Content>
      </RadixMenu.Portal>
    </RadixMenu.Root>
  );
}

const CABLE_OPTIONS: TypeMenuOption<"hvac" | "dc_bipole">[] = [
  { id: "hvac", label: "HVAC cable", hint: "Three-phase AC, optional armour", icon: Cable, tip: "Add a three-core AC cable. Choose this for export or array cables, with or without steel armour." },
  { id: "dc_bipole", label: "DC cable", hint: "Bipole, monopole or monopole with return", icon: Zap, tip: "Add a DC cable. Its static field adds to the Earth's field and can deflect a compass." },
];

interface CableTypePickerProps {
  onSelect: (subType: "hvac" | "dc_bipole") => void;
  tabIndex?: number;
}

export function CableTypePicker({ onSelect, tabIndex }: CableTypePickerProps) {
  return (
    <TypeMenu
      label="New cable model"
      options={CABLE_OPTIONS}
      onSelect={onSelect}
      tabIndex={tabIndex}
      tip="Add a cable to the project: an HVAC (three-core AC) cable or a DC cable"
      dataTour="add-cable"
    />
  );
}
