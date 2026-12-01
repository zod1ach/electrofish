/**
 * Polls a run while it is queued or running.
 *
 * Stops on a terminal status (`done` / `error` / `cancelled`), on unmount, on a
 * null run id — and on the two failure modes that would otherwise spin
 * forever:
 *
 * - **404** — the run was deleted underneath us (the Runs folder has a delete
 *   button). The poller stops silently; there is nothing to report.
 * - **three consecutive failures** — the backend is down or the row is
 *   unreadable. The poller stops and leaves `error` set to the last
 *   `ApiError.message`, which is already the human-readable backend detail.
 *
 * A *single* failure is a blip (a batch item can saturate the dev server for a
 * second) and is retried; the counter resets on the next success.
 *
 * The decision itself lives in `lib/runs.ts` (`pollDecision`) so the same rule
 * can be unit-tested and reused by anything else that follows a run.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { getRun, isRunActive, pollDecision } from "@/lib/runs";
import type { Run } from "@/types/runs";

/** Why the poller is no longer running. `null` while it still is. */
export type PollStop = "terminal" | "deleted" | "error";

export interface UseRunPollResult {
  run: Run | null;
  /** Last failure message. Cleared by the next successful poll. */
  error: string | null;
  /** True between the first request and the first response. */
  loading: boolean;
  /** Set once polling has stopped, so the UI can explain why. */
  stopped: PollStop | null;
  /** Force an immediate re-fetch (e.g. after the user hits Re-run). */
  refresh: () => void;
}

export function useRunPoll(
  projectId: string | null | undefined,
  runId: string | null | undefined,
  intervalMs = 1000,
): UseRunPollResult {
  const [run, setRun] = useState<Run | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [stopped, setStopped] = useState<PollStop | null>(null);
  const [nonce, setNonce] = useState(0);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The run `run` belongs to, so a switch to another run can drop it at once. */
  const heldRunId = useRef<string | null>(null);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    if (!projectId || !runId) {
      heldRunId.current = null;
      setRun(null);
      setError(null);
      setLoading(false);
      setStopped(null);
      return;
    }

    // Switching to a different run: forget the old one now rather than when the
    // new one's first response lands, or a slow backend shows the previous
    // run's plots under the new run's name. A `refresh()` of the same run keeps
    // what it has, so the output does not flash empty.
    if (heldRunId.current !== runId) {
      heldRunId.current = runId;
      setRun(null);
      setError(null);
    }

    let cancelled = false;
    let failures = 0;
    setLoading(true);
    setStopped(null);

    /** Schedules the next tick unless the effect has already been torn down. */
    const schedule = (fn: () => void) => {
      if (cancelled) return;
      timerRef.current = setTimeout(fn, intervalMs);
    };

    const tick = async () => {
      try {
        const next = await getRun(projectId, runId);
        if (cancelled) return;
        failures = 0;
        setRun(next);
        setError(null);
        setLoading(false);
        if (isRunActive(next.status)) schedule(tick);
        else setStopped("terminal");
      } catch (e) {
        if (cancelled) return;
        failures += 1;
        setLoading(false);
        const decision = pollDecision(e, failures);

        if (decision === "stop-deleted") {
          // The run is gone; whatever we last held is all there will ever be.
          setError(null);
          setStopped("deleted");
          return;
        }

        const message = e instanceof Error ? e.message : String(e);
        setError(message);
        if (decision === "stop-error") {
          setStopped("error");
          return;
        }
        // A blip: keep following the run.
        schedule(tick);
      }
    };

    void tick();

    return () => {
      cancelled = true;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [projectId, runId, intervalMs, nonce]);

  return { run, error, loading, stopped, refresh };
}
