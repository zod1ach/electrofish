import { useSyncExternalStore } from "react";
import { getUnitPrefs, subscribeUnitPrefs, type UnitPrefs } from "@/lib/unit-prefs";

/**
 * The viewer's unit preferences (`lib/unit-prefs.ts`). A component that
 * shows field values calls this so it redraws when they change.
 */
export function useUnitPrefs(): UnitPrefs {
  return useSyncExternalStore(subscribeUnitPrefs, getUnitPrefs, getUnitPrefs);
}
