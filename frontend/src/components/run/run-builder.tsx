/**
 * Run Builder — a guided form for setting up, running and reviewing analyses.
 *
 * Layout: one "Set up a run" card — Input · Analysis ·
 * Options as three columns when the builder itself is ≥ 1100 px wide, stacked
 * below that — with the run name / notes and the run bar as its footer. Review
 * mode collapses the card to one summary line with Edit as new and Re-run. The
 * tabbed output follows across the full width. One scroll, nothing hidden
 * behind a gesture.
 *
 * Lifecycle: RUN builds a `RunCreateInput` from the reducer state, POSTs it,
 * then `useRunPoll` follows the run to a terminal state while every transition
 * is written to the client-side log.
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { Columns2, Pencil, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import { useRunBuilder, buildCreateInput } from "@/hooks/use-run-builder";
import { useRunPoll } from "@/hooks/use-run-poll";
import {
  cancelRun,
  createRun,
  getRunItems,
  isRunActive,
  isRunTerminal,
  patchRun,
} from "@/lib/runs";
import {
  buildBatchSnapshot,
  buildFileSnapshot,
  inputLabel as refInputLabel,
  type RunInputRef,
} from "@/lib/run-snapshot";
import { RunInputSection } from "@/components/run/run-input-section";
import { RunAnalysisSection } from "@/components/run/run-analysis-section";
import { RunOptionsSection } from "@/components/run/run-options-section";
import { RunBar, RunDetails, formatDuration, NOTES_MAX } from "@/components/run/run-bar";
import { AboutModelPanel } from "@/components/run/run-about-model";
import { useNodeWidth } from "@/components/run/run-section";
import { RunOutput } from "@/components/run/run-output";
import { RunCompareRuns } from "@/components/run/run-compare-runs";
import type { AnalysisDef } from "@/lib/analyses";
import { useAdvanced } from "@/lib/project-mode";
import type { BatchFolder, ProjectFile } from "@/types/project-files";
import type {
  AnalysisId,
  LogEntry,
  LogLevel,
  Run,
  RunItem,
  RunPatchInput,
  RunSummary,
} from "@/types/runs";

/** Separator for the value-keyed run-name list (names never contain it). */
const NAME_SEPARATOR = "␟";

/** Debounce for the rename / notes PATCH. Matches the views debounce. */
const META_DEBOUNCE_MS = 400;

/** Backend cap on a run name; a longer one is a 400. */
const NAME_MAX = 200;

/**
 * Minimum gap between two reads of a batch's item list while it is running.
 *
 * A batch item takes about a second on the standard mesh and several seconds on
 * the finer ones, so three seconds is about one item's execution: the table still updates before the next row could finish,
 * and a 500-run batch drops from ~500 full-list reads to a few dozen.
 */
const ITEMS_POLL_MS = 3000;

/**
 * Honest duration estimate.
 *
 * The median — not the mean — of what comparable runs on *this* machine
 * actually took: one cold-start outlier should not move the number the user is
 * told to expect. "Comparable" means the same endpoint and the same mesh (or
 * grid size, for older runs), the two things that dominate the cost; anything else is not claimed.
 */
export function medianDuration(
  runs: RunSummary[],
  endpoint: string | null,
  resolution: string,
): number | null {
  const durations = runs
    .filter(
      (row) =>
        row.status === "done" &&
        row.input_kind !== "batch" &&
        typeof row.duration_ms === "number" &&
        row.duration_ms > 0 &&
        (endpoint === null || row.endpoint === endpoint) &&
        resolutionKey(row.options) === resolution,
    )
    .map((row) => row.duration_ms as number)
    .sort((a, b) => a - b);

  if (durations.length === 0) return null;
  const mid = Math.floor(durations.length / 2);
  return durations.length % 2 === 1
    ? durations[mid]
    : Math.round((durations[mid - 1] + durations[mid]) / 2);
}

export interface RunBuilderProps {
  projectId: string;
  files: ProjectFile[];
  batchFolders: BatchFolder[];
  /** Existing runs of this project — used only to number auto-generated names. */
  existingRuns?: RunSummary[];
  /** Opens the builder with an input (and optional batch subset) preselected. */
  preset?: { input: RunInputRef; subsetFileIds?: string[] } | null;
  /** Opens the builder in review mode on a stored run. */
  reviewRun?: Run | null;
  getFileData: (projectId: string, fileId: string) => Promise<Record<string, unknown> | null>;
  /** Fired when a run is created and again when it reaches a terminal state. */
  onRunCreated?: (run: Run) => void;
  /** Opens the source file in its own form. */
  onEditFile?: (file: ProjectFile) => void;
  /** Opens a run created from the output (the route explorer's cross-sections). */
  onOpenRun?: (run: Run) => void;
}

export function RunBuilder({
  projectId,
  files,
  batchFolders,
  existingRuns = [],
  preset = null,
  reviewRun = null,
  getFileData,
  onRunCreated,
  onEditFile,
  onOpenRun,
}: RunBuilderProps) {
  const builder = useRunBuilder();
  const {
    state,
    analysis,
    availableAnalyses,
    canRun,
    firstProblem,
    setInput,
    setSecondary,
    setAnalysis,
    setOption,
    setName,
    setSubset,
    setExistingRunNames,
    loadReview,
    editAsNew,
  } = builder;

  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  /**
   * The run the *form* belongs to — the one the run bar reports on. Null after
   * Edit as new or a new preset: the output below still shows the previous run,
   * but the bar should read "Ready", not "Finished in 8.2 s".
   */
  const [formRunId, setFormRunId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [items, setItems] = useState<RunItem[]>([]);
  /* Notes and the rename PATCH; the comparison overlay. */
  const [notes, setNotes] = useState("");
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [comparing, setComparing] = useState(false);

  const append = useCallback((message: string, level: LogLevel = "info") => {
    setLog((prev) => [...prev, { at: new Date().toISOString(), level, message }]);
  }, []);

  /* ── Existing run names feed the auto-naming ── */
  // Keyed by value, not by array identity: the parent re-creates the list on
  // every render, and dispatching on identity alone would loop.
  const runNamesKey = existingRuns.map((r) => r.name).join(NAME_SEPARATOR);
  useEffect(() => {
    setExistingRunNames(runNamesKey ? runNamesKey.split(NAME_SEPARATOR) : []);
  }, [runNamesKey, setExistingRunNames]);

  /* ── Preset (tree / batch explorer) ── */
  /**
   * Keyed on object identity, not on the input id: the workspace builds a
   * fresh preset object every time an entry point is used, so re-running the
   * same file (or re-opening the same run below) applies again, while an
   * ordinary re-render does not.
   */
  const appliedPreset = useRef<RunBuilderProps["preset"]>(null);

  useEffect(() => {
    if (!preset || appliedPreset.current === preset) return;
    appliedPreset.current = preset;
    // A new input means the previous run's output no longer belongs here.
    setActiveRunId(null);
    setFormRunId(null);
    setItems([]);
    setLog([]);
    setNotes("");
    notesTarget.current = null;
    setMetaError(null);
    setStopping(false);
    lastStatus.current = null;

    const apply = async () => {
      if (preset.input.kind === "batch") {
        setInput(
          preset.input,
          buildBatchSnapshot(preset.input.folder, preset.input.parentFile),
        );
        setSubset(preset.subsetFileIds ?? null);
        return;
      }
      try {
        const data = await getFileData(projectId, preset.input.file.id);
        setInput(preset.input, buildFileSnapshot(preset.input.file, data));
      } catch {
        setInput(preset.input, buildFileSnapshot(preset.input.file, null));
      }
    };
    void apply();
  }, [preset, getFileData, projectId, setInput, setSubset]);

  /* ── Review mode ── */
  /**
   * Resolve the live file / batch folder a stored run pointed at, so review
   * mode has the Input dropdown filled and EDIT AS NEW yields a workable form.
   * Null when the source has since been deleted — the stored snapshot still
   * drives the read-only view.
   */
  const reviewInput = useMemo<RunInputRef | null>(() => {
    if (!reviewRun) return null;
    if (reviewRun.input_kind === "batch") {
      const folder = batchFolders.find((b) => b.id === reviewRun.input_id);
      if (!folder) return null;
      const parentFile = files.find((f) => f.id === folder.parent_file_id);
      return parentFile ? { kind: "batch", folder, parentFile } : null;
    }
    const file = files.find((f) => f.id === reviewRun.input_id);
    return file ? { kind: "file", file } : null;
  }, [reviewRun, files, batchFolders]);

  // Identity again, so re-opening the same run after EDIT AS NEW works.
  const loadedReview = useRef<Run | null>(null);
  useEffect(() => {
    if (!reviewRun || loadedReview.current === reviewRun) return;
    loadedReview.current = reviewRun;
    loadReview(reviewRun, reviewInput);
    setActiveRunId(reviewRun.id);
    setFormRunId(reviewRun.id);
    setStartedAt(null);
    setNotes(reviewRun.notes ?? "");
    notesTarget.current = reviewRun.id;
    setMetaError(null);
    setStopping(reviewRun.cancel_requested === true && !isRunTerminal(reviewRun.status));
    // The status logger must treat this run as a first sighting; carrying the
    // previous run's status over would log a spurious "Run failed" line (and
    // re-announce the run to the workspace) when a stored failed run opens.
    lastStatus.current = null;
    // The Log is rebuilt from `run.events`, so no synthetic line is needed
    // here — the client simply has no commentary of its own to add.
    setLog([]);
  }, [reviewRun, reviewInput, loadReview]);

  /* ── Polling ── */
  const { run, error: pollError } = useRunPoll(projectId, activeRunId);

  /* Log status transitions. */
  const lastStatus = useRef<string | null>(null);
  useEffect(() => {
    if (!run) return;
    if (lastStatus.current === run.status) return;
    const previous = lastStatus.current;
    lastStatus.current = run.status;
    if (previous === null) return; // first sighting of a stored run

    if (run.status === "running") {
      append(
        run.input_kind === "batch"
          ? `Execution started — ${run.progress_total} runs queued`
          : `Execution started — ${run.endpoint ?? "computing"}`,
      );
    } else if (run.status === "done") {
      append(
        `Completed in ${formatDuration(run.duration_ms ?? 0)}${
          run.endpoint ? ` (${run.endpoint})` : ""
        }`,
      );
      setStartedAt(null);
      onRunCreated?.(run);
    } else if (run.status === "error") {
      append(`Run failed: ${run.error_message ?? "Unknown error"}`, "error");
      setStartedAt(null);
      onRunCreated?.(run);
    } else if (run.status === "cancelled") {
      append(
        run.progress_done > 0
          ? `Stopped — ${run.progress_done} of ${run.progress_total} runs were kept`
          : "Stopped before any result was produced",
        "warn",
      );
      setStartedAt(null);
      onRunCreated?.(run);
    }
  }, [run, append, onRunCreated]);

  /* The Stop button stays in its "Stopping…" state until the run really is. */
  useEffect(() => {
    if (run && isRunTerminal(run.status)) setStopping(false);
  }, [run?.status, run]);

  /* Log batch progress as items finish. */
  const lastProgress = useRef<number>(-1);
  useEffect(() => {
    if (!run || run.input_kind !== "batch") return;
    if (run.progress_done === lastProgress.current) return;
    lastProgress.current = run.progress_done;
    if (run.progress_done > 0) {
      append(`Progress ${run.progress_done}/${run.progress_total}`);
    }
  }, [run?.progress_done, run?.progress_total, run?.input_kind, run, append]);

  useEffect(() => {
    if (pollError) append(`Polling error: ${pollError}`, "warn");
  }, [pollError, append]);

  /* ── Batch items ──
   *
   * The run row polls once a second and `progress_done` moves as each item
   * finishes. The item list is the expensive read — one row per generated file,
   * so a 500-run batch is 500 rows — and refetching it on every tick would mean
   * 500 full-list reads over the life of that batch.
   *
   * So it is throttled: a leading fetch, then at most one fetch per
   * ITEMS_POLL_MS while the run is active, with the last progress change always
   * followed by a trailing fetch (the timer is rescheduled, never dropped), and
   * an immediate fetch the moment the run reaches a terminal state so the final
   * table is exact rather than up-to-three-seconds stale.
   *
   * Progress itself still comes from the run row every second, so the bar and
   * the log stay honest; only the per-item table lags, and only while running. */
  const loggedItems = useRef<Set<number>>(new Set());
  const runKind = run?.input_kind;
  const progressDone = run?.progress_done ?? 0;
  const runStatus = run?.status;
  /** Timestamp of the last item fetch, tagged with the run it belongs to. */
  const itemsFetch = useRef<{ runId: string | null; at: number }>({ runId: null, at: 0 });

  useEffect(() => {
    if (runKind !== "batch" || !activeRunId) return;
    let cancelled = false;

    const fetchItems = () => {
      itemsFetch.current = { runId: activeRunId, at: Date.now() };
      getRunItems(projectId, activeRunId)
        .then((next) => {
          if (cancelled) return;
          setItems(next);
          for (const item of next) {
            if (item.status !== "error" || loggedItems.current.has(item.id)) continue;
            loggedItems.current.add(item.id);
            append(
              `Run ${item.run_number ?? "?"} failed: ${item.error_message ?? "error"}`,
              "error",
            );
          }
        })
        .catch(() => {
          /* items are optional detail; polling keeps the main status accurate */
        });
    };

    // A terminal run never changes again: read it once, now.
    if (runStatus && isRunTerminal(runStatus)) {
      fetchItems();
      return () => {
        cancelled = true;
      };
    }

    // A different run starts its own throttle window.
    const waited =
      itemsFetch.current.runId === activeRunId ? Date.now() - itemsFetch.current.at : Infinity;
    if (waited >= ITEMS_POLL_MS) {
      fetchItems();
      return () => {
        cancelled = true;
      };
    }

    const timer = setTimeout(fetchItems, ITEMS_POLL_MS - waited);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [projectId, activeRunId, runKind, progressDone, runStatus, append]);

  useEffect(() => {
    if (run?.input_kind !== "batch") setItems([]);
  }, [run?.input_kind, run?.id]);

  /* ── Run ── */
  const handleRun = useCallback(async () => {
    const body = buildCreateInput(state);
    if (!body) return;
    setSubmitting(true);
    setItems([]);
    loggedItems.current = new Set();
    lastProgress.current = -1;
    lastStatus.current = null;
    setLog([]);
    const payloadKb = Math.round(JSON.stringify(body).length / 102.4) / 10;
    append(`Run created: "${body.name}" (${body.analysis})`);
    append(
      `POST /api/local-projects/${projectId}/runs (${payloadKb} KB${
        body.file_ids ? `, subset of ${body.file_ids.length}` : ""
      })`,
    );
    try {
      const created = await createRun(projectId, body);
      lastStatus.current = created.status;
      setActiveRunId(created.id);
      setFormRunId(created.id);
      notesTarget.current = created.id;
      setStartedAt(Date.now());
      append(`Accepted as ${created.id.slice(0, 8)} — polling every 1s`);
      onRunCreated?.(created);
      // Notes typed before the run existed belong to it.
      const typed = notes.trim();
      if (typed) void sendMeta(created.id, { notes: typed });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      append(`Could not start the run: ${message}`, "error");
    } finally {
      setSubmitting(false);
    }
    // `sendMeta` is declared below and deliberately left out of the deps: a
    // deps array is evaluated during render, when that binding is still in its
    // temporal dead zone. The closure reads it only on a click, by which point
    // the declaration has run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, projectId, append, onRunCreated, notes]);

  /* ── Rename and notes ──
   *
   * Both fields PATCH the run, debounced by 400 ms and merged into one request
   * when they are edited together. A blank or over-long name is simply not
   * sent: the backend would answer 400 and the user is mid-typing, not wrong.
   */
  const metaTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingMeta = useRef<{ runId: string; body: RunPatchInput } | null>(null);
  /**
   * The run the notes box is bound to.
   *
   * EDIT AS NEW leaves the finished run's output on screen while the form
   * becomes editable, so `activeRunId` alone is not enough: typing notes then
   * would silently overwrite the *reviewed* run's notes. Null means "not
   * attached to anything yet", and `handleRun` saves what was typed against
   * the row it creates.
   */
  const notesTarget = useRef<string | null>(null);

  const sendMeta = useCallback(
    async (runId: string, body: RunPatchInput) => {
      setSavingMeta(true);
      setMetaError(null);
      try {
        const updated = await patchRun(projectId, runId, body);
        // Keep the workspace's Runs folder in step with the new name/notes.
        if (run && run.id === runId) {
          onRunCreated?.({ ...run, name: updated.name, notes: updated.notes ?? null });
        }
      } catch (e) {
        setMetaError(e instanceof Error ? e.message : String(e));
      } finally {
        setSavingMeta(false);
      }
    },
    [projectId, run, onRunCreated],
  );

  const queueMeta = useCallback(
    (body: RunPatchInput) => {
      if (!activeRunId) return;
      const runId = activeRunId;
      const previous =
        pendingMeta.current?.runId === runId ? pendingMeta.current.body : {};
      pendingMeta.current = { runId, body: { ...previous, ...body } };
      if (metaTimer.current) clearTimeout(metaTimer.current);
      metaTimer.current = setTimeout(() => {
        const queued = pendingMeta.current;
        metaTimer.current = null;
        pendingMeta.current = null;
        if (queued) void sendMeta(queued.runId, queued.body);
      }, META_DEBOUNCE_MS);
    },
    [activeRunId, sendMeta],
  );

  /* Leaving the builder mid-debounce must not lose what was typed. */
  useEffect(
    () => () => {
      if (metaTimer.current) {
        clearTimeout(metaTimer.current);
        metaTimer.current = null;
      }
      const queued = pendingMeta.current;
      pendingMeta.current = null;
      if (queued) {
        void patchRun(projectId, queued.runId, queued.body).catch(() => {
          /* The builder is gone; nothing left to tell. */
        });
      }
    },
    [projectId],
  );

  const handleNameChange = useCallback(
    (next: string) => {
      setName(next);
      // In edit mode the name is part of the create payload, not a PATCH.
      if (state.mode !== "review" || !activeRunId) return;
      const trimmed = next.trim();
      if (!trimmed || trimmed.length > NAME_MAX) return;
      queueMeta({ name: trimmed });
    },
    [setName, state.mode, activeRunId, queueMeta],
  );

  const handleNotesChange = useCallback(
    (next: string) => {
      const clipped = next.slice(0, NOTES_MAX);
      setNotes(clipped);
      // Before the run exists there is nothing to attach them to; `handleRun`
      // saves whatever was typed as soon as the row comes back.
      if (!activeRunId || notesTarget.current !== activeRunId) return;
      queueMeta({ notes: clipped });
    },
    [activeRunId, queueMeta],
  );

  /** EDIT AS NEW starts a fresh run, so it starts with fresh notes. */
  const handleEditAsNew = useCallback(() => {
    editAsNew();
    setFormRunId(null);
    notesTarget.current = null;
    setNotes("");
    setMetaError(null);
  }, [editAsNew]);

  /* ── Stop ── */
  const handleStop = useCallback(async () => {
    if (!activeRunId) return;
    setStopping(true);
    try {
      const response = await cancelRun(projectId, activeRunId);
      // A run that had already finished is not a failure: the backend says so
      // in `message`, and that is what belongs in the log.
      append(response.message, response.cancel_requested ? "warn" : "info");
      if (!response.cancel_requested) setStopping(false);
    } catch (e) {
      append(
        `Could not stop the run: ${e instanceof Error ? e.message : String(e)}`,
        "error",
      );
      setStopping(false);
    }
  }, [activeRunId, projectId, append]);

  /* ── Honest duration estimate ── */
  const gridKey = resolutionKey((run?.options ?? state.options) as Record<string, unknown> | null);
  // Until the backend reports the endpoint, the chosen analysis's own one is
  // the honest guess: an HVAC median says nothing about a DC run.
  const estimateEndpoint = run?.endpoint ?? analysis?.endpointLabel ?? null;
  const estimateMs = useMemo(
    () => medianDuration(existingRuns, estimateEndpoint, gridKey),
    [existingRuns, estimateEndpoint, gridKey],
  );

  /* ── Derived view state ── */
  const active = isRunActive(run?.status);
  const lockedLabel = state.reviewRun?.input_label ?? state.inputSnapshot?.name;
  const inputNote = state.input ? refInputLabel(state.input) : undefined;
  const reviewing = state.mode === "review";
  // Comparing runs is an advanced tool.
  const advanced = useAdvanced();
  const canCompare = advanced && existingRuns.length > 1;

  /* Container-width layout: three setup columns at ≥ 1100 px of the
     builder's own width, Input | Analysis over Options at ≥ 720 px, stacked
     below that. Measured on the builder, not the viewport, because the sidebar
     width is the user's. */
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const width = useNodeWidth(root);
  const layout: SetupLayout = width >= 1100 ? "wide" : width >= 720 || width === 0 ? "medium" : "narrow";
  const tight = width > 0 && width < 820;

  /* "About this model" opens as a full-width panel under the setup columns. */
  // Keyed on the analysis it was opened for, so choosing another analysis
  // closes it without an effect.
  const [aboutFor, setAboutFor] = useState<AnalysisId | null>(null);
  const aboutOpen = aboutFor !== null && aboutFor === state.analysisId;
  const setAboutOpen = (open: boolean) => setAboutFor(open ? state.analysisId : null);
  const aboutPanelId = useId();
  const setupHeadingId = useId();

  // A live run is always reported, whichever form it came from: it blocks Run.
  const barRun = run && (run.id === formRunId || active) ? run : null;

  const bar = (
    <RunBar
      mode={state.mode}
      status={barRun?.status ?? "idle"}
      progressDone={barRun?.progress_done}
      progressTotal={barRun?.progress_total}
      startedAt={active ? startedAt : null}
      durationMs={barRun?.duration_ms ?? null}
      finishedAt={barRun?.finished_at ?? null}
      estimateMs={estimateMs}
      isBatch={barRun?.input_kind === "batch"}
      errorMessage={barRun?.error_message ?? null}
      canRun={canRun}
      firstProblem={firstProblem}
      busy={submitting}
      onRun={() => void handleRun()}
      onStop={activeRunId ? () => void handleStop() : undefined}
      stopping={stopping}
      className="border-t border-rule"
    />
  );

  const details = (
    <RunDetails
      name={state.name}
      onNameChange={handleNameChange}
      notes={notes}
      onNotesChange={handleNotesChange}
      savingMeta={savingMeta}
      metaError={metaError}
      mode={state.mode}
      sideBySide={layout !== "narrow"}
    />
  );

  const compareButton = canCompare ? (
    <button
      type="button"
      onClick={() => setComparing(true)}
      className={tight ? "ui-icon-btn h-8 w-8" : "ui-btn ui-btn-ghost"}
      title="Compare runs"
      aria-label="Compare runs"
      data-tip="Open two stored runs side by side to compare their settings, results and plots."
    >
      <Columns2 className="h-4 w-4" />
      {!tight && "Compare runs"}
    </button>
  ) : null;

  return (
    <motion.div
      ref={setRoot}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.16, ease: "easeOut" }}
      className="w-full min-w-0 space-y-6 pb-16"
      data-input-label={inputNote}
    >
      {reviewing ? (
        /* ── Review: the setup collapses to one summary line ── */
        <section aria-label="Stored run" className="ui-card min-w-0">
          <header className="flex h-14 min-w-0 items-center gap-3 border-b border-rule px-4">
            <ReviewSummary run={state.reviewRun} fallbackLabel={lockedLabel} analysis={analysis} />
            <div className="flex shrink-0 items-center gap-2">
              {compareButton}
              <button
                type="button"
                onClick={handleEditAsNew}
                className="ui-btn ui-btn-secondary"
                data-tip="Copy this setup into a new, editable run, so you can change the input or options and run it."
              >
                <Pencil className="h-3.5 w-3.5" />
                Edit as new
              </button>
              <button
                type="button"
                onClick={() => void handleRun()}
                disabled={submitting || active}
                data-tip={
                  submitting
                    ? "Sending the request…"
                    : active
                      ? "A run is already in progress."
                      : "Run this setup again as a new run with the next number in its name. This run is kept."
                }
                className="ui-btn ui-btn-primary"
              >
                <RotateCcw className="h-4 w-4" />
                Re-run
              </button>
            </div>
          </header>
          <div className="p-4">{details}</div>
          {bar}
        </section>
      ) : (
        /* ── Edit: Input · Analysis · Options ── */
        <section aria-labelledby={setupHeadingId} className="ui-card min-w-0">
          <header className="flex h-12 min-w-0 items-center gap-3 border-b border-rule px-4">
            <h2 id={setupHeadingId} className="ui-heading min-w-0" title="Set up a run">
              Set up a run
            </h2>
            <div className="ml-auto flex shrink-0 items-center gap-2">{compareButton}</div>
          </header>

          <div
            className={cn(
              "grid min-w-0 p-4",
              layout === "wide" &&
                "grid-cols-[minmax(0,17rem)_minmax(0,17rem)_minmax(0,1fr)] gap-x-0 divide-x divide-rule [&>*]:px-6 [&>*:first-child]:pl-0 [&>*:last-child]:pr-0",
              layout === "medium" && "grid-cols-2 gap-x-8 gap-y-6",
              layout === "narrow" && "grid-cols-1 gap-y-6",
            )}
          >
            <RunInputSection
              projectId={projectId}
              files={files}
              batchFolders={batchFolders}
              input={state.input}
              snapshot={state.inputSnapshot}
              onPick={setInput}
              getFileData={getFileData}
              onEditFile={onEditFile}
              locked={false}
              lockedLabel={lockedLabel}
            />

            <RunAnalysisSection
              projectId={projectId}
              files={files}
              input={state.input}
              inputSnapshot={state.inputSnapshot}
              available={availableAnalyses}
              analysis={analysis}
              onPickAnalysis={setAnalysis}
              secondary={state.secondary}
              secondarySnapshot={state.secondarySnapshot}
              onPickSecondary={setSecondary}
              getFileData={getFileData}
              locked={false}
              aboutOpen={aboutOpen}
              onToggleAbout={() => setAboutOpen(!aboutOpen)}
              aboutPanelId={aboutPanelId}
            />

            <div className={cn("min-w-0", layout === "medium" && "col-span-2 border-t border-rule pt-6")}>
              <RunOptionsSection
                analysis={analysis}
                options={state.options}
                onChange={setOption}
                inputSnapshot={state.inputSnapshot}
                subsetFileIds={state.subsetFileIds}
                onSubsetChange={setSubset}
                presetSubsetFileIds={preset?.subsetFileIds ?? state.subsetFileIds}
                locked={false}
              />
            </div>
          </div>

          {aboutOpen && (
            <div className="px-4 pb-4">
              <AboutModelPanel
                analysis={analysis}
                id={aboutPanelId}
                onClose={() => setAboutOpen(false)}
              />
            </div>
          )}

          <div className="border-t border-rule p-4">{details}</div>
          {bar}
        </section>
      )}

      {/* Output — full width */}
      <RunOutput
        run={run}
        items={items}
        log={log}
        projectId={projectId}
        getFileData={getFileData}
        startedAt={active ? startedAt : null}
        showRunName={!reviewing}
        onOpenRun={onOpenRun}
        onRerun={reviewing ? () => void handleRun() : undefined}
        rerunDisabled={submitting || active}
      />

      {comparing && advanced && (
        <RunCompareRuns
          projectId={projectId}
          initialRunId={activeRunId}
          runs={existingRuns.length > 0 ? existingRuns : undefined}
          onClose={() => setComparing(false)}
        />
      )}
    </motion.div>
  );
}

/**
 * What sets a run's cost: its mesh preset, or, for an older stored run without
 * one, its grid size. Runs only share a duration estimate when this matches.
 */
export function resolutionKey(options: Record<string, unknown> | null | undefined): string {
  const mesh = options?.mesh;
  if (typeof mesh === "string" && mesh) return `mesh:${mesh}`;
  const grid = options?.grid_size;
  return grid != null && grid !== "" ? `grid:${String(grid)}` : "";
}

/* ── Review summary ── */

type SetupLayout = "wide" | "medium" | "narrow";

/** "Mesh: fine", "Resolution: 0.5°", "Runs: 9" — the options worth naming. */
function reviewDetail(run: Run | null): string | null {
  if (!run) return null;
  const options = (run.options ?? {}) as Record<string, unknown>;
  const parts: string[] = [];
  if (run.input_kind === "batch" && run.progress_total > 0) parts.push(`Runs: ${run.progress_total}`);
  if (typeof options.mesh === "string" && options.mesh) parts.push(`Mesh: ${options.mesh}`);
  else if (options.grid_size != null && options.grid_size !== "") parts.push(`Grid: ${options.grid_size}`);
  if (options.resolution != null && options.resolution !== "") parts.push(`Resolution: ${options.resolution}°`);
  if (options.step_size != null && options.step_size !== "") parts.push(`Step: ${options.step_size} m`);
  if (options.n_points != null && options.n_points !== "") parts.push(`Points: ${options.n_points}`);
  return parts.length ? parts.join("; ") : null;
}

function ReviewSummary({
  run,
  fallbackLabel,
  analysis,
}: {
  run: Run | null;
  fallbackLabel?: string;
  analysis: AnalysisDef | null;
}) {
  const input = run?.input_label || fallbackLabel || "Stored input";
  const analysisLabel = analysis?.label ?? run?.analysis ?? "Analysis";
  const detail = reviewDetail(run);
  const full = `${input} → ${analysisLabel}${detail ? `; ${detail}` : ""}`;
  return (
    <h2
      className="ui-heading min-w-0 flex-1"
      title={full}
      data-tip="The stored run's input, analysis and main options. The setup is locked. Use Edit as new to change it."
    >
      {input}
      <span className="px-1.5 font-normal text-ink-3">→</span>
      {analysisLabel}
      {detail && <span className="pl-3 font-normal text-ink-3">{detail}</span>}
    </h2>
  );
}
