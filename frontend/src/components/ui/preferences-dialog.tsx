import { useSyncExternalStore } from "react";
import { ModalShell } from "@/components/ui/modal-shell";
import { getHoverHelp, setHoverHelp, subscribeHoverHelp } from "@/lib/hover-help";
import { useUnitPrefs } from "@/hooks/use-unit-prefs";
import { fmtNum } from "@/lib/plot-ops";
import {
  EARTH_UNITS,
  ELECTRIC_UNITS,
  FLUX_UNITS,
  displayValue,
  isDefaultUnitPrefs,
  resetUnitPrefs,
  setUnitPrefs,
  type UnitPrefs,
} from "@/lib/unit-prefs";

/**
 * Units and preferences: how field values are shown in plots, results,
 * derived views, figures and exports. A choice applies at once and is kept on
 * this computer; stored runs are not changed.
 */
export function PreferencesDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const prefs = useUnitPrefs();
  return (
    <ModalShell
      open={open}
      onClose={onClose}
      title="Preferences"
      description="Choose the units for field values in plots, results, figures and exported files, and whether hover help appears. Stored runs never change."
      footer={
        <>
          <button type="button" className="ui-btn ui-btn-ghost" onClick={resetUnitPrefs} disabled={isDefaultUnitPrefs(prefs)}>
            Restore defaults
          </button>
          <button type="button" className="ui-btn ui-btn-primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      <div className="space-y-5 pt-1">
        <UnitChoice
          label="Magnetic flux density"
          name="flux"
          units={FLUX_UNITS}
          value={prefs.flux}
          onChange={(flux) => setUnitPrefs({ flux })}
          example={example(100, "µT", prefs)}
          help="The cable's field. 1 µT = 0.001 mT = 10 mG = 0.01 G = 1000 nT. A/m gives the field strength H = B / µ₀ for each flux density (1 µT is 0.796 A/m), as in free space or sea water. Labels keep the symbol B."
        />
        <UnitChoice
          label="Electric field"
          name="electric"
          units={ELECTRIC_UNITS}
          value={prefs.electric}
          onChange={(electric) => setUnitPrefs({ electric })}
          example={example(0.05, "V/m", prefs)}
          help="The field induced by an AC cable. 1 V/m = 1000 mV/m = 1 000 000 µV/m."
        />
        <UnitChoice
          label="Earth's field"
          name="earth"
          units={EARTH_UNITS}
          value={prefs.earth}
          onChange={(earth) => setUnitPrefs({ earth })}
          example={example(50000, "nT", prefs)}
          help="The geomagnetic field and the fields compared with it: the WMM maps, the Earth's field components, the anomaly and the cable's field at the sea surface."
        />
        <HoverHelpChoice />
      </div>
    </ModalShell>
  );
}

/** Hover help on or off: the explanation that appears beside a control. */
function HoverHelpChoice() {
  const on = useSyncExternalStore(subscribeHoverHelp, getHoverHelp, getHoverHelp);
  return (
    <section className="space-y-1.5 border-t border-rule pt-4">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <h3 className="text-body font-medium text-ink">Hover help</h3>
        <div role="radiogroup" aria-label="Hover help" className="ui-segmented h-7 shrink-0">
          {([
            [true, "On"],
            [false, "Off"],
          ] as const).map(([value, label]) => (
            <button
              key={label}
              type="button"
              role="radio"
              aria-checked={on === value}
              className="ui-segment h-full"
              data-tip={value ? "Show what each control does when the pointer rests on it" : "Show no explanations on hover"}
              onClick={() => setHoverHelp(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <p className="ui-help">
        A short explanation appears when the pointer rests on a button, a field or a plot tool, or when it gets keyboard focus.
      </p>
    </section>
  );
}

function example(value: number, unit: string, prefs: UnitPrefs): string {
  const shown = displayValue(value, unit, prefs);
  return shown.unit === unit ? `${fmtNum(value)} ${unit}` : `${fmtNum(value)} ${unit} reads as ${fmtNum(shown.value, 4)} ${shown.unit}`;
}

function UnitChoice<T extends string>({
  label,
  name,
  units,
  value,
  onChange,
  help,
  example: exampleText,
}: {
  label: string;
  name: string;
  units: readonly T[];
  value: T;
  onChange: (unit: T) => void;
  help: string;
  example: string;
}) {
  const id = `unit-pref-${name}`;
  return (
    <section className="space-y-1.5">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <h3 id={id} className="ui-heading" title={label}>
          {label}
        </h3>
        <div role="radiogroup" aria-labelledby={id} className="ui-segmented">
          {units.map((unit) => (
            <button
              key={unit}
              type="button"
              role="radio"
              aria-checked={unit === value}
              aria-pressed={unit === value}
              onClick={() => onChange(unit)}
              className="ui-segment ui-num"
            >
              {unit}
            </button>
          ))}
        </div>
      </div>
      <p className="ui-help">{help}</p>
      <p className="ui-num text-meta text-ink-2">Example: {exampleText}</p>
    </section>
  );
}
