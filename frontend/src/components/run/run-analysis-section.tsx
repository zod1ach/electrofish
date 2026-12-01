/**
 * Setup column 2 · Analysis — what to compute for the chosen input.
 *
 * The list comes from `analysesFor(input)`, so it is always filtered by input
 * type. Analyses that need a second file (the route profile needs a WMM line)
 * reveal a second dropdown here.
 *
 * Under the dropdown: the analysis description as help text, and the toggle for
 * the "About this model" panel. The panel itself is rendered by the setup card
 * across its full width (see `run-about-model.tsx`), so its open state lives in
 * the builder and is passed in.
 */

import { useCallback, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { Select, toGroup, type SelectItemDef } from "@/components/ui/select";
import { RunSection } from "@/components/run/run-section";
import { AboutModelToggle } from "@/components/run/run-about-model";
import { RunFileInfoCard } from "@/components/run/run-file-info-card";
import { buildFileSnapshot, type RunInputRef } from "@/lib/run-snapshot";
import { analysisUnavailableReason, type AnalysisDef } from "@/lib/analyses";
import { useProjectMode } from "@/lib/project-mode";
import type { ProjectFile } from "@/types/project-files";
import type { AnalysisId, FileSnapshot, RunSnapshot } from "@/types/runs";

export interface RunAnalysisSectionProps {
  projectId: string;
  files: ProjectFile[];
  input: RunInputRef | null;
  inputSnapshot: RunSnapshot | null;
  available: AnalysisDef[];
  analysis: AnalysisDef | null;
  onPickAnalysis: (id: AnalysisId | null) => void;
  secondary: ProjectFile | null;
  secondarySnapshot: FileSnapshot | null;
  onPickSecondary: (file: ProjectFile | null, snapshot: FileSnapshot | null) => void;
  getFileData: (projectId: string, fileId: string) => Promise<Record<string, unknown> | null>;
  locked?: boolean;
  /** "About this model" panel state, owned by the setup card. */
  aboutOpen: boolean;
  onToggleAbout: () => void;
  aboutPanelId: string;
}

/** A label inside a sentence: "WMM line file" keeps its acronym, "Line file" becomes "line file". */
function lowerFirst(label: string): string {
  return /^[A-Z]{2,}/.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1);
}

export function RunAnalysisSection({
  projectId,
  files,
  input,
  inputSnapshot,
  available,
  analysis,
  onPickAnalysis,
  secondary,
  secondarySnapshot,
  onPickSecondary,
  getFileData,
  locked = false,
  aboutOpen,
  onToggleAbout,
  aboutPanelId,
}: RunAnalysisSectionProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { advanced, setMode } = useProjectMode();
  const isDcCable =
    input?.kind === "file" && input.file.category === "cable" && input.file.sub_type === "dc_bipole";

  // The description is printed under the trigger, so the menu items stay one
  // line each instead of carrying a second line of prose. An analysis the
  // input cannot run (a route profile of a cable without the background
  // field) is listed but greyed out, with a short reason under it.
  const unavailable = useMemo(
    () => available.filter((a) => analysisUnavailableReason(a, inputSnapshot)),
    [available, inputSnapshot],
  );
  const items: SelectItemDef[] = useMemo(
    () =>
      available.map((a) =>
        unavailable.includes(a)
          ? { value: a.id, label: a.label, disabled: true, description: "Needs the background geomagnetic field" }
          : { value: a.id, label: a.label },
      ),
    [available, unavailable],
  );
  const unavailableNote = !locked && unavailable.length > 0 ? analysisUnavailableReason(unavailable[0], inputSnapshot) : null;

  const secondaryFiles = useMemo(() => {
    const spec = analysis?.needsSecondary;
    if (!spec) return [];
    return files.filter((f) => !f.batch_folder_id && spec.accepts(f));
  }, [analysis, files]);

  const handleSecondary = useCallback(
    async (fileId: string) => {
      const file = files.find((f) => f.id === fileId);
      if (!file) return;
      setError(null);
      setLoading(true);
      try {
        const data = await getFileData(projectId, file.id);
        onPickSecondary(file, buildFileSnapshot(file, data));
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not load the file data");
      } finally {
        setLoading(false);
      }
    },
    [files, getFileData, onPickSecondary, projectId],
  );

  const noInput = !input && !inputSnapshot;
  const hint = locked
    ? "Locked: this run has already been executed"
    : noInput
      ? "Choose an input first."
      : !analysis
        ? `${available.length} ${available.length === 1 ? "analysis applies" : "analyses apply"} to this input.`
        : undefined;

  return (
    <RunSection index={2} title="Analysis" dataTour="run-analysis">
      <Select
        id="run-analysis"
        aria-label="Analysis"
        tip="Choose what to compute from the input. Only analyses that suit the chosen input are listed."
        placeholder={locked ? (analysis?.label ?? "Stored analysis") : "Choose an analysis"}
        value={analysis?.id}
        onValueChange={(v) => onPickAnalysis(v as AnalysisId)}
        groups={toGroup(items)}
        disabled={locked || noInput}
        hint={hint}
      />

      {analysis && <p className="ui-help -mt-1">{analysis.description}</p>}

      {unavailableNote && (
        <p className="ui-help -mt-1">
          {unavailable.map((a) => a.label).join(" and ")}: {unavailableNote}
        </p>
      )}

      {!advanced && !locked && isDcCable && (
        <p className="ui-help -mt-1">
          Route profile and Area map are in Advanced.{" "}
          {setMode && (
            <button
              type="button"
              className="text-ink underline decoration-rule-strong underline-offset-2 hover:decoration-ink"
              data-tip="Switch this project to Advanced mode. Nothing in the project changes."
              onClick={() => setMode("advanced")}
            >
              Switch to Advanced
            </button>
          )}
        </p>
      )}

      {analysis?.needsSecondary && (
        <div className="min-w-0 space-y-2 pt-1">
          <Select
            id="run-secondary"
            label={analysis.needsSecondary.label}
            tip="This analysis needs a second file from the project. Choose it here."
            placeholder={
              locked
                ? (secondarySnapshot?.name ?? "Stored file")
                : `Choose a ${lowerFirst(analysis.needsSecondary.label)}`
            }
            value={secondary?.id}
            onValueChange={(v) => void handleSecondary(v)}
            groups={toGroup(secondaryFiles.map((f) => ({ value: f.id, label: f.name })))}
            disabled={locked || loading}
            hint={
              error
                ? error
                : secondaryFiles.length === 0 && !locked
                  ? analysis.needsSecondary.emptyHint
                  : analysis.needsSecondary.purpose
            }
            invalid={!!error}
          />
          {loading ? (
            <p className="ui-help flex items-center gap-1.5">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              Loading the file…
            </p>
          ) : (
            secondarySnapshot && <RunFileInfoCard compact snapshot={secondarySnapshot} />
          )}
        </div>
      )}

      <AboutModelToggle
        analysis={analysis}
        open={aboutOpen}
        onToggle={onToggleAbout}
        controls={aboutPanelId}
      />
    </RunSection>
  );
}
