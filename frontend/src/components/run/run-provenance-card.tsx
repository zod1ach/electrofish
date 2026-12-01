/**
 * Provenance card.
 *
 * Everything needed to reproduce a number months later: which build of the app
 * and of numpy/scipy/pygeomag computed it, which WMM coefficients were loaded
 * and whether the run's date sat inside their life span, how many conductor
 * elements the sum used, and the window that was *actually* used after the
 * blank-means-default options were resolved.
 *
 * The record is written when the run starts, so it is readable while the run is
 * still going — which is exactly when "is it using the right grid?" gets asked.
 *
 * `geometry_warnings` are rendered as caution lines rather than hidden: they are
 * the backend saying the geometry is physically odd (a sheath inside a
 * conductor, a lay length shorter than a diameter) while still computing it.
 */

import { useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";
import { getAnalysis } from "@/lib/analyses";
import { phraseCase } from "@/lib/text-case";
import { formatValue } from "@/lib/units";
import { KvGrid, RunPanel, RunSubheading, type KvItem } from "@/components/run/run-section";
import type { AnalysisId, ProvenanceWindow, Run, RunProvenance } from "@/types/runs";

/* ── Formatting ── */

/** `"3.11.9 (main, …)"` → `"3.11.9"`: the build blurb is noise in a tile. */
function shortPython(text: string | undefined): string {
  if (!text) return "—";
  const first = text.trim().split(/\s+/)[0];
  return first || text.trim();
}

function fmtDateTime(iso: string | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

/** The resolved window as separate rows, so each number lines up in the table. */
function windowItems(win: ProvenanceWindow | undefined): KvItem[] {
  if (!win) return [];
  const items: KvItem[] = [];
  if (win.mesh) items.push({ key: "mesh", label: "Mesh", value: phraseCase(win.mesh) });
  else if (win.grid_size != null) items.push({ key: "grid", label: "Grid", value: String(win.grid_size) });
  if (win.x_min != null && win.x_max != null) {
    items.push({
      key: "x",
      label: "x range",
      value: `${formatValue(win.x_min, "", 4)} → ${formatValue(win.x_max, "", 4)}`,
      unit: "m",
    });
  }
  if (win.y_min != null && win.y_max != null) {
    items.push({
      key: "y",
      label: "y range",
      value: `${formatValue(win.y_min, "", 4)} → ${formatValue(win.y_max, "", 4)}`,
      unit: "m",
    });
  }
  if (win.r_max != null) {
    items.push({ key: "r", label: "Radial profile r max", value: formatValue(win.r_max, "", 4), unit: "m" });
  }
  if (win.z_pos != null) {
    items.push({ key: "z", label: "Axial plane z", value: formatValue(win.z_pos, "", 4), unit: "m" });
  }
  return items;
}

const MONTH_ABBR = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

/**
 * The WMM release date, rendered so it cannot be misread.
 *
 * The backend normalises pygeomag's US-format `11/13/2024` to ISO `2024-11-13`
 * (`normalise_wmm_release_date` in `api/run_engine.py`), but older stored runs
 * may still carry the raw string — and a bare `11/13/2024` inside a
 * DD/MM/YYYY app is exactly the ambiguity we are trying to remove. So parse
 * either shape here and print `13 Nov 2024`, which no locale can flip. Anything
 * unrecognised is shown verbatim rather than dropped.
 */
function releaseDateLabel(raw: string | undefined): string | null {
  const text = (raw || "").trim();
  if (!text) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  let year: number, month: number, day: number;
  if (iso) {
    [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  } else if (us) {
    [month, day, year] = [Number(us[1]), Number(us[2]), Number(us[3])];
  } else {
    return text;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return text;
  return `${day} ${MONTH_ABBR[month - 1]} ${year}`;
}

/** `"WMM-2025, 2025.0 – 2030.0, released 13 Nov 2024"`. */
function wmmSummary(wmm: RunProvenance["wmm"] | undefined): string {
  if (!wmm) return "—";
  if (wmm.error) return `Unavailable: ${wmm.error}`;
  const span =
    wmm.valid_from != null && wmm.valid_to != null ? `${wmm.valid_from} – ${wmm.valid_to}` : null;
  const released = releaseDateLabel(wmm.release_date ?? wmm.release_date_raw);
  return [wmm.model, span, released ? `released ${released}` : null]
    .filter(Boolean)
    .join(", ");
}

/** Packages by the names their projects use. */
const PACKAGE_NAMES: Record<string, string> = {
  fastapi: "FastAPI",
  numpy: "NumPy",
  pydantic: "Pydantic",
  scipy: "SciPy",
  uvicorn: "Uvicorn",
};

/** "Cross-section field map (dc-cross-section)": the name, and the id a script would use. */
function analysisName(id: string): string {
  const def = getAnalysis(id as AnalysisId);
  return def ? `${def.label} (${id})` : id;
}

/** One value of `resolved_inputs`, which is `unknown` by contract. */
function fmtUnknown(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") return formatValue(value, "", 6);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return value.trim() || "—";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/* ── Card ── */

export interface RunProvenanceCardProps {
  run: Run;
}

const PROVENANCE_TIP =
  "The record of how this run was made: the model, software versions, the window computed and every input as resolved.";

export function RunProvenanceCard({ run }: RunProvenanceCardProps) {
  const [showInputs, setShowInputs] = useState(false);
  const provenance = run.provenance ?? null;

  if (!provenance) {
    return (
      <RunPanel title="Provenance" tip={PROVENANCE_TIP} bodyClassName="py-3">
        <p className="ui-help">
          {run.has_provenance === false || run.has_provenance === undefined
            ? "Not recorded for this run: it predates provenance tracking."
            : "Not available."}
        </p>
      </RunPanel>
    );
  }

  const packages = provenance.packages ?? {};
  const packageNames = Object.keys(packages).sort();
  const warnings = provenance.geometry_warnings ?? [];
  const inputs = Object.entries(provenance.resolved_inputs ?? {});
  const windowRows = windowItems(provenance.resolved_window);

  const build: KvItem[] = [
    { key: "app", label: "App version", value: provenance.app_version || "—" },
    { key: "python", label: "Python", value: shortPython(provenance.python) },
    { key: "platform", label: "Platform", value: provenance.platform || "—" },
    ...packageNames.map((name) => ({ key: `pkg-${name}`, label: PACKAGE_NAMES[name] ?? name, value: packages[name] || "—" })),
  ];

  const model: KvItem[] = [
    { key: "wmm", label: "Geomagnetic model", value: wmmSummary(provenance.wmm), plain: true },
    {
      key: "date",
      label: "Date used",
      value: provenance.resolved_date || "Not applicable",
      plain: !provenance.resolved_date,
      tone: provenance.resolved_date ? undefined : "muted",
    },
    {
      key: "ncalc",
      label: "Harmonics",
      value: provenance.N_calc == null ? "—" : Math.round(provenance.N_calc).toLocaleString(),
    },
    { key: "analysis", label: "Analysis", value: analysisName(provenance.analysis || run.analysis) },
    { key: "endpoint", label: "Endpoint", value: provenance.endpoint || run.endpoint || "—" },
    {
      key: "workers",
      label: "Batch workers",
      value: provenance.batch_workers ? String(provenance.batch_workers) : "1 (single run)",
    },
  ];

  return (
    <RunPanel
      title="Provenance"
      tip={PROVENANCE_TIP}
      meta={`Recorded ${fmtDateTime(provenance.recorded_at)}`}
      bodyClassName="pb-3"
    >
      {/* Geometry warnings first — they qualify every number below. */}
      {warnings.length > 0 && (
        <ul className="space-y-1.5 pt-3">
          {warnings.map((text, i) => (
            <li
              key={`${i}-${text.slice(0, 24)}`}
              className="flex items-start gap-2 rounded-md border border-caution/30 bg-caution/[0.06] px-3 py-2"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-caution" />
              <span className="text-body text-ink">{text}</span>
            </li>
          ))}
        </ul>
      )}

      <RunSubheading>Model and computation</RunSubheading>
      <KvGrid items={model} maxColumns={2} minColumnWidth={360} />

      <RunSubheading>Window actually used</RunSubheading>
      {windowRows.length > 0 ? (
        <KvGrid items={windowRows} />
      ) : (
        <p className="ui-help">Not recorded.</p>
      )}

      <RunSubheading>Build</RunSubheading>
      <KvGrid items={build} />

      {/* Resolved inputs, collapsed */}
      {inputs.length > 0 && (
        <div className="pt-3">
          <button
            type="button"
            onClick={() => setShowInputs((v) => !v)}
            aria-expanded={showInputs}
            data-tip="List every input value the run used after defaults and automatic choices were filled in."
            className="ui-btn ui-btn-ghost ui-btn-sm -ml-2.5"
          >
            {showInputs ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            {showInputs ? "Hide" : "Show"} all resolved inputs
            <span className="ui-num text-ink-3">{inputs.length}</span>
          </button>
          {showInputs && (
            <KvGrid
              className="pt-1"
              items={inputs.map(([key, value]) => ({ key, label: key, value: fmtUnknown(value) }))}
            />
          )}
        </div>
      )}
    </RunPanel>
  );
}
