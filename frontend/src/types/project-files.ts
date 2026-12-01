export type FileCategory = "cable" | "wmm" | "bathymetry";
export type CableSubType = "hvac" | "dc_bipole";
export type WMMSubType = "grid" | "line";
export type FileSubType = CableSubType | WMMSubType;

export interface ProjectFile {
  id: string;
  project_id: string;
  category: FileCategory;
  sub_type?: FileSubType;
  name: string;
  created_by?: string;
  created_at: string;
  updated_at: string;
  /* Batch mode fields (nullable — only set for batch-generated files) */
  batch_folder_id?: string;
  batch_run_number?: number;
  calc_peak_b_field?: number;
  calc_peak_e_field?: number;
  calc_status?: CalcStatus;
}

/**
 * Parameter values as they are persisted. The backend stores every entry of
 * `file_data.params` as a string, and the model forms read
 * and write strings, so the string map is the real shape — not `any`.
 */
export type FileParams = Record<string, string>;

/**
 * The `file_data` JSON blob carried by a project file.
 *
 * Every field is optional: a freshly created file has an empty blob, and a
 * blob written by an older build may be missing keys added since. Treat a
 * value parsed off the wire as `unknown` and run it through `asFileData` in
 * `lib/project-files.ts` rather than casting.
 */
/* A type alias, not an interface, on purpose: TypeScript gives an object-literal
   alias an implicit index signature, so a `FileData` can be handed to a consumer
   that takes the looser `Record<string, unknown>` (the Run Builder's
   `getFileData` prop) without a cast. An interface cannot. */
export type FileData = {
  name?: string;
  tag?: string;
  magnetic?: boolean;
  params?: FileParams;
  /**
   * The unit each parameter is shown and typed in, by key, when it is not the
   * stored unit. Presentation only: `params` are always in the stored unit.
   */
  units?: Record<string, string>;
};

/* ── Batch Mode Types ── */

export type BatchMode = "magnetic" | "non_magnetic" | "cable" | "location";
export type CalcStatus = "pending" | "running" | "completed" | "error";
export type BatchStatus = "created" | "generating" | "ready" | "error";

export interface SweepParameter {
  key: string;
  label: string;
  unit: string;
  min: number;
  max: number;
  step: number | null;
  values: number[];
}

export interface SweepConfig {
  parameters: SweepParameter[];
}

export interface DateSweepConfig {
  mode: "single" | "daily" | "monthly";
  start_date: string;
  end_date?: string;
  num_months?: number;
}

export interface LocationConfig {
  waypoints: { lat: number; lng: number }[];
  total_points: number;
  interpolation: "linear" | "great_circle";
  date_sweep?: DateSweepConfig;
}

export interface BatchFolder {
  id: string;
  project_id: string;
  parent_file_id: string;
  name: string;
  tag: string;
  cable_model_type: CableSubType;
  batch_mode: BatchMode;
  base_params: Record<string, string>;
  sweep_config: SweepConfig;
  location_config?: LocationConfig;
  total_runs: number;
  estimated_size_bytes: number;
  status: BatchStatus;
  created_at: string;
}

export interface BatchRun {
  file_id: string;
  name?: string;
  run_number: number;
  tag_path: string;
  params: Record<string, number>;
  calc_peak_b_field?: number;
  calc_peak_e_field?: number;
  calc_status: CalcStatus;
}

/* ── Discriminated union for tree node data ── */

export type TreeNodeData =
  | { kind: "file"; file: ProjectFile }
  | { kind: "batch-folder"; folder: BatchFolder; parentFile: ProjectFile }
  | { kind: "batch-file"; file: ProjectFile }
  | { kind: "run"; run: import("@/types/runs").RunSummary }
  /** Marker on the Runs folder itself, so the tree does not offer "add" on it. */
  | { kind: "runs-folder" };
