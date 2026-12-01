import type {
  ProjectFile,
  FileCategory,
  FileSubType,
  FileData,
  FileParams,
} from "@/types/project-files";
import { get, post, put } from "./http";

const API_BASE = "/api/local-projects";

/* ── Boundary narrowing ──
 * `file_data` arrives as a parsed JSON body, genuinely `unknown` at this
 * point: the blob may have
 * been written by an older build, by an import, or by hand. Narrowing field by
 * field is the honest move — casting the body to `FileData` would silence the
 * compiler at exactly the spot where the data can surprise us. */

/** Coerce one params map, dropping nulls and stringifying numbers. */
function asFileParams(value: unknown): FileParams | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: FileParams = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (raw === null || raw === undefined) continue;
    /* Params are written as strings, but a hand-edited or imported blob can
       carry numbers/booleans; the forms only ever read strings. */
    out[key] = typeof raw === "string" ? raw : String(raw);
  }
  return out;
}

/** Coerce the chosen-unit map, keeping only non-empty string entries. */
function asUnitMap(value: unknown): Record<string, string> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, unit] of Object.entries(value as Record<string, unknown>)) {
    if (typeof unit === "string" && unit) out[key] = unit;
  }
  return out;
}

/** Narrow an arbitrary stored blob to `FileData`, keeping only known fields. */
export function asFileData(value: unknown): FileData {
  if (typeof value !== "object" || value === null) return {};
  const raw = value as Record<string, unknown>;
  const out: FileData = {};
  if (typeof raw.name === "string") out.name = raw.name;
  if (typeof raw.tag === "string") out.tag = raw.tag;
  if (typeof raw.magnetic === "boolean") out.magnetic = raw.magnetic;
  const params = asFileParams(raw.params);
  if (params) out.params = params;
  const units = asUnitMap(raw.units);
  if (units) out.units = units;
  return out;
}


export async function getLocalFiles(projectId: string): Promise<ProjectFile[]> {
  return get<ProjectFile[]>(`${API_BASE}/${projectId}/files`);
}

export async function createLocalFile(
  projectId: string,
  category: FileCategory,
  subType?: FileSubType
): Promise<ProjectFile> {
  return post<ProjectFile>(`${API_BASE}/${projectId}/files`, {
    category,
    sub_type: subType ?? null,
  });
}

export async function getLocalFileData(
  projectId: string,
  fileId: string
): Promise<FileData> {
  return asFileData(await get<unknown>(`${API_BASE}/${projectId}/files/${fileId}/data`));
}

export async function saveLocalFileData(
  projectId: string,
  fileId: string,
  data: FileData
): Promise<FileData> {
  return asFileData(
    await put<unknown>(`${API_BASE}/${projectId}/files/${fileId}/data`, data),
  );
}
