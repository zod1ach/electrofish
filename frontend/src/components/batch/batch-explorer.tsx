/**
 * Batch Explorer — main container component.
 * Header (with "Run selected") → stat strip → [filters column | results
 * (table or grid)] → batch configuration.
 *
 * Every child is `min-w-0`, and the only thing allowed to be wider than the
 * panel is the results table, which scrolls inside its own container. The
 * explorer therefore never pushes the page sideways.
 */

import { useState, useCallback, useMemo, type ReactNode } from "react";
import { ChevronRight, Grid3x3, Loader2, Package, SlidersHorizontal, Table2 } from "lucide-react";
import type { BatchFolder, ProjectFile, BatchRun, SweepParameter } from "@/types/project-files";
import { useBatchData } from "@/hooks/use-batch-data";
import { isExactFilter, useBatchFilter } from "@/hooks/use-batch-filter";
import { BatchFilterPanel } from "./batch-filter-panel";
import { BatchResultsTable } from "./batch-results-table";
import { BatchGridView } from "./batch-grid-view";
import { BatchSummaryBar } from "./batch-summary-bar";
import { BatchRunSelectedButton, BatchSelectionControls } from "./batch-action-bar";
import { WizardCloseButton } from "./wizard-nav";
import { cn } from "@/lib/utils";
import { displayLabel, useMeasuredWidth } from "@/components/ui/form-shell";
import { formatValue } from "@/lib/units";
import { oatRole, sensitivityAxes, type SensitivityAxis } from "@/lib/sensitivity";
import {
  HVAC_CORE_PARAMS,
  HVAC_MAGNETIC_PARAMS,
  DC_CABLE_PARAMS,
  DC_EARTH_PARAMS,
  type ParamDef,
} from "@/lib/shared-param-defs";
import { EARTH_FIELD_KEY, includesEarthField, isEarthOnlyKey } from "@/lib/earth-field";

interface BatchExplorerProps {
  projectId: string;
  batchFolder: BatchFolder;
  parentFile: ProjectFile;
  onClose: () => void;
  onFileOpen: (fileId: string) => void;
  /** Opens the Run Builder with this batch preselected and the given subset. */
  onRunSelected?: (fileIds: string[]) => void;
}

/** Below this explorer width the filters stack above the results. */
const SIDE_BY_SIDE_MIN = 760;

const MODE_LABELS: Record<string, string> = {
  non_magnetic: "Non-magnetic",
  magnetic: "Magnetic armour",
  cable: "Cable parameters",
  location: "Location transect",
};

export function BatchExplorer({
  projectId,
  batchFolder,
  parentFile,
  onClose,
  onFileOpen,
  onRunSelected,
}: BatchExplorerProps) {
  const { batch, sweepAxes, allRuns, loading, error } = useBatchData(
    projectId,
    batchFolder.id,
  );

  const {
    filteredRuns,
    totalFiltered,
    pageRuns,
    totalPages,
    filters,
    sortKey,
    sortDir,
    page,
    distinctRemaining,
    setFilter,
    clearFilter,
    clearAllFilters,
    setSort,
    setPage,
    setExactFilter,
  } = useBatchFilter(allRuns, sweepAxes);

  const [rootRef, width] = useMeasuredWidth<HTMLDivElement>();
  const sideBySide = width === 0 || width >= SIDE_BY_SIDE_MIN;
  const [filtersOpen, setFiltersOpen] = useState(true);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  /* Table or heatmap grid. The grid only makes sense with exactly two free
   * axes, so `view` below falls back to the table whenever that is not true. */
  const [preferredView, setPreferredView] = useState<"table" | "grid">("table");

  /* Axes not pinned to a single value by the filters. `BatchGridView` was
   * written for exactly two of them: they become its x and y axes. */
  const unpinnedKeys = useMemo(() => {
    const pinned = new Set(filters.filter(isExactFilter).map((f) => f.key));
    return sweepAxes.map((a) => a.key).filter((k) => !pinned.has(k));
  }, [filters, sweepAxes]);

  /* A one-at-a-time batch: the base run plus each parameter at its low and
   * high. Its members form a cross, not a grid, so the grid view is not
   * offered, and the table says which parameter each run moved. */
  const sensitivity = useMemo(
    () => sensitivityAxes(batch?.sweep_config ?? batchFolder.sweep_config),
    [batch?.sweep_config, batchFolder.sweep_config],
  );
  const variedOf = useMemo(() => {
    if (!sensitivity) return undefined;
    const labels = new Map(sensitivity.map((a) => [a.key, displayLabel(a.label, a.key)]));
    return (run: BatchRun): string => {
      const role = oatRole(run.params, sensitivity);
      if (!role) return "—";
      if (role.key === null) return "Base values";
      return `${labels.get(role.key) ?? role.key}: ${role.level}`;
    };
  }, [sensitivity]);

  const gridAvailable = unpinnedKeys.length === 2 && !sensitivity;
  const view = gridAvailable ? preferredView : "table";

  // Selection handlers
  const toggleSelect = useCallback((fileId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) {
        next.delete(fileId);
      } else {
        next.add(fileId);
      }
      return next;
    });
  }, []);

  const selectAll = useCallback(() => {
    setSelectedIds(new Set(filteredRuns.map((r) => r.file_id)));
  }, [filteredRuns]);

  const deselectAll = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const selectRange = useCallback((fileIds: string[]) => {
    setSelectedIds(new Set(fileIds));
  }, []);

  const handleOpenRun = useCallback(
    (run: BatchRun) => {
      onFileOpen(run.file_id);
    },
    [onFileOpen],
  );

  const modelLabel = batchFolder.cable_model_type === "hvac" ? "HVAC" : "DC cable";
  const typeLabel = `${modelLabel}; ${MODE_LABELS[batchFolder.batch_mode] ?? batchFolder.batch_mode}${
    sensitivity ? "; One at a time" : ""
  }`;

  let body: ReactNode;
  if (loading) {
    body = (
      <div className="flex items-center justify-center gap-3 py-24 text-body text-ink-3">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
        Loading the batch…
      </div>
    );
  } else if (error) {
    body = (
      <div className="flex flex-col items-center justify-center gap-3 py-24">
        <span className="max-w-[60ch] text-center text-body text-alert">{error}</span>
        <button
          type="button"
          onClick={onClose}
          className="ui-btn ui-btn-ghost"
          data-tip="Closes the explorer. The batch and its files stay in the project."
        >
          Close
        </button>
      </div>
    );
  } else {
    const showFilters = filtersOpen && sweepAxes.length > 0;
    const filterPanel = showFilters && (
      <BatchFilterPanel
        sweepAxes={sweepAxes}
        filters={filters}
        distinctRemaining={distinctRemaining}
        totalRuns={allRuns.length}
        filteredCount={totalFiltered}
        onSetFilter={setFilter}
        onClearFilter={clearFilter}
        onClearAll={clearAllFilters}
        onExactFilter={setExactFilter}
        onHide={() => setFiltersOpen(false)}
      />
    );

    body = (
      <>
        <BatchSummaryBar sweepAxes={sweepAxes} runs={allRuns} />

        <div className={cn("mt-4 flex min-w-0 gap-4", sideBySide ? "items-start" : "flex-col")}>
          {filterPanel && (
            <aside className={cn("min-w-0", sideBySide ? "w-[240px] shrink-0" : "w-full")} aria-label="Filters">
              {filterPanel}
            </aside>
          )}

          <div className="min-w-0 flex-1">
            {/* Results toolbar */}
            <div className="mb-3 flex h-8 min-w-0 items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                {!showFilters && sweepAxes.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setFiltersOpen(true)}
                    className="ui-btn ui-btn-sm ui-btn-secondary"
                    aria-expanded={false}
                    data-tip="Shows the filter column again, to narrow the runs by parameter value."
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                    Filters
                    {filters.length > 0 && <span className="ui-num text-ink-3">{filters.length}</span>}
                  </button>
                )}
                <span
                  className="ui-num min-w-0 truncate text-label text-ink-2"
                  title={`Showing ${totalFiltered} of ${allRuns.length} runs${selectedIds.size ? `, ${selectedIds.size} selected` : ""}`}
                  data-tip="Runs that pass the filters, out of all runs in the batch, and how many are selected for Run selected."
                >
                  Showing {totalFiltered} of {allRuns.length} runs
                  {selectedIds.size > 0 && <span className="text-ink">, {selectedIds.size} selected</span>}
                </span>
                <BatchSelectionControls
                  selectedCount={selectedIds.size}
                  filteredCount={totalFiltered}
                  onSelectAll={selectAll}
                  onClearSelection={deselectAll}
                />
              </div>

              {/* Table / Grid — the grid needs exactly two free axes. */}
              {sweepAxes.length >= 2 && (
                <div className="ui-segmented" role="group" aria-label="Results view">
                  {([
                    { id: "table" as const, label: "Table", Icon: Table2 },
                    { id: "grid" as const, label: "Grid", Icon: Grid3x3 },
                  ]).map(({ id, label, Icon }) => {
                    const disabled = id === "grid" && !gridAvailable;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setPreferredView(id)}
                        aria-pressed={view === id}
                        disabled={disabled}
                        title={`${label} view`}
                        data-tip={
                          disabled
                            ? sensitivity
                              ? "A one-at-a-time batch varies one parameter per run, so it has no grid."
                              : "Pin all but two parameters in the filters to see the grid."
                            : id === "table"
                              ? "Lists the runs as rows you can sort, select and open."
                              : "Shows the runs as a grid of the two free parameters, each cell shaded by its peak magnetic field."
                        }
                        className="ui-segment inline-flex items-center gap-1.5 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                        {label}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Results */}
            {view === "grid" ? (
              <BatchGridView
                runs={filteredRuns}
                sweepAxes={sweepAxes}
                unpinnedKeys={unpinnedKeys}
                onOpenRun={handleOpenRun}
                selectedIds={selectedIds}
                onToggleSelect={toggleSelect}
              />
            ) : (
              <BatchResultsTable
                runs={pageRuns}
                sweepAxes={sweepAxes}
                selectedIds={selectedIds}
                onToggleSelect={toggleSelect}
                onSelectRange={selectRange}
                onOpenRun={handleOpenRun}
                sortKey={sortKey}
                sortDir={sortDir}
                onSort={setSort}
                page={page}
                totalPages={totalPages}
                onPageChange={setPage}
                totalFiltered={totalFiltered}
                variedOf={variedOf}
              />
            )}
          </div>
        </div>

        {/* What the batch holds: fixed and swept parameters */}
        <BatchParamDisplay
          batchFolder={batchFolder}
          baseParams={batch?.base_params ?? batchFolder.base_params}
          sweepAxes={sweepAxes}
          sensitivity={sensitivity}
        />

      </>
    );
  }

  return (
    <div ref={rootRef} className="flex w-full min-w-0 max-w-[1600px] flex-col pb-16">
      {/* Header */}
      <header className="mb-4 flex min-w-0 items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            <Package className="h-4 w-4 shrink-0 text-ink-3" aria-hidden="true" />
            <h2 className="ui-title min-w-0" title={batchFolder.name}>
              {batchFolder.name}
            </h2>
            <span
              className="ui-chip ui-num"
              title={`@${batchFolder.tag}`}
              data-tip="The batch's tag. It identifies the batch and its runs in the project."
            >
              @{batchFolder.tag}
            </span>
          </div>
          <p
            className="mt-0.5 truncate text-meta text-ink-3"
            title={`${typeLabel}; Runs: ${allRuns.length}; From ${parentFile.name}`}
          >
            {typeLabel}; Runs: <span className="ui-num">{loading ? "…" : allRuns.length}</span>; From{" "}
            <span className="text-ink-2">{parentFile.name}</span>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {!loading && !error && (
            <BatchRunSelectedButton
              selectedCount={selectedIds.size}
              onRunSelected={() => {
                if (!onRunSelected) return;
                onRunSelected(
                  allRuns
                    .filter((r) => selectedIds.has(r.file_id))
                    .map((r) => r.file_id),
                );
              }}
            />
          )}
          <WizardCloseButton
            onClose={onClose}
            label="Close the batch explorer"
            tip="Closes the explorer. The batch and its files stay in the project."
          />
        </div>
      </header>

      {body}
    </div>
  );
}

/* ── Parameter display: fixed params + sweep definitions ── */

function BatchParamDisplay({
  batchFolder,
  baseParams,
  sweepAxes,
  sensitivity,
}: {
  batchFolder: BatchFolder;
  baseParams: Record<string, string>;
  sweepAxes: SweepParameter[];
  /** The low, base and high of each parameter of a one-at-a-time batch. */
  sensitivity: SensitivityAxis[] | null;
}) {
  // Get all param definitions based on cable type
  const allParams: ParamDef[] = useMemo(() => {
    if (batchFolder.cable_model_type === "hvac") {
      return batchFolder.batch_mode === "magnetic"
        ? [...HVAC_CORE_PARAMS, ...HVAC_MAGNETIC_PARAMS]
        : [...HVAC_CORE_PARAMS];
    }
    return [...DC_CABLE_PARAMS, ...DC_EARTH_PARAMS];
  }, [batchFolder.cable_model_type, batchFolder.batch_mode]);

  const isLocation = batchFolder.batch_mode === "location";
  const sweptKeys = new Set(sweepAxes.map((a) => a.key));
  // `lib/batch-files.ts` parses the JSON columns, so this is already an object.
  const params: Record<string, string> = baseParams ?? {};
  // A DC cable without the background field does not use the Earth field or
  // the cable direction, so they are not listed.
  const earth = batchFolder.cable_model_type !== "dc_bipole" || includesEarthField(params);
  const usedParams = earth ? allParams : allParams.filter((p) => !isEarthOnlyKey(p.key));
  // In location mode, all cable/earth params are fixed
  const fixedParams = isLocation ? usedParams : usedParams.filter((p) => !sweptKeys.has(p.key));
  const sweepParams = isLocation ? [] : usedParams.filter((p) => sweptKeys.has(p.key));

  const [open, setOpen] = useState(false);

  const summary = isLocation
    ? `Fixed parameters: ${fixedParams.length}; Location transect`
    : sensitivity
      ? `Varied one at a time: ${sweepParams.length}; Fixed parameters: ${fixedParams.length}`
      : `Swept: ${sweepParams.length}; Fixed parameters: ${fixedParams.length}`;

  return (
    <section className="ui-card mt-4 min-w-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex h-11 w-full min-w-0 items-center gap-2 rounded-lg px-4 text-left hover:bg-raised/50"
        data-tip="Shows or hides the parameters this batch varies and the ones it copies unchanged from the parent file."
      >
        <ChevronRight
          className={cn("h-4 w-4 shrink-0 text-ink-3 transition-transform duration-150", open && "rotate-90")}
          aria-hidden="true"
        />
        <span className="ui-heading shrink-0">Batch configuration</span>
        <span
          className="min-w-0 truncate text-meta text-ink-3"
          title={summary}
          data-tip="Shows or hides the parameters this batch varies and the ones it copies unchanged from the parent file."
        >
          {summary}
        </span>
      </button>

      {/* Rendered only when open, so nothing hidden sits under the action bar. */}
      {open && (
      <div className="flex min-w-0 flex-col gap-4 border-t border-rule p-4">
        {/* Swept parameters (cable mode) */}
        {!isLocation && sweepParams.length > 0 && (
          <div className="min-w-0">
            <h4 className="ui-label mb-1">{sensitivity ? "Varied one at a time (low, base, high)" : "Swept"}</h4>
            <dl className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-x-6">
              {sweepParams.map((p) => {
                const axis = sweepAxes.find((a) => a.key === p.key);
                const oat = sensitivity?.find((a) => a.key === p.key);
                const label = displayLabel(p.label, p.key);
                if (oat) {
                  const by = oat.mode === "percent" && oat.percent !== null ? ` (± ${formatValue(oat.percent)} %)` : "";
                  const unit = p.unit ? ` ${p.unit}` : "";
                  const text = `${formatValue(oat.low, "", 6)}, ${formatValue(oat.base, "", 6)}, ${formatValue(oat.high, "", 6)}${unit}${by}`;
                  return <ConfigRow key={p.key} label={label} value={text} unit="" />;
                }
                const text = axis
                  ? axis.step != null
                    ? `${formatValue(axis.min)} – ${formatValue(axis.max)}, step ${formatValue(axis.step)}`
                    : `Listed: ${axis.values?.length ?? 0} values`
                  : params[p.key] ?? String(p.default);
                return (
                  <ConfigRow key={p.key} label={label} value={text} unit={axis?.step != null ? p.unit : ""} />
                );
              })}
            </dl>
          </div>
        )}

        {/* Sweep info (location mode) */}
        {isLocation && <LocationSweepInfo batchFolder={batchFolder} />}

        {/* Fixed parameters */}
        {fixedParams.length > 0 && (
          <div className="min-w-0">
            <h4 className="ui-label mb-1">Fixed, from the parent file</h4>
            <dl className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-x-6">
              {fixedParams.map((p) => (
                <ConfigRow
                  key={p.key}
                  label={displayLabel(p.label, p.key)}
                  value={fixedValue(p, params)}
                  unit={p.unit === "DD/MM/YYYY" ? "" : p.unit}
                />
              ))}
            </dl>
          </div>
        )}
      </div>
      )}
    </section>
  );
}

/** A fixed parameter's value as text: a switch reads Yes or No. */
function fixedValue(p: ParamDef, params: Record<string, string>): string {
  if (p.key === EARTH_FIELD_KEY) return includesEarthField(params) ? "Yes" : "No";
  const raw = params[p.key] ?? String(p.default);
  if (p.kind === "toggle") return raw === "true" ? "Yes" : "No";
  return raw;
}

/** One label/value line in the configuration panel. Values are plain ink. */
function ConfigRow({ label, value, unit }: { label: string; value: string; unit: string }) {
  const full = `${label}: ${value || "—"}${unit && value ? ` ${unit}` : ""}`;
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3 border-b border-rule py-1.5" title={full}>
      <dt className="min-w-0 truncate text-label text-ink-2">{label}</dt>
      <dd className="ui-num min-w-0 truncate text-right text-label text-ink">
        {value || "—"}
        {unit && value && <span className="text-ink-3"> {unit}</span>}
      </dd>
    </div>
  );
}

/* ── Location sweep info for batch explorer ── */

function LocationSweepInfo({ batchFolder }: { batchFolder: BatchFolder }) {
  // `lib/batch-files.ts` parses the JSON columns, so this is already an object.
  const locConfig = batchFolder.location_config;
  if (!locConfig) return null;

  const waypoints = locConfig.waypoints ?? [];
  const totalPoints = locConfig.total_points ?? 0;
  const dateSweep = locConfig.date_sweep;
  const modeName = dateSweep?.mode === "daily" ? "Daily" : dateSweep?.mode === "monthly" ? "Monthly" : "Single date";

  return (
    <div className="min-w-0">
      <h4 className="ui-label mb-1">Swept along the route</h4>
      <dl className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-x-6">
        <ConfigRow label="Waypoints" value={String(waypoints.length)} unit="" />
        <ConfigRow label="Sample points" value={String(totalPoints)} unit="" />
        {dateSweep && <ConfigRow label="Dates" value={modeName} unit="" />}
        {dateSweep && (
          <ConfigRow label={dateSweep.mode === "single" ? "Date" : "Start date"} value={dateSweep.start_date ?? "—"} unit="" />
        )}
        {dateSweep?.mode === "daily" && <ConfigRow label="End date" value={dateSweep.end_date ?? "—"} unit="" />}
        {dateSweep?.mode === "monthly" && <ConfigRow label="Months" value={String(dateSweep.num_months ?? 1)} unit="" />}
      </dl>
    </div>
  );
}
