/**
 * Which parameters a batch may vary, from the parent file's own values.
 *
 * Only numbers can be swept: the burial switch, the background field switch
 * and the DC cable configuration are not, and the frequency sweeps over its
 * two choices (50, 60 Hz) only. Parameters the parent does not use are left
 * out: geometry its configuration ignores (a return cable on a bipole), the
 * burial depth of a cable that is not buried, the cable direction of a DC
 * cable without the background field, and the water depth, which only draws
 * the form's diagram and seeds a run option.
 */

import {
  DC_CABLE_PARAMS,
  DC_CONFIG_ONLY,
  HVAC_CORE_PARAMS,
  HVAC_MAGNETIC_PARAMS,
  type ParamDef,
} from "@/lib/shared-param-defs";
import { includesEarthField, isEarthOnlyKey, LOCATION_BATCH_NEEDS_EARTH } from "@/lib/earth-field";
import type { BatchMode, CableSubType } from "@/types/project-files";

/** Cable parameters no calculation reads, so a sweep over them would change nothing. */
const NOT_SWEPT = new Set(["water_depth"]);

export function sweepableParams(
  cableType: CableSubType,
  batchMode: BatchMode,
  baseValues: Readonly<Record<string, string>>,
): ParamDef[] {
  const all =
    cableType === "hvac"
      ? batchMode === "magnetic"
        ? [...HVAC_CORE_PARAMS, ...HVAC_MAGNETIC_PARAMS]
        : [...HVAC_CORE_PARAMS]
      : // DC cable mode: only cable params (not the Earth field)
        [...DC_CABLE_PARAMS];
  const config = baseValues.cable_config || "bipole";
  const buried = baseValues.buried === "true";
  const earth = cableType !== "dc_bipole" || includesEarthField(baseValues);
  return all.filter(
    (p) =>
      p.kind !== "toggle" &&
      !p.choices?.some((c) => typeof c === "string") &&
      (!DC_CONFIG_ONLY[p.key] || DC_CONFIG_ONLY[p.key].includes(config)) &&
      (p.key !== "burial_depth" || buried) &&
      (earth || !isEarthOnlyKey(p.key)) &&
      !NOT_SWEPT.has(p.key),
  );
}

/**
 * Why a location batch cannot be made from this parent, or null when it can:
 * it looks the Earth's field up along a line, so the cable must include it.
 */
export function locationBatchProblem(
  cableType: CableSubType,
  baseValues: Readonly<Record<string, string>>,
): string | null {
  if (cableType !== "dc_bipole") return null;
  return includesEarthField(baseValues) ? null : LOCATION_BATCH_NEEDS_EARTH;
}
