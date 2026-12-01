/**
 * File info tab — the snapshot the run actually executed with, so it stays
 * correct even after the source file has been edited, the options it was given,
 * a methods paragraph describing the run, the provenance record of how it was
 * computed, and how to cite the software.
 *
 * The option rows come from `lib/report/facts.ts`, which the run report prints
 * too, so the tab and the report name every option the same way.
 */

import { RunFileInfoCard } from "@/components/run/run-file-info-card";
import { RunCiteCard, RunMethodsCard } from "@/components/run/run-methods-card";
import { RunProvenanceCard } from "@/components/run/run-provenance-card";
import { KvGrid, RunEmpty, RunPanel, type KvItem } from "@/components/run/run-section";
import { optionRows, type FactRow } from "@/lib/report/facts";
import type { Run } from "@/types/runs";

function kvItem(row: FactRow): KvItem {
  return {
    key: row.key,
    label: row.label,
    value: row.value,
    unit: row.unit,
    plain: row.plain,
    tone: row.muted ? "muted" : undefined,
  };
}

export interface RunFileInfoTabProps {
  run: Run | null;
}

export function RunFileInfoTab({ run }: RunFileInfoTabProps) {
  if (!run) return null;
  const options = optionRows(run).map(kvItem);

  return (
    <div className="min-w-0 space-y-4">
      {run.input_snapshot ? (
        <>
          <RunFileInfoCard snapshot={run.input_snapshot} title="Input" />
          {run.secondary_snapshot && (
            <RunFileInfoCard snapshot={run.secondary_snapshot} title="Secondary input" />
          )}
        </>
      ) : (
        <RunEmpty>This run stored no input snapshot.</RunEmpty>
      )}

      <RunPanel title="Options used" bodyClassName="pb-2">
        {options.length === 0 ? (
          <p className="ui-help py-3">Defaults only.</p>
        ) : (
          <KvGrid items={options} />
        )}
      </RunPanel>

      <RunMethodsCard run={run} />

      <RunProvenanceCard run={run} />

      <RunCiteCard run={run} />
    </div>
  );
}
