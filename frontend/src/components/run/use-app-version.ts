import { useEffect, useState } from "react";
import { fetchAppVersion } from "@/lib/citation";
import type { Run } from "@/types/runs";

/**
 * The version to name with a run: the one its provenance recorded, else the
 * running app's (asked of the backend once per page), else null.
 */
export function useAppVersion(run: Pick<Run, "provenance"> | null | undefined): string | null {
  const own = run?.provenance?.app_version?.trim() || null;
  const [fetched, setFetched] = useState<string | null>(null);
  useEffect(() => {
    if (own) return;
    let live = true;
    void fetchAppVersion().then((version) => {
      if (live) setFetched(version);
    });
    return () => {
      live = false;
    };
  }, [own]);
  return own ?? fetched;
}
