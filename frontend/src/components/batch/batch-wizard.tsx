/**
 * Batch Creation Wizard — 4-step flow.
 * Orchestrates step navigation, state management via useReducer, and batch creation API call.
 */

import { useReducer, useMemo, useCallback } from "react";
import type { ProjectFile, CableSubType, BatchMode, FileData } from "@/types/project-files";
import {
  wizardReducer,
  createInitialState,
} from "./batch-wizard-reducer";
import { BatchWizardStepName } from "./batch-wizard-step-name";
import { BatchWizardStepType } from "./batch-wizard-step-type";
import { BatchWizardStepSweeps } from "./batch-wizard-step-sweeps";
import { BatchWizardStepLocation } from "./batch-wizard-step-location";
import { BatchWizardStepReview } from "./batch-wizard-step-review";
import { WizardCloseButton, WizardStepper } from "./wizard-nav";
import { displayLabel, FormLayoutProvider, isWideForm, useMeasuredWidth } from "@/components/ui/form-shell";
import { createBatch, type CreateBatchInput } from "@/lib/batch-files";
import type { ParamDef } from "@/lib/shared-param-defs";
import { locationBatchProblem, sweepableParams } from "@/lib/batch-params";

interface Props {
  projectId: string;
  parentFile: ProjectFile;
  parentFileData: FileData;
  onClose: () => void;
  onCreated: () => void;
}

export function BatchWizard({ projectId, parentFile, parentFileData, onClose, onCreated }: Props) {
  const cableType = parentFile.sub_type as CableSubType;
  const isMagnetic = parentFileData?.magnetic ?? false;
  const defaultMode: BatchMode = cableType === "hvac"
    ? (isMagnetic ? "magnetic" : "non_magnetic")
    : "cable";

  const [state, dispatch] = useReducer(wizardReducer, createInitialState(cableType, defaultMode));
  const [rootRef, width] = useMeasuredWidth<HTMLDivElement>();

  const baseValues: Record<string, string> = useMemo(() => parentFileData?.params ?? {}, [parentFileData]);

  // Only the parameters the parent file uses can be varied (lib/batch-params).
  const availableParams: ParamDef[] = useMemo(
    () => sweepableParams(cableType, state.batchMode, baseValues),
    [cableType, state.batchMode, baseValues],
  );
  // A location batch needs the background geomagnetic field on the parent.
  const locationProblem = useMemo(() => locationBatchProblem(cableType, baseValues), [cableType, baseValues]);

  const handleGenerate = useCallback(async () => {
    dispatch({ type: "SET_GENERATING", generating: true });
    dispatch({ type: "SET_ERROR", error: "" });

    try {
      const isLocation = state.batchMode === "location";
      const oneAtATime = !isLocation && state.design === "one_at_a_time";
      const enabledSweeps = isLocation || oneAtATime
        ? []
        : state.sweepRows.filter((r) => r.enabled && r.values.length > 0);
      const varied = oneAtATime ? state.sensitivityRows.filter((r) => r.enabled && r.bounds) : [];

      const input: CreateBatchInput = {
        name: state.name,
        tag: state.tag,
        parent_file_id: parentFile.id,
        cable_model_type: cableType,
        batch_mode: state.batchMode,
        sweep_parameters: enabledSweeps.map((s) => ({
          key: s.key,
          label: s.label,
          unit: s.unit,
          min: Math.min(...s.values),
          max: Math.max(...s.values),
          step: s.mode === "range" ? parseFloat(s.step) : null,
          values: s.values,
        })),
        ...(oneAtATime ? {
          design: "one_at_a_time" as const,
          sensitivity_parameters: varied.map((r) => ({
            key: r.key,
            label: displayLabel(r.label, r.key),
            unit: r.unit,
            mode: r.mode,
            ...(r.mode === "percent"
              ? { percent: parseFloat(r.percent) }
              : { low: parseFloat(r.low), high: parseFloat(r.high) }),
          })),
        } : {}),
        ...(isLocation ? {
          location_config: {
            waypoints: state.location.waypoints,
            total_points: state.location.numPoints,
            interpolation: "linear" as const,
            date_sweep: {
              mode: state.location.dateSweepMode,
              start_date: state.location.startDate,
              end_date: state.location.endDate,
              num_months: state.location.numMonths,
            },
          },
        } : {}),
      };

      await createBatch(projectId, input);
      onCreated();
    } catch (err) {
      dispatch({
        type: "SET_ERROR",
        error: err instanceof Error ? err.message : "Failed to generate batch",
      });
    } finally {
      dispatch({ type: "SET_GENERATING", generating: false });
    }
  }, [state, projectId, parentFile.id, cableType, onCreated]);

  const parentName = parentFileData?.name ?? parentFile.name;
  const parentTag = parentFileData?.tag ?? "";
  const modelChip = cableType === "hvac" ? "HVAC" : "DC cable";

  return (
    <FormLayoutProvider wide={isWideForm(width)}>
    <div ref={rootRef} className="flex w-full min-w-0 max-w-[880px] flex-col pb-16">
      {/* Header */}
      <header className="mb-4 flex min-w-0 items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="ui-title min-w-0" title="New batch">New batch</h2>
            <span className="ui-chip" data-tip="The cable model every run in this batch uses, taken from the parent file.">{modelChip}</span>
          </div>
          <p
            className="mt-0.5 truncate text-meta text-ink-3"
            title={`From ${parentName}${parentTag ? ` @${parentTag}` : ""}`}
          >
            From <span className="text-ink-2">{parentName}</span>
            {parentTag && <span className="ui-num"> @{parentTag}</span>}
          </p>
        </div>

        {/* Close — every step can be abandoned from the header. */}
        <WizardCloseButton
          onClose={onClose}
          label="Close the batch wizard"
          tip="Closes the wizard without creating the batch. Nothing is saved."
        />
      </header>

      <div className="mb-4 border-b border-rule pb-3">
        <WizardStepper step={state.step} onGoTo={(n) => dispatch({ type: "GO_TO_STEP", step: n })} />
      </div>

      {/* Step content */}
      <div className="min-w-0">
          {state.step === 1 && (
            <div key="step1">
              <BatchWizardStepName
                state={state}
                dispatch={dispatch}
                projectId={projectId}
                parentFileName={parentName}
                parentTag={parentTag}
              />
            </div>
          )}
          {state.step === 2 && (
            <div key="step2">
              <BatchWizardStepType
                state={state}
                dispatch={dispatch}
                parentMagnetic={isMagnetic}
                locationUnavailable={locationProblem}
              />
            </div>
          )}
          {state.step === 3 && (
            <div key="step3">
              {state.batchMode === "location" ? (
                <BatchWizardStepLocation
                  state={state}
                  dispatch={dispatch}
                />
              ) : (
                <BatchWizardStepSweeps
                  state={state}
                  dispatch={dispatch}
                  availableParams={availableParams}
                  baseValues={baseValues}
                />
              )}
            </div>
          )}
          {state.step === 4 && (
            <div key="step4">
              <BatchWizardStepReview
                state={state}
                dispatch={dispatch}
                onGenerate={handleGenerate}
                baseValues={baseValues}
                availableParams={availableParams}
              />
            </div>
          )}
      </div>
    </div>
    </FormLayoutProvider>
  );
}
