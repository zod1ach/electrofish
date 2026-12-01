/**
 * Run Builder types.
 *
 * Mirrors the backend `runs` / `run_items` tables and the `/api/local-projects/{pid}/runs`
 * request/response shapes.
 */

import type { PlotData } from "@/components/D3Plot";
import type { ViewRecipe } from "@/types/views";
import type { SensitivityAxis } from "@/lib/sensitivity";
import type {
  BatchMode,
  CableSubType,
  FileCategory,
  FileSubType,
  SweepConfig,
} from "@/types/project-files";

/* ── Enumerations ── */

export type RunStatus = "queued" | "running" | "done" | "error" | "cancelled";
export type RunItemStatus = "pending" | "running" | "done" | "error" | "cancelled";
export type RunInputKind = "file" | "batch";

/** Statuses a run can never leave. Mirrors `run_engine.TERMINAL_STATES`. */
export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = [
  "done",
  "error",
  "cancelled",
] as const;

export type AnalysisId =
  | "hvac-cross-section"
  | "dc-cross-section"
  | "dc-route-profile"
  | "dc-area-map"
  | "wmm-grid-map"
  | "wmm-line-profile"
  | "bathymetry-map"
  | "batch-sweep";

/* ── Options ── */

export type RunOptionValue = string | number | string[];
export type RunOptions = Record<string, RunOptionValue>;

/* ── Snapshots (the input data actually used by a run) ── */

/**
 * Snapshot of a project file. `params` is the raw string map stored in
 * `project_files.file_data.params` — for WMM files it also carries
 * `mode`, `coordinates` and `waypoints`.
 */
export interface FileSnapshot {
  kind?: "file";
  category?: FileCategory;
  sub_type?: FileSubType;
  name: string;
  tag: string;
  magnetic: boolean;
  params: Record<string, string>;
}

/** Snapshot of a batch folder. */
export interface BatchSnapshot {
  kind: "batch";
  name: string;
  tag: string;
  cable_model_type: CableSubType;
  batch_mode: BatchMode;
  total_runs: number;
  base_params: Record<string, string>;
  sweep_config: SweepConfig;
  parent_file_name: string;
}

export type RunSnapshot = FileSnapshot | BatchSnapshot;

/* ── Results ── */

/** Plots dict returned by the calculation endpoints, keyed by plot id. */
export type RunPlots = Record<string, PlotData>;

/**
 * One sample along a geographic route, stored in `runs.results.points`.
 * WMM line runs carry the field components; DC route profiles carry the
 * route, the Earth's field and the disturbance at the seabed and sea surface.
 */
export interface RoutePoint {
  lon: number;
  lat: number;
  /* wmm-line-profile */
  f?: number | null;
  h?: number | null;
  x?: number | null;
  y?: number | null;
  z?: number | null;
  d?: number | null;
  i?: number | null;
  /* dc-route-profile */
  distance_m?: number | null;
  /**
   * `bearing_deg` is the local route bearing at this sample
   * (degrees, 0 = north, clockwise) — constant when `bearing_mode` is
   * `"fixed"`. `slope_deg` tilts the cable axis, positive rising along the
   * route.
   */
  bearing_deg?: number | null;
  slope_deg?: number | null;
  /** Seabed (or ground) elevation, negative below sea level; water depth ≥ 0. */
  elevation_m?: number | null;
  water_depth_m?: number | null;
  /** The Earth's field at this sample, north / east / down. */
  earth_n_nT?: number | null;
  earth_e_nT?: number | null;
  earth_d_nT?: number | null;
  earth_field_nT?: number | null;
  declination_deg?: number | null;
  inclination_deg?: number | null;
  /** Angle between the cable and the horizontal field in plan, 0–90°. */
  field_angle_deg?: number | null;
  field_angle_3d_deg?: number | null;
  seabed_max_angle_deg?: number | null;
  seabed_width_m?: number | null;
  /** Height of the sea surface above the cable centre. */
  surface_height_m?: number | null;
  surface_max_deviation_deg?: number | null;
  surface_max_angle_deg?: number | null;
  surface_cable_field_nT?: number | null;
  /** Height above the cable centre of the seabed line, or of the rock over the cable. */
  seabed_level_m?: number | null;
  /** Largest |ΔF| (|B_total| − |B_earth|) across each level, nT. */
  seabed_max_anomaly_nT?: number | null;
  surface_max_anomaly_nT?: number | null;
  /** The sensor level: its height above the cable centre and what it sees. */
  sensor_height_m?: number | null;
  sensor_max_deviation_deg?: number | null;
  sensor_max_angle_deg?: number | null;
  sensor_cable_field_nT?: number | null;
  sensor_max_anomaly_nT?: number | null;
  /** How the cable is installed here, when the run sets it along the route. */
  cover_kind?: "buried" | "surface" | "berm" | null;
  /** Burial depth to the cable centre, or rock berm height, m. */
  cover_m?: number | null;
  /** Largest |B_total| / |B_earth| and direction change on the reference ring. */
  eval_max_ratio?: number | null;
  eval_max_angle_deg?: number | null;
  /* Earlier route profiles stored these instead. */
  max_perturbation?: number | null;
  max_cable_field_uT?: number | null;
  perturbation_at_eval?: number | null;
  cable_field_at_eval_uT?: number | null;
}

/** The relief model a route profile sampled the seabed from. */
export interface ReliefInfo {
  name: string;
  source?: string;
  citation?: string;
  doi?: string;
  license?: string;
  resolution_arcsec?: number;
  global?: boolean;
}

/**
 * What the route explorer needs beyond the stored plots and points: the
 * conductor layout (to draw a cross-section at any point of the route) and the
 * levels the corridors were taken at. `results.explorer` on a DC route profile.
 */
export interface RouteExplorerInfo {
  version: number;
  /** `[x, y, sign, radius]` per conductor, metres, cable frame. */
  layout: [number, number, number, number][];
  current_A: number;
  cable_config: string;
  buried: boolean;
  burial_depth_m: number;
  /** Height of the seabed line above the cable centre (negative under a surface-laid cable). */
  seabed_y_m: number;
  seabed_half_width_m: number;
  surface_half_width_m: number | null;
  angle_threshold_deg: number;
  has_depth: boolean;
  slope_source: "seabed" | "cable";
  relief: ReliefInfo | null;
  /** `[lon_min, lat_min, lon_max, lat_max]`. */
  route_bbox: [number, number, number, number];
  /** Keys of the corridor maps in `run.plots`. */
  corridors: string[];
  /** The seabed line changes along the route (burial, surface-laid, rock): `seabed_y_m` is its lowest. */
  variable_cover?: boolean;
  /** A third level, at a height above the seabed or a depth below the surface. */
  has_sensor?: boolean;
  sensor_reference?: "seabed" | "surface" | null;
  sensor_offset_m?: number | null;
  sensor_half_width_m?: number | null;
}

/** One stretch of the route in the summary by distance (`results.km_summary`). */
export interface RouteSummaryRow {
  from_km: number;
  to_km: number;
  samples: number;
  disturbed_m: number | null;
  width_mean_m: number | null;
  width_max_m: number | null;
  area_m2: number | null;
  seabed_max_angle_deg: number | null;
  seabed_max_anomaly_nT: number | null;
  water_depth_min_m?: number | null;
  water_depth_max_m?: number | null;
  land_m?: number | null;
  surface_max_deviation_deg?: number | null;
  surface_max_cable_field_nT?: number | null;
  surface_max_anomaly_nT?: number | null;
  sensor_max_deviation_deg?: number | null;
  sensor_max_cable_field_nT?: number | null;
  sensor_max_anomaly_nT?: number | null;
  installation?: string;
}

/**
 * `distance_to_level_uT`: level in µT (as the backend's `str(float(level))`,
 * e.g. `"1.0"`, `"10.0"`) → metres from the cable axis at which the radial
 * profile first falls below that level.
 *
 * `null` means the field never fell below the level inside `r_AC..r_max`;
 * a value equal to `r_AC` means it was already below it at the cable surface.
 */
export type DistanceToLevel = Record<string, number | null>;

/**
 * A value in the single-run `results` dict.
 *
 * Most keys are plain numbers, but the backend also returns
 * `b_norm_definition` (a sentence explaining the phasor norm),
 * `distance_to_level_uT` (a level → metres object) and `points`
 * (route samples).
 */
export type SingleRunResultValue =
  | number
  | string
  | boolean
  | null
  | RoutePoint[]
  | RouteSummaryRow[]
  | DistanceToLevel
  | RouteExplorerInfo;

/** Headline numbers returned by a single-run calculation, plus route `points`. */
export type SingleRunResults = Record<string, SingleRunResultValue>;

/** The route explorer block of a DC route profile, or null (older runs have none). */
export function routeExplorerInfo(results: RunResults | null | undefined): RouteExplorerInfo | null {
  const value = (results as SingleRunResults | null | undefined)?.explorer;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const info = value as RouteExplorerInfo;
  return Array.isArray(info.layout) && info.layout.length > 0 ? info : null;
}

/** The summary by distance of a route profile, or null for runs made before it. */
export function routeSummary(results: RunResults | null | undefined): RouteSummaryRow[] | null {
  const rows = (results as SingleRunResults | null | undefined)?.km_summary;
  return Array.isArray(rows) && rows.length > 0 ? (rows as RouteSummaryRow[]) : null;
}

/** Narrow `results.points` to route samples, or null when the run has none. */
export function routePoints(results: RunResults | null | undefined): RoutePoint[] | null {
  const points = (results as SingleRunResults | null | undefined)?.points;
  return Array.isArray(points) && points.length > 0 ? (points as RoutePoint[]) : null;
}

export interface BatchSeriesPoint {
  params: Record<string, number | string>;
  peak_b: number | null;
  peak_e: number | null;
  /**
   * Every finite scalar of the member's results (`distance_to_level_uT`
   * flattened to `distance_to_level_uT.<level>`). Absent on older runs.
   */
  metrics?: Record<string, number>;
  file_id?: string;
  run_number?: number;
  status?: RunItemStatus;
}

/** One sample of a location-batch transect. */
export interface LocationSummaryPoint {
  run_number: number | null;
  distance_km: number | null;
  distance_m: number | null;
  lat: number | null;
  lng: number | null;
  peak_b: number | null;
  peak_e: number | null;
  status?: RunItemStatus;
}

/** One WMM date of a location-batch transect. */
export interface LocationSummarySeries {
  date: string;
  label: string;
  points: LocationSummaryPoint[];
}

/**
 * Peak field along a location batch's transect, one series per WMM date.
 * Present on `results.location_summary` only when the batch swept lat/lng.
 */
export interface LocationSummary {
  x_key: "distance_km" | "run_number";
  x_label: string;
  series: LocationSummarySeries[];
}

/** Batch summary stored in `runs.results`. */
export interface BatchSummary {
  total: number;
  done: number;
  failed: number;
  /** Items that never started because the run was cancelled. */
  cancelled?: number;
  /** Worker threads the batch actually used. */
  workers?: number;
  peak_b_max: number | null;
  peak_b_min: number | null;
  peak_e_max?: number | null;
  peak_e_min?: number | null;
  swept_keys: string[];
  series: BatchSeriesPoint[];
  /** `"location"` when `location_summary` is filled in, else `"parameter"`. */
  summary_kind?: "location" | "parameter";
  location_summary?: LocationSummary | null;
  /** Present for a one-at-a-time (sensitivity) batch, copied from its `sweep_config`. */
  design?: "one_at_a_time";
  sensitivity?: SensitivityAxis[];
}

export type RunResults = SingleRunResults | BatchSummary;

/* ── Events (the Log tab, rebuilt from stored rows) ── */

/**
 * Event kinds emitted by `runs.build_events`, in the order they appear:
 * `queued`, `started`, then one per batch item, then exactly one terminal kind.
 */
export type RunEventKind =
  | "queued"
  | "started"
  | "item-done"
  | "item-failed"
  | "item-cancelled"
  | "finished"
  | "failed"
  | "cancelled";

/**
 * One line of a run's log, reconstructed server-side from persisted columns so
 * a run reviewed a week later reads exactly as it did while it ran.
 *
 * `at` is ISO-8601 with an explicit `+00:00` offset, or `null` when that stage
 * has no recorded time.
 */
export interface RunEvent {
  at: string | null;
  level: LogLevel;
  kind: RunEventKind;
  text: string;
}

/* ── Provenance ── */

/** Versions of the scientific packages the run was computed with. */
export interface ProvenancePackages {
  numpy?: string;
  scipy?: string;
  pygeomag?: string;
  pydantic?: string;
  fastapi?: string;
  [pkg: string]: string | undefined;
}

/** The geomagnetic model actually loaded, and its life span. */
export interface ProvenanceWmm {
  model: string;
  valid_from?: number | null;
  valid_to?: number | null;
  /** ISO `YYYY-MM-DD`, normalised by the backend from pygeomag's US-format string. */
  release_date?: string;
  /** pygeomag's own string (US month-first, e.g. `11/13/2024`), kept for the record. */
  release_date_raw?: string;
  /** Present instead of the rest when pygeomag could not be loaded. */
  error?: string;
}

/** Grid and window the calculation actually used, after defaults were applied. */
export interface ProvenanceWindow {
  /** Map mesh preset: "standard", "fine" or "ultra". */
  mesh?: string;
  /** Grid points per axis — only on older runs computed on a Cartesian grid. */
  grid_size?: number;
  x_min?: number;
  x_max?: number;
  y_min?: number;
  y_max?: number;
  r_max?: number;
  /** Only for the HVAC analyses. */
  z_pos?: number | null;
}

/**
 * Everything needed to reproduce a run, written when it starts (so it is
 * visible while it is still running) and completed when it finishes.
 */
export interface RunProvenance {
  app_version: string;
  python: string;
  platform: string;
  packages: ProvenancePackages;
  wmm: ProvenanceWmm;
  analysis: AnalysisId | string;
  N_calc: number | null;
  batch_workers: number;
  /** Options as the user submitted them, minus the UI-only subset picker. */
  requested_options: RunOptions;
  /** Params model field values after defaults and option overrides. */
  resolved_inputs?: Record<string, unknown>;
  resolved_window?: ProvenanceWindow;
  /** `DD/MM/YYYY` actually used for the WMM lookup, when the analysis has one. */
  resolved_date?: string;
  endpoint?: string;
  /** Physical-plausibility warnings from `param_defs.geometry_warnings`. */
  geometry_warnings: string[];
  recorded_at: string;
}

/* ── Rows ── */

/** Light run row as returned by `GET /runs` (no `plots`, no `input_snapshot`). */
export interface RunSummary {
  id: string;
  project_id: string;
  name: string;
  input_kind: RunInputKind;
  input_id: string;
  input_label: string;
  secondary_input_id: string | null;
  analysis: AnalysisId;
  options: RunOptions;
  status: RunStatus;
  progress_done: number;
  progress_total: number;
  error_message: string | null;
  /**
   * Optional on a light row: the list endpoint selects an explicit
   * column list that leaves `results` out. Only `GET /runs/{id}` fills it.
   */
  results?: RunResults | null;
  endpoint: string | null;
  duration_ms: number | null;
  /** ISO-8601 with an explicit `+00:00` offset. */
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  /** How many derived-view recipes this run has stored. */
  views_count?: number;
  /** Free-text notes. `null` when never set or cleared. */
  notes?: string | null;
  /** True once a stop has been asked for and before the run reaches a terminal state. */
  cancel_requested?: boolean;
  /** Whether `GET /runs/{id}` would return a `provenance` object. */
  has_provenance?: boolean;
}

/** Full run row as returned by `GET /runs/{run_id}`. */
export interface Run extends RunSummary {
  input_snapshot: RunSnapshot | null;
  secondary_snapshot: FileSnapshot | null;
  plots: RunPlots | null;
  results?: RunResults | null;
  /** Persisted derived-view recipes; recomputed from `plots` on load. */
  views?: ViewRecipe[] | null;
  /** Reproducibility record, written at run start. */
  provenance?: RunProvenance | null;
  /** Server-rebuilt log lines. */
  events?: RunEvent[];
  /**
   * Column names whose stored JSON could not be parsed back (`"results"`,
   * `"plots"`). Present only on a corrupt row, which degrades instead of
   * failing the poller.
   */
  unreadable?: string[];
}

/** Response of `POST /runs/{id}/cancel`. */
export interface CancelRunResponse {
  id: string;
  status: RunStatus;
  /**
   * False when the run was already terminal — `message` then explains that,
   * and the UI should render it rather than treating it as a failure.
   */
  cancel_requested: boolean;
  message: string;
}

/** Body of `PATCH /runs/{id}`. At least one field must be present. */
export interface RunPatchInput {
  /** Trimmed, 1–200 characters. */
  name?: string;
  /** Trimmed, at most 5000 characters; `""` clears the notes. */
  notes?: string;
}

/** One file of a batch run (`run_items`). */
export interface RunItem {
  id: number;
  run_id: string;
  file_id: string;
  run_number: number | null;
  params: Record<string, number | string>;
  peak_b: number | null;
  peak_e: number | null;
  /** Every finite scalar of the item's results; `{}` for items stored before metrics. */
  metrics?: Record<string, number>;
  status: RunItemStatus;
  error_message: string | null;
  duration_ms: number | null;
  started_at?: string | null;
  finished_at?: string | null;
}

/* ── Request body for POST /runs ── */

export interface RunCreateInput {
  name: string;
  input_kind: RunInputKind;
  input_id: string;
  input_label: string;
  secondary_input_id?: string | null;
  analysis: AnalysisId;
  options: RunOptions;
  input_snapshot: RunSnapshot;
  secondary_snapshot?: FileSnapshot | null;
  file_ids?: string[] | null;
}

/* ── Client-side log ── */

export type LogLevel = "info" | "warn" | "error";

export interface LogEntry {
  /** ISO timestamp. */
  at: string;
  level: LogLevel;
  message: string;
}
