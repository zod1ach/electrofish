/**
 * The route profile's installation stretches, edited as a table: from and to
 * (km along the route), how the cable is laid there, and the burial depth or
 * rock height. Outside the stretches the cable file's own burial applies.
 * Stored as text (`lib/cover-segments.ts`).
 */

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Select, toGroup } from "@/components/ui/select";
import {
  COVER_KIND_LABELS,
  overlappingRows,
  parseCoverSegments,
  segmentProblem,
  serialiseCoverSegments,
  type CoverKind,
  type CoverSegment,
} from "@/lib/cover-segments";
import { cn } from "@/lib/utils";

export interface CoverSegmentsEditorProps {
  label: string;
  help?: string;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
}

const KINDS = (Object.keys(COVER_KIND_LABELS) as CoverKind[]).map((k) => ({ value: k, label: COVER_KIND_LABELS[k] }));

export function CoverSegmentsEditor({ label, help, value, onChange, disabled }: CoverSegmentsEditorProps) {
  // Rows are kept here while typing, so a half-typed number is not lost to a
  // round trip through the stored text.
  const [rows, setRows] = useState<CoverSegment[]>(() => parseCoverSegments(value));
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (value !== serialiseCoverSegments(rows)) setRows(parseCoverSegments(value));
  }

  const update = (next: CoverSegment[]) => {
    setRows(next);
    const text = serialiseCoverSegments(next);
    setSeen(text);
    onChange(text);
  };
  const patch = (i: number, change: Partial<CoverSegment>) =>
    update(rows.map((r, j) => (j === i ? { ...r, ...change } : r)));
  const overlaps = new Set(overlappingRows(rows));
  const last = rows[rows.length - 1];

  return (
    <div className="col-span-full min-w-0 space-y-2">
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <span className="ui-label" title={label} data-tip={help}>
          {label}
        </span>
        <button
          type="button"
          className="ui-btn ui-btn-ghost ui-btn-sm shrink-0"
          disabled={disabled}
          data-tip="Add a stretch of route with its own installation, overriding the cable file's burial between two distances."
          onClick={() =>
            update([
              ...rows,
              { fromKm: last?.toKm ?? "0", toKm: "", kind: "buried", depthM: last?.depthM ?? "1" },
            ])
          }
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          Add a stretch
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="ui-help">{help ?? "None: the cable file's burial applies along the whole route."}</p>
      ) : (
        <div className="min-w-0 space-y-1.5">
          <div className="grid grid-cols-[6rem_6rem_minmax(9rem,12rem)_7rem_2rem] items-end gap-2 text-label text-ink-3">
            <span>From (km)</span>
            <span>To (km)</span>
            <span>Installation</span>
            <span>Depth or height (m)</span>
            <span aria-hidden />
          </div>
          {rows.map((row, i) => {
            const problem = segmentProblem(row) ?? (overlaps.has(i) ? "Overlaps an earlier stretch, which it replaces there" : null);
            return (
              <div key={i} className="space-y-1">
                <div className="grid grid-cols-[6rem_6rem_minmax(9rem,12rem)_7rem_2rem] items-center gap-2">
                  <input
                    className="ui-input ui-num"
                    inputMode="decimal"
                    aria-label={`Stretch ${i + 1} from (km)`}
                    data-tip="Where this stretch starts, in kilometres along the route from its first point."
                    value={row.fromKm}
                    disabled={disabled}
                    onChange={(e) => patch(i, { fromKm: e.target.value })}
                  />
                  <input
                    className="ui-input ui-num"
                    inputMode="decimal"
                    aria-label={`Stretch ${i + 1} to (km)`}
                    data-tip="Where this stretch ends, in kilometres along the route from its first point."
                    value={row.toKm}
                    disabled={disabled}
                    onChange={(e) => patch(i, { toKm: e.target.value })}
                  />
                  <Select
                    aria-label={`Stretch ${i + 1} installation`}
                    tip="How the cable lies on this stretch: buried in the seabed, laid on the surface or under a rock berm."
                    value={row.kind}
                    onValueChange={(kind) => patch(i, { kind: kind as CoverKind })}
                    groups={toGroup(KINDS)}
                    disabled={disabled}
                  />
                  <input
                    className={cn("ui-input ui-num", row.kind === "surface" && "opacity-50")}
                    inputMode="decimal"
                    aria-label={`Stretch ${i + 1} ${row.kind === "berm" ? "rock height" : "burial depth"} (m)`}
                    data-tip={
                      row.kind === "berm"
                        ? "Height of the rock berm above the seabed, in metres."
                        : row.kind === "buried"
                          ? "Depth from the seabed down to the cable centre, in metres."
                          : "Not needed: a surface-laid cable has no cover."
                    }
                    value={row.kind === "surface" ? "" : row.depthM}
                    placeholder={row.kind === "surface" ? "None" : ""}
                    disabled={disabled || row.kind === "surface"}
                    onChange={(e) => patch(i, { depthM: e.target.value })}
                  />
                  <button
                    type="button"
                    className="ui-icon-btn hover:bg-alert/10 hover:text-alert"
                    aria-label={`Remove stretch ${i + 1}`}
                    title="Remove"
                    data-tip="Remove this stretch. The cable file's burial applies there again."
                    disabled={disabled}
                    onClick={() => update(rows.filter((_, j) => j !== i))}
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </button>
                </div>
                {problem && <p className="ui-help text-caution">{problem}</p>}
              </div>
            );
          })}
          {help && <p className="ui-help">{help}</p>}
        </div>
      )}
    </div>
  );
}
