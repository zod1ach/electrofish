/**
 * Wizard Step 4: Review configuration and generate batch files.
 */

import type { ReactNode } from "react";
import { FilePlus2, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { estimateSizeBytes } from "@/lib/sweep-utils";
import { BATCH_CAP, AVG_FILE_SIZES, type ParamDef } from "@/lib/shared-param-defs";
import { displayLabel } from "@/components/ui/form-shell";
import { ComboCounter, WizardFooter } from "./wizard-nav";
import type { WizardState, WizardAction } from "./batch-wizard-reducer";
import { sensitivityProblem, validateDateSweep } from "./batch-wizard-reducer";
import { formatValue } from "@/lib/units";

interface Props {
  state: WizardState;
  dispatch: React.Dispatch<WizardAction>;
  onGenerate: () => Promise<void> | void;
  baseValues: Record<string, string>;
  /** The parameter definitions, for defaults when the parent lacks a value. */
  availableParams?: ParamDef[];
}

const MODE_LABELS: Record<string, string> = {
  non_magnetic: "Non-magnetic",
  magnetic: "Magnetic armour",
  cable: "Cable parameters",
  location: "Location transect",
};

const DATE_MODE_LABELS: Record<string, string> = {
  single: "Single date",
  daily: "Daily",
  monthly: "Monthly",
};

/** One label/value line of the summary. */
function SummaryRow({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return (
    <div className="grid min-w-0 grid-cols-[120px_minmax(0,1fr)] items-baseline gap-3 py-1">
      <dt className="truncate text-label text-ink-3" title={label}>{label}</dt>
      <dd className="min-w-0 truncate text-body text-ink" title={title}>{children}</dd>
    </div>
  );
}

export function BatchWizardStepReview({ state, dispatch, onGenerate, baseValues, availableParams = [] }: Props) {
  const isLocation = state.batchMode === "location";
  const oneAtATime = !isLocation && state.design === "one_at_a_time";
  const enabledSweeps = state.sweepRows.filter((r) => r.enabled && r.values.length > 0);
  const varied = state.sensitivityRows.filter((r) => r.enabled && r.bounds);
  const variedKeys = new Set(varied.map((r) => r.key));
  const fixedParams = oneAtATime
    ? state.sweepRows.filter((r) => !variedKeys.has(r.key))
    : state.sweepRows.filter((r) => !r.enabled);
  const designProblem = oneAtATime
    ? sensitivityProblem(state, (row) => displayLabel(row.label, row.key))
    : null;
  const sizeKey = state.cableModelType === "hvac"
    ? (state.batchMode === "magnetic" ? "hvac_magnetic" : "hvac_non_magnetic")
    : "dc_cable";
  const estSize = estimateSizeBytes(
    state.totalCombinations,
    (isLocation ? AVG_FILE_SIZES.dc_location : AVG_FILE_SIZES[sizeKey]) ?? 12_000,
  );

  /* Same client-side WMM window check as the location step, repeated here so
   * Generate is disabled before the request rather than after a 400. When a
   * request does fail, `state.error` below holds the backend's own sentence
   * (`ApiError.message`) and takes precedence over this one. */
  const dateError = isLocation ? validateDateSweep(state.location) : null;
  const canGenerate =
    !state.isGenerating &&
    state.totalCombinations > 0 &&
    state.totalCombinations <= BATCH_CAP.MAX &&
    !dateError &&
    !designProblem;

  const typeLabel = `${state.cableModelType === "hvac" ? "HVAC" : "DC cable"}; ${MODE_LABELS[state.batchMode] ?? state.batchMode}`;
  const loc = state.location;
  const dateSummary =
    loc.dateSweepMode === "single"
      ? loc.startDate
      : loc.dateSweepMode === "daily"
        ? `${loc.startDate} to ${loc.endDate}`
        : `${loc.numMonths} month${loc.numMonths === 1 ? "" : "s"} from ${loc.startDate}`;

  const fallback = (key: string) => {
    const def = availableParams.find((p) => p.key === key);
    return def ? String(def.default) : "";
  };

  return (
    <>
      <div className="flex flex-col gap-4">
        <section className="ui-card p-4">
          <h3 className="ui-heading">Review</h3>
          <p className="ui-help mt-0.5">Check the batch before its files are generated.</p>

          <dl className="mt-3 divide-y divide-rule">
            <SummaryRow label="Name" title={state.name}>{state.name}</SummaryRow>
            <SummaryRow label="Tag" title={`@${state.tag}`}>
              <span className="ui-num">@{state.tag}</span>
            </SummaryRow>
            <SummaryRow label="Type" title={typeLabel}>{typeLabel}</SummaryRow>
            {!isLocation && (
              <SummaryRow label="Design" title={oneAtATime ? "One at a time (sensitivity)" : "Every combination"}>
                {oneAtATime ? "One at a time (sensitivity)" : "Every combination"}
              </SummaryRow>
            )}
            {isLocation && (
              <>
                <SummaryRow label="Route" title={`Waypoints: ${loc.waypoints.length}; Sample points: ${loc.numPoints}`}>
                  Waypoints: <span className="ui-num">{loc.waypoints.length}</span>; Sample points:{" "}
                  <span className="ui-num">{loc.numPoints}</span>
                </SummaryRow>
                <SummaryRow label="Dates" title={`${DATE_MODE_LABELS[loc.dateSweepMode]}: ${dateSummary}`}>
                  {DATE_MODE_LABELS[loc.dateSweepMode]}: <span className="ui-num">{dateSummary}</span>
                </SummaryRow>
              </>
            )}
          </dl>
        </section>

        {oneAtATime && (
          <section className="ui-card p-4">
            <h3 className="ui-heading">
              Varied one at a time <span className="ui-num font-normal text-ink-3">{varied.length}</span>
            </h3>
            <p className="ui-help mt-0.5">
              Each runs at its low and at its high value with the rest at base, after one run at base.
            </p>
            <div className="mt-3 overflow-hidden rounded-md border border-rule">
              <div
                className="grid h-8 min-w-0 grid-cols-[minmax(0,180px)_minmax(0,1fr)_72px] items-center gap-3 border-b border-rule bg-sunken px-3 text-meta text-ink-3"
                aria-hidden="true"
              >
                <span>Parameter</span>
                <span>Low, base, high</span>
                <span className="text-right">Vary by</span>
              </div>
              {varied.map((r) => {
                const label = displayLabel(r.label, r.key);
                const text = `${formatValue(r.bounds!.low, "", 6)}, ${formatValue(r.base, "", 6)}, ${formatValue(r.bounds!.high, "", 6)}`;
                const by = r.mode === "percent" ? `± ${r.percent.trim()} %` : "Values";
                return (
                  <div
                    key={r.key}
                    className="grid min-w-0 grid-cols-[minmax(0,180px)_minmax(0,1fr)_72px] items-center gap-3 border-b border-rule px-3 py-2 last:border-b-0"
                  >
                    <span className="truncate text-body text-ink" title={label}>{label}</span>
                    <span className="ui-num min-w-0 truncate text-label text-ink-2" title={`${text} ${r.unit}`.trim()}>
                      {text} <span className="text-ink-3">{r.unit}</span>
                    </span>
                    <span className="ui-num truncate text-right text-label text-ink" title={by}>{by}</span>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {!isLocation && !oneAtATime && (
          <section className="ui-card p-4">
            <h3 className="ui-heading">
              Swept parameters <span className="ui-num font-normal text-ink-3">{enabledSweeps.length}</span>
            </h3>
            <div className="mt-3 overflow-hidden rounded-md border border-rule">
              {enabledSweeps.map((s) => {
                const label = displayLabel(s.label, s.key);
                const text =
                  s.mode === "range"
                    ? `${s.min} to ${s.max}, step ${s.step}`
                    : s.listValues;
                return (
                  <div
                    key={s.key}
                    className="grid min-w-0 grid-cols-[minmax(0,180px)_minmax(0,1fr)_64px] items-center gap-3 border-b border-rule px-3 py-2 last:border-b-0"
                  >
                    <span className="truncate text-body text-ink" title={label}>{label}</span>
                    <span className="ui-num min-w-0 truncate text-label text-ink-2" title={`${text} ${s.unit}`.trim()}>
                      {text} <span className="text-ink-3">{s.unit}</span>
                    </span>
                    <span className="ui-num text-right text-label text-ink" title={`${s.values.length} Values`}>
                      ×{s.values.length}
                    </span>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Fixed parameters, copied from the parent file */}
        {fixedParams.length > 0 && (
          <section className="ui-card p-4">
            <h3 className="ui-heading">
              Fixed parameters <span className="ui-num font-normal text-ink-3">{fixedParams.length}</span>
            </h3>
            <p className="ui-help mt-0.5">Copied from the parent file.</p>
            <dl className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-x-6">
              {fixedParams.map((p) => {
                const label = displayLabel(p.label, p.key);
                const value = baseValues[p.key] ?? fallback(p.key);
                return (
                  <div key={p.key} className="flex min-w-0 items-baseline justify-between gap-3 border-b border-rule py-1.5">
                    <dt className="min-w-0 truncate text-label text-ink-2" title={label}>{label}</dt>
                    {value ? (
                      <dd className="ui-num shrink-0 text-label text-ink" title={`${value} ${p.unit}`.trim()}>
                        {value} <span className="text-ink-3">{p.unit}</span>
                      </dd>
                    ) : (
                      <dd className="shrink-0 text-label text-ink-3">Not set</dd>
                    )}
                  </div>
                );
              })}
            </dl>
          </section>
        )}

        {designProblem && !state.error && (
          <div className="rounded-md border border-alert/40 bg-alert/10 px-3 py-2.5" role="alert">
            <p className="text-body text-alert">{designProblem}</p>
          </div>
        )}

        {/* Client-side date problem — superseded by a real backend error below. */}
        {dateError && !state.error && (
          <div className="rounded-md border border-alert/40 bg-alert/10 px-3 py-2.5" role="alert">
            <p className="text-body text-alert">{dateError}</p>
          </div>
        )}

        {/* Error */}
        {state.error && (
          <div className="rounded-md border border-alert/40 bg-alert/10 px-3 py-2.5" role="alert">
            <p className="text-body text-alert">{state.error}</p>
          </div>
        )}
      </div>

      <WizardFooter
        onBack={() => dispatch({ type: "PREV_STEP" })}
        info={<ComboCounter total={state.totalCombinations} sizeBytes={estSize} />}
      >
        <button
          type="button"
          className={cn("ui-btn ui-btn-primary", state.isGenerating && "disabled:opacity-100")}
          disabled={!canGenerate}
          onClick={() => { void onGenerate(); }}
          title={`Generate ${state.totalCombinations} files`}
          data-tip="Creates the batch folder with one file per run. It does not calculate them. Run them afterwards from the batch explorer."
        >
          {state.isGenerating ? (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          ) : (
            <FilePlus2 className="h-4 w-4" aria-hidden="true" />
          )}
          {state.isGenerating ? "Generating…" : "Generate"}
        </button>
      </WizardFooter>
    </>
  );
}
