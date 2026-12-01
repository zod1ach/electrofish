/**
 * The background geomagnetic field switch of a DC cable file (`include_earth`).
 *
 * On, the cable's field is added to the Earth's field at a location, which
 * gives the perturbation, compass deviation and anomaly outputs. Off, only the
 * cable's own field is computed: the location, the Earth field and the cable
 * direction are then not used, so the form hides them (keeping their values)
 * and nothing that compares the two fields is shown.
 *
 * A file saved before the switch existed has no key and includes the field,
 * as every file did then. A new file follows the project's mode: off in
 * Basic, on in Advanced. Mirrors `param_defs.include_earth` in the backend.
 */

import { ALL_DC_PARAMS } from "@/lib/shared-param-defs";
import type { UiMode } from "@/lib/project-mode";

export const EARTH_FIELD_KEY = "include_earth";

/** What an analysis or a batch says when it needs the field and the file has it off. */
export const EARTH_FIELD_REQUIRED =
  "This cable file does not include the background geomagnetic field. Switch it on in the cable file to run this analysis.";

/** Why a location batch cannot be made from a cable without the field. */
export const LOCATION_BATCH_NEEDS_EARTH =
  "A location transect looks the Earth's field up along a line, and this cable file does not include the background geomagnetic field. Switch it on in the cable file to use it.";

/** Said once on a run's Results tab and in its report. */
export const EARTH_FIELD_NOT_INCLUDED =
  "The background geomagnetic field was not included: these results are the cable's own field only.";

/**
 * DC cable parameters that only matter with the field included: the Earth
 * field, its date, and the cable direction, which is only used to turn the
 * Earth's field into the cable's frame.
 */
export const EARTH_ONLY_PARAM_KEYS: readonly string[] = [
  "cable_angle",
  "cable_slope",
  "B_earth_X",
  "B_earth_Y",
  "B_earth_Z",
  "wmm_date",
];

/** The map pin of a DC file, which is only where its Earth field was looked up. */
export const LOCATION_KEYS: readonly string[] = ["lat", "lng"];

/** True for a key a DC file without the field does not use. */
export function isEarthOnlyKey(key: string): boolean {
  return EARTH_ONLY_PARAM_KEYS.includes(key) || LOCATION_KEYS.includes(key);
}

/**
 * Whether a DC cable's stored parameters include the background field.
 * Missing or blank: yes. Only "false" (or "0", "no", "off") turns it off.
 */
export function includesEarthField(params: Readonly<Record<string, unknown>> | null | undefined): boolean {
  const raw = params?.[EARTH_FIELD_KEY];
  if (typeof raw === "boolean") return raw;
  if (raw === undefined || raw === null) return true;
  const text = String(raw).trim().toLowerCase();
  if (!text) return true;
  return !["false", "0", "no", "off"].includes(text);
}

/**
 * The values a brand-new DC cable file starts from: the table's defaults, with
 * the background field off in a Basic project and on in an Advanced one.
 */
export function dcNewFileValues(mode: UiMode): Record<string, string> {
  const values: Record<string, string> = {};
  for (const p of ALL_DC_PARAMS) values[p.key] = String(p.default);
  values[EARTH_FIELD_KEY] = mode === "basic" ? "false" : "true";
  return values;
}

/** True when a run's results say the background field was left out. */
export function earthFieldLeftOut(results: Readonly<Record<string, unknown>> | null | undefined): boolean {
  return results?.earth_field_included === false;
}
