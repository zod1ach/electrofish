/**
 * Wizard Step 3 (Location Mode): Map waypoints + date sweep config.
 * Reuses WMMMap in "line" mode for drawing waypoints on the map.
 */

import { useRef } from "react";
import { ArrowRight } from "lucide-react";
import { WMMMap, type LinePoint, type WMMMapHandle } from "@/components/ui/wmm-map";
import { FieldGrid, FormField } from "@/components/ui/form-shell";
import { ComboCounter, WizardFooter } from "./wizard-nav";
import { estimateSizeBytes } from "@/lib/sweep-utils";
import { BATCH_CAP, AVG_FILE_SIZES } from "@/lib/shared-param-defs";
import type { WizardState, WizardAction } from "./batch-wizard-reducer";
import {
  countDates,
  parseDDMMYYYY,
  validateDateSweep,
  wmmWindowHint,
} from "./batch-wizard-reducer";

interface Props {
  state: WizardState;
  dispatch: React.Dispatch<WizardAction>;
}

const DATE_MODES = [
  { id: "single", label: "Single date", tip: "Uses one date for every point, so the batch has one run per point." },
  { id: "daily", label: "Daily", tip: "Runs every day from a start date to an end date, both included, at every point." },
  { id: "monthly", label: "Monthly", tip: "Runs once a month for a number of months from the start date, at every point." },
] as const;

export function BatchWizardStepLocation({ state, dispatch }: Props) {
  const mapRef = useRef<WMMMapHandle>(null);
  const loc = state.location;

  const numDates = countDates(loc);
  const total = state.totalCombinations;

  /* Dates are checked here so a typo is caught while the field is still on
   * screen. The backend remains the authority — `createBatch` fails with the
   * full sentence and the review step renders `ApiError.message` verbatim. */
  const dateError = validateDateSweep(loc);
  const startBad = loc.startDate.trim() !== "" && !parseDDMMYYYY(loc.startDate);
  const endBad =
    loc.dateSweepMode === "daily" &&
    loc.endDate.trim() !== "" &&
    !parseDDMMYYYY(loc.endDate);
  const estSize = estimateSizeBytes(total, AVG_FILE_SIZES.dc_location ?? 12_000);

  const canAdvance = total > 0 && total <= BATCH_CAP.MAX && !dateError;

  /* Zero-state hint, matching the sweeps step. A location batch is
   * `numPoints x numDates` and any factor being zero makes the whole batch
   * empty, so name the factor that is missing instead of leaving the counter
   * reading "0 files" beside a silently disabled Next button. */
  const zeroReason =
    loc.waypoints.length < 2
      ? "Draw a line with at least two points"
      : loc.numPoints < 1
        ? "Set at least one sample point"
        : numDates < 1
          ? "Set a valid date"
          : null;

  return (
    <>
      <div className="flex flex-col gap-4">
        <section className="ui-card p-4">
          <h3 className="ui-heading">Route</h3>
          <p className="ui-help mt-0.5 max-w-[64ch]">
            Click the map to draw the transect. The cable model is evaluated at evenly spaced points along it.
          </p>
          <WMMMap
            ref={mapRef}
            mode="line"
            disabled={false}
            onLineChange={(pts: LinePoint[]) => {
              dispatch({
                type: "SET_WAYPOINTS",
                waypoints: pts.map((p) => ({ lat: p.lat, lng: p.lng })),
              });
            }}
            onClear={() => {
              dispatch({ type: "SET_WAYPOINTS", waypoints: [] });
            }}
            className="mt-3 h-[300px] w-full"
          />
          <p
            className="mt-2 text-meta text-ink-3"
            data-tip="Corners of the line drawn on the map. The sample points are spread evenly along the whole line."
          >
            <span className="ui-num text-ink-2">{loc.waypoints.length}</span> waypoint
            {loc.waypoints.length !== 1 ? "s" : ""}
          </p>

          <FieldGrid className="mt-3">
            <div
              className="min-w-0"
              data-tip="How many evenly spaced points along the line to evaluate. Each point is one run for every date."
            >
              <FormField
                id="batch-num-points"
                label="Sample points"
                description="Points interpolated along the line, from 1 to 500"
                value={String(loc.numPoints)}
                onChange={(v) => dispatch({ type: "SET_NUM_POINTS", numPoints: parseInt(v) || 1 })}
                inputMode="numeric"
                hint="Up to 500 points along the line"
              />
            </div>
          </FieldGrid>
        </section>

        <section className="ui-card p-4">
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="ui-heading">Dates</h3>
              <p className="ui-help mt-0.5">The WMM field changes over time; each date is one more run per point.</p>
            </div>
            <div className="ui-segmented" role="group" aria-label="Date sweep">
              {DATE_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className="ui-segment"
                  aria-pressed={loc.dateSweepMode === m.id}
                  data-tip={m.tip}
                  onClick={() => dispatch({ type: "SET_DATE_SWEEP_MODE", mode: m.id })}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <FieldGrid className="mt-3">
            <div
              className="min-w-0"
              data-tip={
                loc.dateSweepMode === "single"
                  ? "The date the Earth field is looked up for, as DD/MM/YYYY. It must fall inside the WMM's valid years."
                  : "The first date of the sweep, as DD/MM/YYYY. It must fall inside the WMM's valid years."
              }
            >
              <FormField
                id="batch-start-date"
                label={loc.dateSweepMode === "single" ? "Date" : "Start date"}
                value={loc.startDate}
                onChange={(date) => dispatch({ type: "SET_START_DATE", date })}
                placeholder="DD/MM/YYYY"
                inputMode="text"
                error={startBad ? "Use DD/MM/YYYY" : null}
              />
            </div>
            {loc.dateSweepMode === "daily" && (
              <div className="min-w-0" data-tip="The last date of the daily sweep, as DD/MM/YYYY. It is included.">
                <FormField
                  id="batch-end-date"
                  label="End date"
                  value={loc.endDate}
                  onChange={(date) => dispatch({ type: "SET_END_DATE", date })}
                  placeholder="DD/MM/YYYY"
                  inputMode="text"
                  error={endBad ? "Use DD/MM/YYYY" : null}
                />
              </div>
            )}
            {loc.dateSweepMode === "monthly" && (
              <div className="min-w-0" data-tip="How many monthly dates to run, the first being the start date.">
                <FormField
                  id="batch-months"
                  label="Months"
                  description="Number of monthly dates, starting from the start date"
                  value={String(loc.numMonths)}
                  onChange={(v) => dispatch({ type: "SET_NUM_MONTHS", months: parseInt(v) || 1 })}
                  inputMode="numeric"
                />
              </div>
            )}
          </FieldGrid>

          {/* Date feedback — the window hint is always visible, the error only
            * once something is actually wrong. Both use the backend's wording. */}
          {dateError ? (
            <p className="mt-3 max-w-[72ch] text-meta text-alert" role="alert">
              {dateError}
            </p>
          ) : (
            <p className="ui-help mt-3">
              {wmmWindowHint()}. <span className="ui-num text-ink-2">{numDates}</span> date
              {numDates === 1 ? "" : "s"} in this sweep.
            </p>
          )}
        </section>
      </div>

      <WizardFooter
        onBack={() => dispatch({ type: "PREV_STEP" })}
        info={<ComboCounter total={total} sizeBytes={estSize} zeroReason={zeroReason} />}
      >
        <button
          type="button"
          className="ui-btn ui-btn-primary"
          disabled={!canAdvance}
          onClick={() => dispatch({ type: "NEXT_STEP" })}
          data-tip="Goes on to review the batch. Needs a line of at least two points and valid dates."
        >
          Next
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>
      </WizardFooter>
    </>
  );
}
