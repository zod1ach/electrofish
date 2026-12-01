/**
 * Batch mode API client functions.
 * Mirrors the backend batch_files.py endpoints.
 */

import type {
  BatchFolder,
  BatchRun,
  SweepParameter,
  LocationConfig,
  SweepConfig,
  BatchMode,
  CableSubType,
} from "@/types/project-files";

import { get, post } from "./http";
import type { SensitivityMode } from "./sensitivity";

const API_BASE = "/api/local-projects";

/* ── JSON column coercion ──
 * `base_params`, `sweep_config` and `location_config` are TEXT columns and the
 * backend hands them back as raw JSON strings, while `BatchFolder` types them as
 * objects. Parse them once, here, so nothing downstream has to guess. */

function parseJsonField<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string") return (value ?? fallback) as T;
  if (!value.trim()) return fallback;
  try {
    const parsed: unknown = JSON.parse(value);
    return (parsed ?? fallback) as T;
  } catch {
    return fallback;
  }
}

/** Normalise the JSON columns of a batch folder row returned by the API. */
function normalizeBatchFolder<T extends BatchFolder>(folder: T): T {
  return {
    ...folder,
    base_params: parseJsonField<Record<string, string>>(folder.base_params, {}),
    sweep_config: parseJsonField<SweepConfig>(folder.sweep_config, { parameters: [] }),
    location_config: parseJsonField<LocationConfig | undefined>(
      folder.location_config,
      undefined,
    ),
  };
}

/* ── Batch Folder CRUD ── */

/**
 * One parameter of a one-at-a-time batch: ± `percent` of the parent file's
 * value, or `low` and `high` as given. The backend works out and stores the
 * low, base and high values (`sweep_config.sensitivity`).
 */
export interface SensitivityParameterInput {
  key: string;
  label: string;
  unit: string;
  mode: SensitivityMode;
  percent?: number;
  low?: number;
  high?: number;
}

export interface CreateBatchInput {
  name: string;
  tag: string;
  parent_file_id: string;
  cable_model_type: CableSubType;
  batch_mode: BatchMode;
  sweep_parameters: SweepParameter[];
  location_config?: LocationConfig;
  /** Omitted: every combination of `sweep_parameters`. */
  design?: "every_combination" | "one_at_a_time";
  sensitivity_parameters?: SensitivityParameterInput[];
}

export async function createBatch(
  projectId: string,
  input: CreateBatchInput,
): Promise<BatchFolder> {
  return post<BatchFolder>(`${API_BASE}/${projectId}/batches`, input);
}

export async function getBatches(projectId: string): Promise<BatchFolder[]> {
  const folders = await get<BatchFolder[]>(`${API_BASE}/${projectId}/batches`);
  return folders.map(normalizeBatchFolder);
}

export async function getBatch(
  projectId: string,
  batchId: string,
): Promise<BatchFolder & { sweep_axes: unknown[] }> {
  const folder = await get<BatchFolder & { sweep_axes: unknown[] }>(
    `${API_BASE}/${projectId}/batches/${batchId}`,
  );
  return normalizeBatchFolder(folder);
}

/* ── Batch Run Queries ── */

export interface BatchRunsResponse {
  runs: BatchRun[];
  total: number;
  page: number;
  per_page: number;
}

export async function getBatchRuns(
  projectId: string,
  batchId: string,
  page = 1,
  perPage = 50,
  sort = "batch_run_number",
  order = "asc",
): Promise<BatchRunsResponse> {
  const params = new URLSearchParams({
    page: String(page),
    per_page: String(perPage),
    sort,
    order,
  });
  return get<BatchRunsResponse>(
    `${API_BASE}/${projectId}/batches/${batchId}/runs?${params}`,
  );
}

/* ── Tag Validation ── */

export async function checkTagUnique(
  projectId: string,
  tag: string,
): Promise<boolean> {
  try {
    const batches = await getBatches(projectId);
    return !batches.some((b) => b.tag === tag);
  } catch {
    return true;
  }
}
