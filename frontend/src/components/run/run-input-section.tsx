/**
 * Setup column 1 · Input — pick the project file or batch folder a run acts on.
 *
 * Owns the file-data fetch: picking an entry loads `file_data` and hands the
 * parent a ready-made snapshot, so the run stores exactly what it used.
 */

import { useCallback, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { Select, type SelectGroupDef } from "@/components/ui/select";
import { RunFileInfoCard } from "@/components/run/run-file-info-card";
import { RunSection } from "@/components/run/run-section";
import { buildBatchSnapshot, buildFileSnapshot, type RunInputRef } from "@/lib/run-snapshot";
import type { BatchFolder, ProjectFile } from "@/types/project-files";
import type { RunSnapshot } from "@/types/runs";
import { useAdvanced } from "@/lib/project-mode";

export interface RunInputSectionProps {
  projectId: string;
  files: ProjectFile[];
  batchFolders: BatchFolder[];
  input: RunInputRef | null;
  snapshot: RunSnapshot | null;
  onPick: (input: RunInputRef | null, snapshot: RunSnapshot | null) => void;
  getFileData: (projectId: string, fileId: string) => Promise<Record<string, unknown> | null>;
  onEditFile?: (file: ProjectFile) => void;
  /** Review mode: the dropdown is locked to the stored snapshot. */
  locked?: boolean;
  lockedLabel?: string;
}

const FILE_PREFIX = "file:";
const BATCH_PREFIX = "batch:";

export function RunInputSection({
  projectId,
  files,
  batchFolders,
  input,
  snapshot,
  onPick,
  getFileData,
  onEditFile,
  locked = false,
  lockedLabel,
}: RunInputSectionProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const advanced = useAdvanced();

  /** Files the user authored — batch children are reachable through their folder. */
  const topLevelFiles = useMemo(
    () => files.filter((f) => !f.batch_folder_id),
    [files],
  );

  const fileById = useMemo(() => {
    const map = new Map<string, ProjectFile>();
    for (const f of files) map.set(f.id, f);
    return map;
  }, [files]);

  const groups: SelectGroupDef[] = useMemo(() => {
    const pick = (category: ProjectFile["category"], subType: ProjectFile["sub_type"]) =>
      topLevelFiles
        .filter((f) => f.category === category && f.sub_type === subType)
        .map((f) => ({ value: `${FILE_PREFIX}${f.id}`, label: f.name }));

    // Basic mode lists no batches, except one already chosen.
    const batchItems = batchFolders
      .filter((b) => fileById.has(b.parent_file_id))
      .filter((b) => advanced || (input?.kind === "batch" && input.folder.id === b.id))
      .map((b) => ({
        value: `${BATCH_PREFIX}${b.id}`,
        label: `${b.name} (runs: ${b.total_runs})`,
        description: `@${b.tag}`,
      }));

    return [
      { label: "HVAC cables", items: pick("cable", "hvac") },
      { label: "DC bipole cables", items: pick("cable", "dc_bipole") },
      { label: "WMM grids", items: pick("wmm", "grid") },
      { label: "WMM lines", items: pick("wmm", "line") },
      {
        // A bathymetry file has no sub-type (null from the backend).
        label: "Bathymetry areas",
        items: topLevelFiles
          .filter((f) => f.category === "bathymetry")
          .map((f) => ({ value: `${FILE_PREFIX}${f.id}`, label: f.name })),
      },
      { label: "Batches", items: batchItems },
    ].filter((g) => g.items.length > 0);
  }, [topLevelFiles, batchFolders, fileById, advanced, input]);

  const value = input
    ? input.kind === "file"
      ? `${FILE_PREFIX}${input.file.id}`
      : `${BATCH_PREFIX}${input.folder.id}`
    : undefined;

  const handleChange = useCallback(
    async (next: string) => {
      setError(null);
      if (next.startsWith(BATCH_PREFIX)) {
        const folder = batchFolders.find((b) => b.id === next.slice(BATCH_PREFIX.length));
        const parent = folder ? fileById.get(folder.parent_file_id) : undefined;
        if (!folder || !parent) {
          setError("That batch folder is no longer available");
          return;
        }
        onPick(
          { kind: "batch", folder, parentFile: parent },
          buildBatchSnapshot(folder, parent),
        );
        return;
      }

      const file = fileById.get(next.slice(FILE_PREFIX.length));
      if (!file) {
        setError("That file is no longer available");
        return;
      }
      setLoading(true);
      try {
        const data = await getFileData(projectId, file.id);
        onPick({ kind: "file", file }, buildFileSnapshot(file, data));
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not load the file data");
      } finally {
        setLoading(false);
      }
    },
    [batchFolders, fileById, getFileData, onPick, projectId],
  );

  const hint = error
    ? error
    : locked
      ? "Locked: this run has already been executed"
      : groups.length === 0
        ? "This project has no files yet."
        : undefined;

  return (
    <RunSection index={1} title="Input" dataTour="run-input">
      <Select
        id="run-input"
        aria-label="Input file or batch"
        tip="Choose the cable, WMM, bathymetry file or batch folder to analyse. The analyses offered next depend on this choice."
        placeholder={locked ? (lockedLabel ?? "Stored input") : "Choose a file or batch"}
        value={value}
        onValueChange={(v) => void handleChange(v)}
        groups={groups}
        disabled={locked || loading}
        hint={hint}
        invalid={!!error}
      />

      {loading ? (
        <p className="ui-help flex items-center gap-1.5">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
          Loading the file…
        </p>
      ) : (
        snapshot && (
          <RunFileInfoCard
            compact
            snapshot={snapshot}
            onEditFile={
              onEditFile && input?.kind === "file" ? () => onEditFile(input.file) : undefined
            }
          />
        )
      )}

      {!snapshot && !loading && !hint && (
        <p className="ui-help">
          {advanced
            ? "A cable or WMM file from this project, or a batch folder."
            : "A cable, WMM or bathymetry file from this project."}
        </p>
      )}
    </RunSection>
  );
}
