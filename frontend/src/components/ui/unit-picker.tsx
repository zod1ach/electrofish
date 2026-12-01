import { useCallback, useState } from "react";
import * as RadixMenu from "@radix-ui/react-dropdown-menu";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { shownText, toStored, type UnitDraft } from "@/lib/input-units";

export const UNIT_PICKER_TIP = "Change the unit this value is typed in. The value is converted, not changed.";

/**
 * The unit inside an input box, as a small button that opens a menu of the
 * units the value may be typed in. Sits at the right of the box, never wraps.
 */
export function UnitPicker({
  unit,
  choices,
  onChange,
  disabled = false,
  className,
}: {
  unit: string;
  choices: readonly string[];
  onChange: (unit: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <RadixMenu.Root modal={false}>
      <RadixMenu.Trigger
        disabled={disabled}
        aria-label={`Unit: ${unit}`}
        data-tip={UNIT_PICKER_TIP}
        className={cn(
          "ui-unit inline-flex h-6 shrink-0 cursor-pointer items-center gap-0.5 rounded-sm px-1.5",
          "transition-colors duration-[120ms] hover:bg-raised hover:text-ink",
          "data-[state=open]:bg-raised data-[state=open]:text-ink disabled:cursor-default disabled:opacity-60",
          className,
        )}
      >
        <span>{unit}</span>
        <ChevronDown className="h-3 w-3 opacity-70" aria-hidden="true" />
      </RadixMenu.Trigger>
      <RadixMenu.Portal>
        <RadixMenu.Content align="end" sideOffset={4} collisionPadding={8} className="ui-menu min-w-[112px]">
          <RadixMenu.Label className="ui-menu-label">Type the value in</RadixMenu.Label>
          <RadixMenu.RadioGroup value={unit} onValueChange={onChange}>
            {choices.map((choice) => (
              <RadixMenu.RadioItem
                key={choice}
                value={choice}
                className={cn("ui-menu-item ui-num", choice === unit && "text-signal")}
              >
                {choice}
              </RadixMenu.RadioItem>
            ))}
          </RadixMenu.RadioGroup>
        </RadixMenu.Content>
      </RadixMenu.Portal>
    </RadixMenu.Root>
  );
}

/**
 * The text of a box whose value is stored in `storedUnit` but shown and typed
 * in `displayUnit`. Every keystroke is converted, so the caller's state stays
 * in the stored unit; what was typed is kept on screen while it still stands
 * for the stored value.
 */
export function useUnitText(
  stored: string,
  storedUnit: string,
  displayUnit: string,
  onChange: ((stored: string) => void) | undefined,
): [string, (typed: string) => void] {
  const [draft, setDraft] = useState<UnitDraft | null>(null);
  const text = shownText(stored, draft, storedUnit, displayUnit);
  const setText = useCallback(
    (typed: string) => {
      const next = toStored(typed, storedUnit, displayUnit);
      setDraft({ text: typed, stored: next, unit: displayUnit });
      onChange?.(next);
    },
    [storedUnit, displayUnit, onChange],
  );
  return [text, setText];
}
