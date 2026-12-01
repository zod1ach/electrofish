/**
 * Wizard Step 2: Batch type configuration.
 * HVAC: Magnetic / Non-Magnetic toggle.
 * DC Bipole: Cable Mode / Location Mode selection.
 */

import { ArrowRight } from "lucide-react";
import type { BatchMode } from "@/types/project-files";
import type { WizardState, WizardAction } from "./batch-wizard-reducer";
import { cn } from "@/lib/utils";
import { WizardFooter } from "./wizard-nav";

interface Props {
  state: WizardState;
  dispatch: React.Dispatch<WizardAction>;
  parentMagnetic?: boolean;
  /** Why a location transect cannot be made from the parent, or null when it can. */
  locationUnavailable?: string | null;
}

const HVAC_OPTIONS: { value: BatchMode; label: string; description: string; tip: string }[] = [
  {
    value: "non_magnetic",
    label: "Non-magnetic",
    description: "Standard HVAC calculation without armour effects.",
    tip: "Runs the non-magnetic model. Choose it for cables whose armour does not screen the field.",
  },
  {
    value: "magnetic",
    label: "Magnetic armour",
    description: "Adds the magnetic armour parameters to what can be swept.",
    tip: "Runs the magnetic armour model, which reduces the field outside the cable. The armour parameters can then be swept too.",
  },
];

const DC_OPTIONS: { value: BatchMode; label: string; description: string; tip: string }[] = [
  {
    value: "cable",
    label: "Cable parameters",
    description: "Sweep cable parameters at one fixed location.",
    tip: "Varies the cable's own parameters, such as current or burial depth, with the Earth field held fixed.",
  },
  {
    value: "location",
    label: "Location transect",
    description: "Keep the cable fixed and move it along a line on the map, over one or more dates.",
    tip: "Keeps the cable the same and looks up the Earth field at points along a line you draw, for one or more dates.",
  },
];

export function BatchWizardStepType({ state, dispatch, parentMagnetic, locationUnavailable }: Props) {
  const isHvac = state.cableModelType === "hvac";
  const options = isHvac ? HVAC_OPTIONS : DC_OPTIONS;

  return (
    <>
      <section className="ui-card p-4">
        <h3 className="ui-heading">Batch type</h3>
        <p className="ui-help mt-0.5 max-w-[64ch]">
          {isHvac ? "Choose the calculation for every run in this batch." : "Choose what the batch varies."}
          {isHvac && parentMagnetic !== undefined && (
            <> The parent file is {parentMagnetic ? "magnetic" : "non-magnetic"}.</>
          )}
        </p>

        <div role="radiogroup" aria-label="Batch type" className="mt-4 grid gap-2">
          {options.map((opt) => {
            const selected = state.batchMode === opt.value;
            const unavailable = opt.value === "location" ? locationUnavailable ?? null : null;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={!!unavailable}
                onClick={() => dispatch({ type: "SET_BATCH_MODE", mode: opt.value })}
                data-tip={unavailable ?? opt.tip}
                className={cn(
                  "flex w-full min-w-0 items-start gap-3 rounded-md border px-3 py-2.5 text-left",
                  unavailable
                    ? "cursor-default border-rule bg-sunken opacity-60"
                    : selected
                      ? "border-signal/60 bg-signal/[0.04]"
                      : "border-rule bg-sunken hover:border-rule-strong hover:bg-raised",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
                    selected ? "border-signal" : "border-ink-3",
                  )}
                >
                  {selected && <span className="h-2 w-2 rounded-full bg-signal" />}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate text-body font-medium text-ink" title={opt.label} data-tip={unavailable ?? opt.tip}>
                    {opt.label}
                  </span>
                  <span className="ui-help">{unavailable ?? opt.description}</span>
                </span>
              </button>
            );
          })}
        </div>
      </section>

      <WizardFooter onBack={() => dispatch({ type: "PREV_STEP" })}>
        <button
          type="button"
          className="ui-btn ui-btn-primary"
          onClick={() => dispatch({ type: "NEXT_STEP" })}
          data-tip={
            state.batchMode === "location"
              ? "Goes on to draw the route and choose the dates."
              : "Goes on to choose which parameters to vary and their values."
          }
        >
          Next
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </WizardFooter>
    </>
  );
}
