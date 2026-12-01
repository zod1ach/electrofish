/**
 * Read-only description of the input a run used.
 *
 * Two variants driven by the snapshot shape:
 *  - file  → name, @tag, type chip, magnetic flag, labelled parameters
 *  - batch → name, @tag, parent file, fixed params, swept axes, run count
 *
 * and two presentations:
 *  - `compact` sits under the Input / secondary dropdown in the setup card: one
 *    summary line and a "Parameters" disclosure, so the three-column setup stays
 *    short;
 *  - the default is a `RunPanel` for the File info tab, read from the stored
 *    snapshot so it stays correct after the source file is edited.
 */

import { useId, useState } from "react";
import { ChevronDown, ChevronRight, Pencil } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  batchFixedParams,
  batchSweptAxes,
  isBatchSnapshot,
  labelledParams,
  type LabelledParam,
} from "@/lib/run-snapshot";
import {
  KvGrid,
  RunPanel,
  RunSubheading,
  sentenceCase,
  type KvItem,
} from "@/components/run/run-section";
import type { RunSnapshot } from "@/types/runs";
import { fmtNum } from "@/lib/plot-ops";
import { sensitivityAxes } from "@/lib/sensitivity";
import { phraseCase } from "@/lib/text-case";
import { inputKindLabel } from "@/lib/report/facts";

/* ── Helpers ── */

/** "HVAC", "DC cable", "WMM line", "Bathymetry area", "Batch"… */
const fileTypeLabel = inputKindLabel;

/** One line of context under the name: armour flag, or what a batch is. */
function summaryLine(snapshot: RunSnapshot): string | null {
  if (isBatchSnapshot(snapshot)) {
    const model = snapshot.cable_model_type === "dc_bipole" ? "DC cable" : "HVAC";
    const mode = snapshot.batch_mode.replace("_", "-");
    return phraseCase(`Runs: ${snapshot.total_runs}; ${model}; ${mode} mode; From ${snapshot.parent_file_name}`);
  }
  if (snapshot.category === "cable") {
    return `Magnetic armour ${snapshot.magnetic ? "on" : "off"} (from file)`;
  }
  return null;
}

function paramItems(params: LabelledParam[]): KvItem[] {
  return params.map((p) => ({
    key: p.key,
    label: sentenceCase(p.label),
    value: p.value === "" ? "—" : p.value,
    unit: p.value === "" ? undefined : p.unit || undefined,
  }));
}

function editButton(onEditFile: () => void) {
  return (
    <button
      type="button"
      onClick={onEditFile}
      className="ui-btn ui-btn-ghost ui-btn-sm"
      data-tip="Open this file in its form to view or change its parameters. Stored runs keep the values they used."
    >
      <Pencil className="h-3.5 w-3.5" />
      Edit file
    </button>
  );
}

/* ── Card ── */

export interface RunFileInfoCardProps {
  snapshot: RunSnapshot | null | undefined;
  /** Role of this input, e.g. "Input" or "Secondary input". */
  title?: string;
  /** Shows an "Edit file" button when provided. */
  onEditFile?: () => void;
  className?: string;
  /** Summary line + parameter disclosure, for the setup card. */
  compact?: boolean;
}

export function RunFileInfoCard({
  snapshot,
  title,
  onEditFile,
  className,
  compact = false,
}: RunFileInfoCardProps) {
  if (!snapshot) return null;
  return compact ? (
    <CompactInfo snapshot={snapshot} onEditFile={onEditFile} className={className} />
  ) : (
    <FullInfo snapshot={snapshot} title={title} onEditFile={onEditFile} className={className} />
  );
}

/* ── Compact (setup card) ── */

function CompactInfo({
  snapshot,
  onEditFile,
  className,
}: {
  snapshot: RunSnapshot;
  onEditFile?: () => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const isBatch = isBatchSnapshot(snapshot);
  const params = isBatch ? batchFixedParams(snapshot) : labelledParams(snapshot);
  const axes = isBatch ? batchSweptAxes(snapshot) : [];
  const summary = summaryLine(snapshot);
  const tag = snapshot.tag ? `@${snapshot.tag}` : null;

  return (
    <div className={cn("min-w-0 space-y-2", className)}>
      <div className="flex min-w-0 items-center gap-2">
        <span className="ui-chip">{fileTypeLabel(snapshot)}</span>
        {tag && (
          <span
            className="ui-num ui-truncate text-meta text-ink-3"
            title={tag}
            data-tip="The file's tag, a short unique name used to refer to it in batches."
          >
            {tag}
          </span>
        )}
      </div>
      {summary && <p className="ui-help">{summary}</p>}

      <div className="-ml-2.5 flex min-w-0 items-center gap-1">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls={panelId}
          data-tip={
            isBatch
              ? "Show or hide the parameters every run in the batch shares."
              : "Show or hide the file's parameters as they were when chosen."
          }
          className="ui-btn ui-btn-ghost ui-btn-sm"
        >
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          {isBatch ? "Fixed parameters" : "Parameters"}
          <span className="ui-num text-ink-3">{params.length}</span>
        </button>
        {onEditFile && editButton(onEditFile)}
      </div>

      {open && (
        <div id={panelId} className="ui-well px-3 py-1">
          {params.length === 0 ? (
            <p className="ui-help py-2">No parameters stored on this file.</p>
          ) : (
            <KvGrid items={paramItems(params)} maxColumns={1} />
          )}
          {isBatch && axes.length > 0 && (
            <>
              <RunSubheading>Swept axes</RunSubheading>
              <KvGrid items={axisItems(axes, snapshot)} maxColumns={1} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

function axisItems(axes: ReturnType<typeof batchSweptAxes>, snapshot: RunSnapshot): KvItem[] {
  // A sensitivity batch varies each parameter on its own, about a base value.
  const varied = isBatchSnapshot(snapshot) ? sensitivityAxes(snapshot.sweep_config) : null;
  if (varied) {
    return varied.map((a) => ({
      key: a.key,
      label: sentenceCase(a.label),
      value: `${fmtNum(a.low)} / ${fmtNum(a.base)} / ${fmtNum(a.high)}`,
      unit: `${a.unit ? `${a.unit}, low` : "Low"}, base, high${a.percent !== null ? ` (±${fmtNum(a.percent)} %)` : ""}`,
    }));
  }
  return axes.map((a) => ({
    key: a.key,
    label: sentenceCase(a.label),
    value: `${a.min} → ${a.max}`,
    unit: `${a.unit ? `${a.unit}, values` : "Values"}: ${a.count}`,
  }));
}

/* ── Full (File info tab) ── */

function FullInfo({
  snapshot,
  title,
  onEditFile,
  className,
}: {
  snapshot: RunSnapshot;
  title?: string;
  onEditFile?: () => void;
  className?: string;
}) {
  const isBatch = isBatchSnapshot(snapshot);
  const params = isBatch ? batchFixedParams(snapshot) : labelledParams(snapshot);
  const axes = isBatch ? batchSweptAxes(snapshot) : [];
  const summary = summaryLine(snapshot);
  const tag = snapshot.tag ? `@${snapshot.tag}` : null;

  return (
    <RunPanel
      eyebrow={title}
      title={snapshot.name}
      badges={
        <>
          <span className="ui-chip">{fileTypeLabel(snapshot)}</span>
          {tag && (
            <span className="ui-num ui-truncate text-meta text-ink-3" title={tag}>
              {tag}
            </span>
          )}
        </>
      }
      actions={onEditFile ? editButton(onEditFile) : undefined}
      className={className}
      bodyClassName="pb-3"
    >
      {summary && <p className="ui-help pt-3">{summary}</p>}

      <RunSubheading>{isBatch ? "Fixed parameters" : "Parameters"}</RunSubheading>
      {params.length === 0 ? (
        <p className="ui-help">No parameters stored on this file.</p>
      ) : (
        <KvGrid items={paramItems(params)} />
      )}

      {isBatch && (
        <>
          <RunSubheading>Swept axes</RunSubheading>
          {axes.length === 0 ? (
            <p className="ui-help">No parameter sweep: this batch varies by location and date.</p>
          ) : (
            <KvGrid items={axisItems(axes, snapshot)} />
          )}
        </>
      )}
    </RunPanel>
  );
}
