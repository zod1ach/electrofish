/**
 * Derived-view state for one plot gallery.
 *
 * The hook owns the *recipes*, never the computed plots — those are recomputed
 * from the run's stored plots by `lib/plot-ops.ts` on every render, which is
 * what makes a reload cheap (nothing but a small JSON array is persisted).
 *
 * Two modes:
 * - `persist` (a stored single run): recipes are written back to
 *   `runs.views` through `PATCH /runs/{id}/views`, debounced by 400 ms so a
 *   burst of adds/removes costs one request.
 * - session-only (a batch per-item gallery, whose plots are computed on
 *   demand and never stored): recipes live for as long as the item is open.
 *
 * Compare recipes point at other runs by id. The hook resolves those lazily
 * through the module-level cache in `lib/runs.ts`, recording `null` for a run
 * that no longer exists so the card can show "Run no longer available".
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { replaceView } from "@/lib/derived-views";
import { cachedRunViews, getRunCached, patchRunViews } from "@/lib/runs";
import { MAX_VIEWS, type ViewRecipe } from "@/types/views";
import type { Run } from "@/types/runs";

/** Debounce for the views PATCH. */
const SAVE_DEBOUNCE_MS = 400;

/**
 * Latest recipes this page *intends* a run to have, by run id.
 *
 * `cachedRunViews` in `lib/runs.ts` is only filled when a PATCH comes back, so
 * a gallery torn down mid-debounce — add a Slice card, switch to Results —
 * could remount before the write landed and read the stale `run.views` it was
 * fetched with, then persist that and silently drop the new card. This map is
 * written synchronously on every mutation, so a remount always sees the truth
 * whatever the request is doing.
 */
const intendedViews = new Map<string, ViewRecipe[]>();

/** A save that was scheduled but has not been sent yet. */
interface PendingSave {
  projectId: string;
  runId: string;
  views: ViewRecipe[];
}

/** Run ids referenced by the compare recipes in `views`. */
function comparedRunIds(views: ViewRecipe[]): string[] {
  const ids = new Set<string>();
  for (const view of views) {
    if (view.kind === "compare-lines") for (const id of view.others) ids.add(id);
    else if (view.kind === "compare-diff" || view.kind === "compare-side") ids.add(view.other);
  }
  return Array.from(ids);
}

export interface UseRunViewsOptions {
  projectId: string;
  run: Run | null;
  /**
   * Write recipes back to the run. False for batch per-item galleries, whose
   * plots are not stored, so a recipe would have nothing to recompute from.
   */
  persist: boolean;
  /** Extra identity for session-only galleries: changing it clears the views. */
  resetKey?: string | null;
}

export interface UseRunViewsResult {
  views: ViewRecipe[];
  /** Resolved compare targets; `null` means the run has gone. */
  otherRuns: Record<string, Run | null>;
  add: (recipe: ViewRecipe) => void;
  /** Replace the recipe `id` with `recipe`, in its place (an edited view). */
  update: (id: string, recipe: ViewRecipe) => void;
  remove: (id: string) => void;
  clear: () => void;
  /** True while a PATCH is in flight. */
  saving: boolean;
  saveError: string | null;
  /** True once the 50-recipe cap is reached. */
  atLimit: boolean;
}

export function useRunViews({
  projectId,
  run,
  persist,
  resetKey = null,
}: UseRunViewsOptions): UseRunViewsResult {
  const runId = run?.id ?? null;
  const [views, setViews] = useState<ViewRecipe[]>([]);
  const [otherRuns, setOtherRuns] = useState<Record<string, Run | null>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  /* Recipes loaded from the server must not be echoed straight back. */
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Set while a debounced save is waiting; read by the unmount flush. */
  const pending = useRef<PendingSave | null>(null);

  /* Stored recipes, re-read whenever the gallery identity changes. */
  const storedViews = persist ? (run?.views ?? null) : null;
  const storedKey = storedViews ? JSON.stringify(storedViews) : "";

  useEffect(() => {
    dirty.current = false;
    setSaveError(null);
    // A remount (tab switch) must not resurrect the `views` the run object was
    // fetched with — what this page last *asked for* wins, whether or not
    // its PATCH has come back yet.
    const saved = persist && runId ? (intendedViews.get(runId) ?? cachedRunViews(runId)) : null;
    setViews(saved ?? (persist && storedViews ? storedViews : []));
    // `storedKey` (not the array identity) keeps this to one reset per load:
    // the run object is replaced on every poll tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runId, resetKey, persist, storedKey]);

  /* ── Persistence ── */

  /* Record the intent synchronously with the commit, so a remount before the
     PATCH resolves still reads the recipes the user just created. */
  useEffect(() => {
    if (!persist || !runId || !dirty.current) return;
    if (intendedViews.size > 24 && !intendedViews.has(runId)) {
      const oldest = intendedViews.keys().next().value;
      if (oldest !== undefined) intendedViews.delete(oldest);
    }
    intendedViews.set(runId, views);
  }, [views, persist, runId]);

  useEffect(() => {
    if (!persist || !runId || !dirty.current) return;
    const snapshot = views;
    if (timer.current) clearTimeout(timer.current);
    pending.current = { projectId, runId, views: snapshot };
    timer.current = setTimeout(() => {
      timer.current = null;
      pending.current = null;
      setSaving(true);
      patchRunViews(projectId, runId, snapshot)
        .then(() => setSaveError(null))
        .catch((e: unknown) => setSaveError(e instanceof Error ? e.message : String(e)))
        .finally(() => setSaving(false));
    }, SAVE_DEBOUNCE_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [views, persist, projectId, runId]);

  /**
   * Flush a pending save when the gallery is torn down mid-debounce.
   *
   * `run-output.tsx` unmounts the whole Plots tab on a tab switch, so a card
   * added in the 400 ms before leaving would otherwise die with the timer. Firing the
   * PATCH here is safe after unmount: nothing in this hook touches state
   * afterwards, and `intendedViews` already carries the recipes for a remount.
   */
  useEffect(
    () => () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      const queued = pending.current;
      pending.current = null;
      if (!queued) return;
      void patchRunViews(queued.projectId, queued.runId, queued.views).catch(() => {
        /* The gallery is gone; `intendedViews` keeps this page consistent. */
      });
    },
    [],
  );

  /* ── Compare targets ── */

  const needed = useMemo(() => comparedRunIds(views), [views]);
  const neededKey = needed.join(",");

  useEffect(() => {
    let cancelled = false;
    const missing = needed.filter((id) => !(id in otherRuns));
    if (missing.length === 0) return;
    void Promise.all(
      missing.map(async (id) => {
        try {
          const other = await getRunCached(projectId, id);
          return [id, other] as const;
        } catch {
          // 404 (deleted) or any other failure: the card says so and offers Remove.
          return [id, null] as const;
        }
      }),
    ).then((pairs) => {
      if (cancelled) return;
      setOtherRuns((prev) => {
        const next = { ...prev };
        for (const [id, value] of pairs) next[id] = value;
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
    // `otherRuns` is read but deliberately not tracked: adding it would re-run
    // this effect on every resolution and loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [neededKey, projectId]);

  /* ── Mutations ── */

  const add = useCallback((recipe: ViewRecipe) => {
    dirty.current = true;
    setViews((prev) => (prev.length >= MAX_VIEWS ? prev : [...prev, recipe]));
  }, []);

  const update = useCallback((id: string, recipe: ViewRecipe) => {
    dirty.current = true;
    setViews((prev) => replaceView(prev, id, recipe));
  }, []);

  const remove = useCallback((id: string) => {
    dirty.current = true;
    setViews((prev) => prev.filter((view) => view.id !== id));
  }, []);

  const clear = useCallback(() => {
    dirty.current = true;
    setViews([]);
  }, []);

  return {
    views,
    otherRuns,
    add,
    update,
    remove,
    clear,
    saving,
    saveError,
    atLimit: views.length >= MAX_VIEWS,
  };
}
