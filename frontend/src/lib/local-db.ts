/**
 * Local project storage — backed by SQLite via the FastAPI backend.
 *
 * Projects persist on-disk regardless of which browser is used.
 * All operations go through /api/local-projects endpoints.
 */

import { ApiError, get, isApiError, patch, post } from "./http";
import type { UiMode } from "./project-mode";

const API_BASE = "/api/local-projects";

/* ── Types ── */

export interface LocalProject {
  id: string;
  name: string;
  description: string | null;
  /** The interface the project opens in; see `lib/project-mode.ts`. */
  ui_mode: UiMode;
  created_at: string;
  updated_at: string;
}

/** Cable parameters, WMM data, etc. stored per-project */
export interface ProjectData {
  project_id: string;
  hvac_params?: Record<string, unknown> | null;
  dc_params?: Record<string, unknown> | null;
  wmm_params?: Record<string, unknown> | null;
  cable_3d_params?: Record<string, unknown> | null;
  updated_at: string;
}

/* ── Export / import documents ── */

/** Rows carried by an export, per section. Present from version 2 onwards. */
export interface ProjectExportCounts {
  files: number;
  batch_folders: number;
  batch_sweep_axes: number;
  batch_run_parameters: number;
  runs: number;
  run_items: number;
}

/** A raw database row as exported — column names exactly as stored. */
export type ExportedRow = Record<string, unknown>;

/**
 * A whole project, as `GET /{id}/export` streams it and `POST /import` reads
 * it back. Version 1 carried only the `projects` row and the legacy
 * `project_data` blobs (`data`); version 2 adds every table beneath a project.
 *
 * Version is a plain number, not a literal, so a document written by a newer
 * build still type-checks on its way to the backend — which is the component
 * that decides whether it can read it.
 */
export interface ProjectExport {
  version: number;
  exported_at: string;
  /** App version that wrote the document (v2+). */
  app_version?: string;
  counts?: ProjectExportCounts;
  project: LocalProject;
  /** Raw `project_data` row (v2+), or null when the project never had one. */
  project_data?: ExportedRow | null;
  /** Legacy v1 shape, kept so a version-1 reader still finds the blobs. */
  data?: Partial<ProjectData>;
  files?: ExportedRow[];
  batch_folders?: ExportedRow[];
  batch_sweep_axes?: ExportedRow[];
  batch_run_parameters?: ExportedRow[];
  runs?: ExportedRow[];
  run_items?: ExportedRow[];
  /** Optional override honoured by `POST /import`. */
  name?: string;
}

/** Result of `POST /import`. Every id in the document is regenerated. */
export interface ImportResult {
  id: string;
  /** The name the project was actually given — `"X (imported)"` on a clash. */
  name: string;
  created_at: string;
  /** Version of the document that was read (1 or 2). */
  version: number;
  counts: ProjectExportCounts;
  /** Rows that could not be placed, e.g. a batch folder whose parent file was missing. */
  skipped: string[];
}

/** Outcome of a browser download triggered by this module. */
export interface DownloadResult {
  /** The name the file was saved under. */
  filename: string;
  bytes: number;
}

/* ── Project CRUD ── */

/** Create a new local project */
export async function createLocalProject(
  name: string,
  description: string
): Promise<LocalProject> {
  return post<LocalProject>(`${API_BASE}/`, { name, description });
}

/** Get all local projects, newest first */
export async function getLocalProjects(): Promise<LocalProject[]> {
  return get<LocalProject[]>(`${API_BASE}/`);
}

/** One project. */
export async function getLocalProject(id: string): Promise<LocalProject> {
  return get<LocalProject>(`${API_BASE}/${id}`);
}

/** Update project metadata (name, description, interface mode) */
export async function updateLocalProject(
  id: string,
  fields: Partial<Pick<LocalProject, "name" | "description" | "ui_mode">>
): Promise<LocalProject> {
  return patch<LocalProject>(`${API_BASE}/${id}`, fields);
}

/* ── Downloads ── */

/**
 * Filename out of a `Content-Disposition` header, or null.
 * Handles both `filename="x.json"` and RFC 5987 `filename*=UTF-8''x.json`.
 */
export function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const extended = /filename\*\s*=\s*[^']*''([^;]+)/i.exec(header);
  if (extended?.[1]) {
    try {
      return decodeURIComponent(extended[1].trim());
    } catch {
      return extended[1].trim();
    }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(header);
  return plain?.[1]?.trim() || null;
}

/** `"My Project / 2"` → `"My-Project-2"`, matching the backend's slug rule. */
function slugify(name: string): string {
  const slug = Array.from(name || "")
    .map((ch) => (/[a-zA-Z0-9\-_]/.test(ch) ? ch : "-"))
    .join("")
    .slice(0, 60);
  return slug || "project";
}

/** `20260922T152603Z` — the backend's `_utc_stamp()` format, so a fallback
 * filename is indistinguishable from the one the header would have given. */
function utcStamp(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}` +
    `T${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}Z`
  );
}

/** Hand a blob to the browser as a download, then release the object URL. */
function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  // Revoking synchronously can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * GET a streaming endpoint and save the body as a file.
 *
 * `lib/http.ts` parses every response as JSON, which would defeat the point of
 * a streamed export (and cannot represent a .db file at all), so this goes
 * through `fetch` directly — but a failure is still thrown as an `ApiError`,
 * so callers have one error type to render.
 */
async function downloadTo(
  path: string,
  fallbackName: string,
  /** Saved under this name whatever the response says. */
  preferredName?: string,
): Promise<DownloadResult> {
  let res: Response;
  try {
    res = await fetch(path, { method: "GET" });
  } catch (e) {
    throw new ApiError({
      status: 0,
      detail: e instanceof Error && e.message ? e.message : "Network request failed",
      body: null,
      url: path,
      method: "GET",
    });
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let body: unknown = text;
    let detail = "";
    try {
      body = JSON.parse(text) as unknown;
      const parsed = (body as { detail?: unknown })?.detail;
      if (typeof parsed === "string") detail = parsed;
    } catch {
      /* not JSON — fall through to the status line */
    }
    throw new ApiError({
      status: res.status,
      statusText: res.statusText,
      detail: detail || `${res.status} ${res.statusText || "Request failed"}`.trim(),
      body,
      url: path,
      method: "GET",
    });
  }

  const blob = await res.blob();
  const filename =
    preferredName ?? filenameFromDisposition(res.headers.get("Content-Disposition")) ?? fallbackName;
  saveBlob(blob, filename);
  return { filename, bytes: blob.size };
}

/* ── Export / Import ── */

/** Characters no common file system accepts in a name, plus control characters. */
// eslint-disable-next-line no-control-regex -- control characters are exactly what is being removed
const UNSAFE_FILENAME = /[<>:"/\\|?*\u0000-\u001f]+/g;
/** Names Windows reserves for devices, whatever the extension. */
const RESERVED_WINDOWS_NAME = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/**
 * `<project name>.emproj.json`, the name an exported project is saved under:
 * the project's own name with only the characters a file system refuses
 * replaced, so "North Sea / phase 2" becomes "North Sea - phase 2.emproj.json".
 */
export function projectExportFilename(projectName: string): string {
  let stem = (projectName ?? "")
    .replace(UNSAFE_FILENAME, " - ")
    .replace(/\s+/g, " ")
    .replace(/(?:\s*-\s*){2,}/g, " - ")
    .replace(/^[\s.-]+|[\s.-]+$/g, "")
    .slice(0, 120)
    .trim();
  if (!stem) stem = "Project";
  if (RESERVED_WINDOWS_NAME.test(stem)) stem = `${stem} project`;
  return `${stem}.emproj.json`;
}

/**
 * Download a whole project (version 2: files, batches, sweep axes, run
 * parameters, runs and run items).
 *
 * With `filename` the file is saved under that name. Otherwise it comes from
 * the response's `Content-Disposition` (`<slug>-<UTC stamp>.emproj.json`),
 * and `projectName` only builds a fallback if that header is missing (a proxy
 * can strip it).
 */
export async function exportProject(
  projectId: string,
  projectName?: string,
  options: { filename?: string } = {},
): Promise<DownloadResult> {
  return downloadTo(
    `${API_BASE}/${projectId}/export`,
    `${slugify(projectName ?? "project")}-${utcStamp()}.emproj.json`,
    options.filename,
  );
}

/** Save a project as `<project name>.emproj.json` — "Export project…". */
export async function exportProjectAsFile(projectId: string, projectName: string): Promise<DownloadResult> {
  return exportProject(projectId, projectName, { filename: projectExportFilename(projectName) });
}

/**
 * Import an export document. Versions 1 and 2 are both accepted.
 *
 * The body is the document verbatim, as JSON (not multipart), plus an optional
 * top-level `name` override. Every id is regenerated, so re-importing into the
 * same database is safe; a duplicate name becomes `"<name> (imported)"`.
 */
export async function importProject(
  document: ProjectExport,
  nameOverride?: string,
): Promise<ImportResult> {
  const body =
    nameOverride && nameOverride.trim()
      ? { ...document, name: nameOverride.trim() }
      : document;
  return post<ImportResult>(`${API_BASE}/import`, body);
}

/**
 * Read a `.emproj.json` the user picked and import it.
 *
 * A file that is not JSON fails here with a readable message rather than as a
 * 422 from the backend.
 */
export async function importProjectFile(
  file: File,
  nameOverride?: string,
): Promise<ImportResult> {
  const document = readProjectExport(await file.text(), file.name);
  try {
    return await importProject(document, nameOverride);
  } catch (error) {
    throw new ApiError({
      status: isApiError(error) ? error.status : 0,
      detail: importFailureMessage(error, file.name),
      body: isApiError(error) ? error.body : null,
      url: `${API_BASE}/import`,
      method: "POST",
    });
  }
}

/** The newest export format this build reads. */
export const EXPORT_FORMAT = 2;

/** Sections of a version-2 document that must be lists when present. */
const LIST_SECTIONS = ["files", "batch_folders", "batch_sweep_axes", "batch_run_parameters", "runs", "run_items"] as const;

function importProblem(detail: string): ApiError {
  return new ApiError({ status: 0, detail, body: null, url: `${API_BASE}/import`, method: "POST" });
}

/**
 * Parse and check the text of a file picked for import, before anything is
 * sent. Every failure is an `ApiError` whose message says what is wrong with
 * the file in plain words.
 */
export function readProjectExport(text: string, fileName: string): ProjectExport {
  if (!text.trim()) throw importProblem(`${fileName} is empty.`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw importProblem(`${fileName} is not a project export: it is not a JSON file.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw importProblem(`${fileName} is not a project export: it holds no project.`);
  }
  const doc = parsed as Record<string, unknown>;
  const project = doc.project;
  if (!project || typeof project !== "object" || Array.isArray(project)) {
    throw importProblem(`${fileName} is not a project export: it holds no project.`);
  }
  if (doc.version !== undefined && (typeof doc.version !== "number" || !Number.isInteger(doc.version))) {
    throw importProblem(`${fileName} is not a project export this app can read: its format number is missing.`);
  }
  const version = typeof doc.version === "number" ? doc.version : 1;
  if (version > EXPORT_FORMAT) {
    throw importProblem(
      `${fileName} was saved by a newer version of ElectroFISH (format ${version}). ` +
        `This one reads formats 1 and ${EXPORT_FORMAT}; update the app to import it.`,
    );
  }
  if (version < 1) {
    throw importProblem(`${fileName} is not a project export this app can read (format ${version}).`);
  }
  for (const key of LIST_SECTIONS) {
    if (doc[key] !== undefined && doc[key] !== null && !Array.isArray(doc[key])) {
      throw importProblem(`${fileName} is damaged: its "${key}" section is not a list.`);
    }
  }
  return doc as unknown as ProjectExport;
}

/** A readable reason an import failed, naming the file. */
export function importFailureMessage(error: unknown, fileName: string): string {
  const detail = error instanceof Error && error.message ? error.message : "";
  if (isApiError(error) && error.status === 0 && detail.startsWith(fileName)) return detail;
  if (isApiError(error) && error.status === 422) {
    return `${fileName} could not be read as a project export (${detail}).`;
  }
  if (isApiError(error) && error.status === 0) {
    return `The app's server did not answer, so ${fileName} was not imported. ${detail}`.trim();
  }
  return detail ? `${fileName} was not imported: ${detail}` : `${fileName} was not imported.`;
}

/** True for a file name the importer accepts (`.emproj.json`, or any `.json`). */
export function isProjectExportName(name: string): boolean {
  return /\.json$/i.test(name.trim());
}

/* ── Example project ── */

/** Result of `POST /example`: the new project, its files and the runs it started. */
export interface ExampleProjectResult extends LocalProject {
  files: string[];
  runs: string[];
  /** Whether a relief model was installed, so the bathymetry file and map were made. */
  bathymetry: boolean;
}

/** Create the example North Sea project and start its runs. */
export async function createExampleProject(): Promise<ExampleProjectResult> {
  return post<ExampleProjectResult>(`${API_BASE}/example`);
}
