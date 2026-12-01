/**
 * Wizard Step 3: Configure parameter sweeps.
 * Shows all available params as toggleable sweep rows with live combo counter.
 *
 * Two designs: every combination of the swept values (a cartesian product),
 * or one parameter at a time (a sensitivity study: the base run, then each
 * ticked parameter at its low and its high value, 2N + 1 runs).
 */

import { useEffect } from "react";
import { ArrowRight } from "lucide-react";
import type { BatchDesign, WizardState, WizardAction } from "./batch-wizard-reducer";
import { sensitivityProblem } from "./batch-wizard-reducer";
import { SWEEP_GRID_COLS, SweepParamRow } from "./sweep-param-row";
import { SENSITIVITY_GRID_COLS, SensitivityParamRow } from "./sensitivity-param-row";
import { ComboCounter, WizardFooter } from "./wizard-nav";
import { estimateSizeBytes } from "@/lib/sweep-utils";
import { BATCH_CAP, AVG_FILE_SIZES } from "@/lib/shared-param-defs";
import type { ParamDef } from "@/lib/shared-param-defs";
import { cn } from "@/lib/utils";
import { displayLabel, useMeasuredWidth } from "@/components/ui/form-shell";

interface Props {
  state: WizardState;
  dispatch: React.Dispatch<WizardAction>;
  availableParams: ParamDef[];
  baseValues: Record<string, string>;
}

/** Below this list width a sweep row becomes two lines. */
const ONE_LINE_MIN = 720;

const DESIGNS: { id: BatchDesign; label: string; tip: string }[] = [
  {
    id: "every_combination",
    label: "Every combination",
    tip: "Makes one run for every combination of the swept values. Use it to map how parameters interact.",
  },
  {
    id: "one_at_a_time",
    label: "One at a time (sensitivity)",
    tip: "Varies each parameter on its own with the rest at the parent file's values. Use it to see which parameter matters most.",
  },
];

export function BatchWizardStepSweeps({ state, dispatch, availableParams, baseValues }: Props) {
  const [listRef, listWidth] = useMeasuredWidth<HTMLDivElement>();
  const compact = listWidth > 0 && listWidth < ONE_LINE_MIN;

  // Initialize sweep rows from available params
  useEffect(() => {
    if (state.sweepRows.length === 0 && availableParams.length > 0) {
      dispatch({ type: "INIT_SWEEP_ROWS", params: availableParams, baseValues });
    }
  }, [availableParams, baseValues, state.sweepRows.length, dispatch]);

  const oneAtATime = state.design === "one_at_a_time";

  const total = state.totalCombinations;
  const sizeKey = state.cableModelType === "hvac"
    ? (state.batchMode === "magnetic" ? "hvac_magnetic" : "hvac_non_magnetic")
    : "dc_cable";
  const estSize = estimateSizeBytes(total, AVG_FILE_SIZES[sizeKey] ?? 12_000);

  const enabledCount = state.sweepRows.filter((r) => r.enabled).length;
  const problem = oneAtATime
    ? sensitivityProblem(state, (row) => displayLabel(row.label, row.key))
    : null;
  const canAdvance = total > 0 && total <= BATCH_CAP.MAX && !problem;

  /* Zero sweeps means zero files: the backend's generator returns early on an
   * empty axis list, so say so instead of showing "within limits" on a batch
   * that would write nothing. */
  const zeroReason = oneAtATime
    ? (problem ?? "Tick at least one parameter to vary")
    : enabledCount > 0
      ? "Enabled sweeps need a range or a list"
      : "Tick at least one parameter to sweep";

  return (
    <>
      <section className="ui-card p-4">
        <h3 className="ui-heading">Sweeps</h3>
        <div className="ui-segmented mt-2" role="group" aria-label="Batch design">
          {DESIGNS.map((d) => (
            <button
              key={d.id}
              type="button"
              className="ui-segment whitespace-nowrap"
              aria-pressed={state.design === d.id}
              data-tip={d.tip}
              onClick={() => dispatch({ type: "SET_DESIGN", design: d.id })}
            >
              {d.label}
            </button>
          ))}
        </div>
        {oneAtATime ? (
          <p className="ui-help mt-2 max-w-[64ch]">
            Tick the parameters to vary and give each a low and a high value, as ± a percentage of the
            base value or as numbers. One run keeps every parameter at the parent file&apos;s values;
            then each ticked parameter runs at its low and at its high value with the rest at base.
          </p>
        ) : (
          <p className="ui-help mt-2 max-w-[64ch]">
            Tick the parameters to vary and give each a range (min, max, step) or a list of values. Every
            combination becomes one run; the rest stay at the parent file&apos;s values.
          </p>
        )}

        <div ref={listRef} className="mt-4 min-w-0 overflow-hidden rounded-md border border-rule">
          {oneAtATime && !compact && (
            <div
              className={cn(
                "grid h-8 items-center gap-x-3 border-b border-rule bg-sunken px-2 text-meta text-ink-3",
                SENSITIVITY_GRID_COLS,
              )}
              aria-hidden="true"
            >
              <span className="pl-[26px]">Parameter</span>
              <span className="text-right">Base</span>
              <span>Vary by</span>
              <span>Amount</span>
              <span className="text-right">Low</span>
              <span className="text-right">High</span>
            </div>
          )}
          {oneAtATime &&
            state.sensitivityRows.map((row) => (
              <SensitivityParamRow key={row.key} row={row} compact={compact} dispatch={dispatch} />
            ))}
          {!oneAtATime && !compact && (
            <div
              className={cn(
                "grid h-8 items-center gap-x-3 border-b border-rule bg-sunken px-2 text-meta text-ink-3",
                SWEEP_GRID_COLS,
              )}
              aria-hidden="true"
            >
              <span className="pl-[26px]">Parameter</span>
              <span>Mode</span>
              <span>Min</span>
              <span>Max</span>
              <span>Step</span>
              <span className="text-right">Values</span>
            </div>
          )}
          {!oneAtATime && state.sweepRows.map((row) => (
            <SweepParamRow
              key={row.key}
              row={row}
              compact={compact}
              baseValue={baseValues[row.key] ?? String(availableParams.find((p) => p.key === row.key)?.default ?? "")}
              dispatch={dispatch}
            />
          ))}
        </div>
      </section>

      <WizardFooter
        onBack={() => dispatch({ type: "PREV_STEP" })}
        info={<ComboCounter total={total} sizeBytes={estSize} zeroReason={zeroReason} />}
      >
        <button
          type="button"
          className="ui-btn ui-btn-primary"
          disabled={!canAdvance}
          onClick={() => dispatch({ type: "NEXT_STEP" })}
          data-tip={`Goes on to review the batch before it is generated. Needs at least one file and no more than ${BATCH_CAP.MAX}.`}
        >
          Next
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </WizardFooter>
    </>
  );
}
