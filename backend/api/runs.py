"""
Run Builder endpoints — create, list, poll, annotate, cancel and delete runs,
and compute one of a run's plots again with some inputs changed (`/replot`).

Mounted under /api/local-projects, so the paths are
`/api/local-projects/{project_id}/runs...`. Execution happens on a daemon
thread (see `run_engine.execute_run`); the client polls `GET /{run_id}`.

Two things to know before editing a query here:

* **Never `SELECT *`.** The `plots` column holds megabytes (2.4 MB on one row
  of the dev database, 8.4 MB across fifteen runs) and may live on a
  cloud-synced folder. The tree refresh, every `PATCH /views` and every
  `DELETE` have no use for it, so reading it there would only throw it away.
  Every statement below names its columns, and only `GET /{run_id}` names
  `plots`.
* **A stored row that will not parse must not 500.** The poller hits
  `GET /{run_id}` once a second; a single bad row would otherwise make that
  endpoint fail forever with no way back. `_row_to_full` degrades to
  `results = null` plus an explanatory `error_message` instead.
"""

import json
import math
import sqlite3
import threading
import time
import uuid
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, field_validator

from .local_projects import get_db
from .logging_setup import get_logger
from .run_engine import (
    ANALYSES,
    LINE_MAX_SAMPLES,
    POINTS_MAX,
    TERMINAL_STATES,
    RunError,
    _now_iso,
    build_single,
    compact_plots,
    decode_plots,
    execute_run,
    sanitise,
)
from .run_engine import line_values as engine_line_values
from .run_engine import point_values as engine_point_values

router = APIRouter()
log = get_logger(__name__)

#: Free-text notes a user attaches to a run. Generous, but bounded so a
#: pasted log cannot bloat every list response.
MAX_NOTES_LENGTH = 5000


# ── Pydantic models ─────────────────────────────────────────────────

class RunCreate(BaseModel):
    name: str = Field(min_length=1, max_length=200)
    input_kind: str
    input_id: str = Field(min_length=1, max_length=200)
    input_label: str = Field(default="", max_length=300)
    secondary_input_id: str | None = Field(default=None, max_length=200)
    analysis: str
    options: dict[str, Any] = Field(default_factory=dict)
    input_snapshot: dict[str, Any] = Field(default_factory=dict)
    secondary_snapshot: dict[str, Any] | None = None
    file_ids: list[str] | None = Field(default=None, max_length=500)
    notes: str | None = Field(default=None, max_length=MAX_NOTES_LENGTH)

    @field_validator("input_kind")
    @classmethod
    def validate_input_kind(cls, v: str) -> str:
        if v not in ("file", "batch"):
            raise ValueError("input_kind must be 'file' or 'batch'")
        return v

    @field_validator("analysis")
    @classmethod
    def validate_analysis(cls, v: str) -> str:
        if v not in ANALYSES:
            raise ValueError(f"analysis must be one of: {', '.join(sorted(ANALYSES))}")
        return v


class RunUpdate(BaseModel):
    """Rename / annotate an existing run.

    Both fields are optional so the client can debounce them independently, the
    same way `PATCH /views` is debounced. Sending neither is a 400 rather than a
    silent no-op, because it almost always means a typo in the body.
    """
    name: str | None = Field(default=None, min_length=1, max_length=200)
    notes: str | None = Field(default=None, max_length=MAX_NOTES_LENGTH)

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        text = v.strip()
        if not text:
            raise ValueError("name must not be blank")
        return text

    @field_validator("notes")
    @classmethod
    def validate_notes(cls, v: str | None) -> str | None:
        return None if v is None else v.strip()


# Derived-view recipe kinds (the Plot Tools in the frontend). The rest of
# each recipe is tool-specific and stored verbatim.
VIEW_KINDS = {"slice", "threshold", "compare-lines", "compare-diff", "compare-side"}
MAX_VIEWS = 50


class ViewsUpdate(BaseModel):
    views: list[Any] = Field(default_factory=list, max_length=MAX_VIEWS)

    @field_validator("views")
    @classmethod
    def validate_views(cls, v: list) -> list:
        for index, item in enumerate(v):
            where = f"views[{index}]"
            if not isinstance(item, dict):
                raise ValueError(f"{where} must be an object")
            if not isinstance(item.get("id"), str) or not item["id"].strip():
                raise ValueError(f"{where}.id must be a non-empty string")
            if item.get("kind") not in VIEW_KINDS:
                raise ValueError(
                    f"{where}.kind must be one of: {', '.join(sorted(VIEW_KINDS))}"
                )
            if not isinstance(item.get("source"), str) or not item["source"].strip():
                raise ValueError(f"{where}.source must be a non-empty string")
        return v


# ── Column lists (never SELECT *) ───────────────────────────────────

#: Scalar columns returned by every endpoint. No blobs here.
_LIGHT_COLUMNS = (
    "id", "project_id", "name", "input_kind", "input_id", "input_label",
    "secondary_input_id", "analysis", "status", "progress_done", "progress_total",
    "error_message", "endpoint", "duration_ms", "created_at", "started_at",
    "finished_at", "notes", "cancel_requested",
)

#: `options` and `views` are small JSON (a handful of keys, at most 50 recipes);
#: `provenance` is a few hundred bytes. `plots`, `input_snapshot` and
#: `secondary_snapshot` are the expensive ones and are read only where needed.
_LIGHT_SELECT = ", ".join(_LIGHT_COLUMNS + ("options", "views", "provenance"))

_FULL_SELECT = ", ".join(
    _LIGHT_COLUMNS
    + ("options", "views", "provenance", "input_snapshot", "secondary_snapshot",
       "results", "plots", "plots_encoding")
)

#: Just enough to decide what to do with a run without touching its blobs.
_STATE_SELECT = "id, status, input_kind, progress_done, progress_total"

_UNREADABLE = (
    "This run's stored results could not be read back (the row is corrupt). "
    "Re-run it to compute again."
)


# ── Helpers ─────────────────────────────────────────────────────────

def _parse_json(raw, fallback=None):
    if raw is None or raw == "":
        return fallback
    if isinstance(raw, (dict, list)):
        return raw
    if isinstance(raw, (bytes, bytearray, memoryview)):
        try:
            raw = bytes(raw).decode("utf-8")
        except UnicodeDecodeError:
            return fallback
    try:
        return json.loads(raw)
    except (ValueError, TypeError):
        return fallback


_SENTINEL = object()


def _parse_json_strict(raw):
    """Like `_parse_json` but distinguishes "absent" from "would not parse"."""
    if raw is None or raw == "":
        return None
    if isinstance(raw, (dict, list)):
        return raw
    if isinstance(raw, (bytes, bytearray, memoryview)):
        try:
            raw = bytes(raw).decode("utf-8")
        except UnicodeDecodeError:
            return _SENTINEL
    try:
        return json.loads(raw)
    except (ValueError, TypeError):
        return _SENTINEL


def _views(data: dict) -> list:
    """Stored derived-view recipes, always a list."""
    parsed = _parse_json(data.get("views"), [])
    return parsed if isinstance(parsed, list) else []


def _row_to_light(row: sqlite3.Row) -> dict:
    """Run row without the heavy `plots` / `input_snapshot` columns."""
    data = dict(row)
    light = {k: data.get(k) for k in _LIGHT_COLUMNS}
    light["cancel_requested"] = bool(light.get("cancel_requested"))
    light["options"] = _parse_json(data.get("options"), {})
    light["views_count"] = len(_views(data))
    light["has_provenance"] = bool(data.get("provenance"))
    return light


def _row_to_full(row: sqlite3.Row) -> dict:
    data = dict(row)
    full = {k: data.get(k) for k in _LIGHT_COLUMNS}
    full["cancel_requested"] = bool(full.get("cancel_requested"))
    full["options"] = _parse_json(data.get("options"), {})
    full["input_snapshot"] = _parse_json(data.get("input_snapshot"), {})
    full["secondary_snapshot"] = _parse_json(data.get("secondary_snapshot"), None)
    full["provenance"] = _parse_json(data.get("provenance"), None)
    full["has_provenance"] = full["provenance"] is not None
    full["views"] = _views(data)
    full["views_count"] = len(full["views"])

    # A row that will not parse degrades instead of 500-ing the poller.
    unreadable = []
    results = _parse_json_strict(data.get("results"))
    if results is _SENTINEL:
        unreadable.append("results")
        results = None
    plots_text = decode_plots(data.get("plots"), data.get("plots_encoding"))
    plots = _parse_json_strict(plots_text)
    if plots is _SENTINEL:
        unreadable.append("plots")
        plots = None
    full["results"] = results
    full["plots"] = plots
    if unreadable:
        log.error("run %s has unreadable %s", data.get("id"), " and ".join(unreadable))
        full["error_message"] = full.get("error_message") or _UNREADABLE
        full["unreadable"] = unreadable
    return full


def _row_to_item(row: sqlite3.Row) -> dict:
    data = dict(row)
    data["params"] = _parse_json(data.get("params"), {})
    # Items stored before metrics were recorded read as an empty dict.
    metrics = _parse_json(data.get("metrics"), {})
    data["metrics"] = metrics if isinstance(metrics, dict) else {}
    return data


def _get_run_row(conn: sqlite3.Connection, project_id: str, run_id: str,
                 columns: str = _LIGHT_SELECT) -> sqlite3.Row:
    row = conn.execute(
        f"SELECT {columns} FROM runs WHERE id = ? AND project_id = ?",
        (run_id, project_id),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Run not found")
    return row


def _run_state(conn: sqlite3.Connection, project_id: str, run_id: str) -> dict:
    """Status-only read — the cheap check before a cancel or a delete."""
    row = conn.execute(
        f"SELECT {_STATE_SELECT} FROM runs WHERE id = ? AND project_id = ?",
        (run_id, project_id),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Run not found")
    return dict(row)


# ── Review-mode log ─────────────────────────────────────────────────

_ANALYSIS_LABELS = {
    "hvac-cross-section": "HVAC cross-section",
    "dc-cross-section": "DC cross-section",
    "dc-route-profile": "DC route profile",
    "dc-area-map": "DC area map",
    "wmm-grid-map": "Geomagnetic grid map",
    "wmm-line-profile": "Geomagnetic route profile",
    "bathymetry-map": "Bathymetry map",
    "batch-sweep": "Batch field sweep",
}


def _seconds(duration_ms) -> str:
    if duration_ms is None:
        return ""
    try:
        return f"{float(duration_ms) / 1000.0:.2f} s"
    except (TypeError, ValueError):
        return ""


def build_events(run: dict, items: list) -> list:
    """Rebuild the Log tab from the stored rows.

    Every line below comes from a column that is already persisted, rather
    than from the browser's memory, which means a run reviewed a week later
    reads exactly as it did while it ran.

    Each event is `{at, level, kind, text}` with `at` an ISO-8601 timestamp
    (UTC, explicit offset) or null when that stage has no recorded time.
    """
    analysis = _ANALYSIS_LABELS.get(run.get("analysis"), run.get("analysis") or "run")
    events = [{
        "at": run.get("created_at"),
        "level": "info",
        "kind": "queued",
        "text": f"Queued {analysis} for {run.get('input_label') or run.get('name')}",
    }]

    if run.get("started_at"):
        endpoint = run.get("endpoint")
        text = "Started"
        if run.get("input_kind") == "batch":
            text = f"Started {run.get('progress_total') or 0} batch item(s)"
        if endpoint:
            text = f"{text} via {endpoint}"
        events.append({
            "at": run["started_at"], "level": "info", "kind": "started", "text": text,
        })

    for item in items or []:
        status = item.get("status")
        number = item.get("run_number")
        label = f"Run #{number}" if number is not None else f"Item {item.get('file_id')}"
        duration = _seconds(item.get("duration_ms"))
        if status == "done":
            peak = item.get("peak_b")
            peak_text = f", peak |B| {peak:.4g} uT" if isinstance(peak, (int, float)) else ""
            events.append({
                "at": item.get("finished_at"),
                "level": "info",
                "kind": "item-done",
                "text": f"{label} done{f' in {duration}' if duration else ''}{peak_text}",
            })
        elif status == "error":
            events.append({
                "at": item.get("finished_at"),
                "level": "error",
                "kind": "item-failed",
                "text": f"{label} failed: {item.get('error_message') or 'unknown error'}",
            })
        elif status == "cancelled":
            events.append({
                "at": item.get("finished_at"),
                "level": "warn",
                "kind": "item-cancelled",
                "text": f"{label} cancelled before it started",
            })

    status = run.get("status")
    if status in TERMINAL_STATES:
        duration = _seconds(run.get("duration_ms"))
        suffix = f" in {duration}" if duration else ""
        if status == "done":
            events.append({
                "at": run.get("finished_at"), "level": "info", "kind": "finished",
                "text": f"Finished{suffix}",
            })
        elif status == "cancelled":
            events.append({
                "at": run.get("finished_at"), "level": "warn", "kind": "cancelled",
                "text": f"Cancelled{suffix}; completed items were kept",
            })
        else:
            events.append({
                "at": run.get("finished_at"), "level": "error", "kind": "failed",
                "text": f"Failed{suffix}: {run.get('error_message') or 'unknown error'}",
            })

    return events


# ── Endpoints ───────────────────────────────────────────────────────

@router.post("/{project_id}/runs", status_code=201)
def create_run(project_id: str, body: RunCreate):
    """Queue a run and start it on a background thread."""
    options = dict(body.options or {})
    if body.file_ids:
        options["subset_file_ids"] = list(body.file_ids)

    run_id = uuid.uuid4().hex
    # Written explicitly rather than left to the column default: SQLite's
    # `datetime('now')` produces a naive timestamp the browser would read as
    # local time.
    created_at = _now_iso()
    with get_db() as conn:
        conn.execute(
            """INSERT INTO runs (id, project_id, name, input_kind, input_id, input_label,
                                 secondary_input_id, analysis, options, input_snapshot,
                                 secondary_snapshot, notes, status, progress_done,
                                 progress_total, cancel_requested, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?, 0, ?)""",
            (
                run_id,
                project_id,
                body.name,
                body.input_kind,
                body.input_id,
                body.input_label or body.name,
                body.secondary_input_id,
                body.analysis,
                json.dumps(options),
                json.dumps(body.input_snapshot or {}),
                json.dumps(body.secondary_snapshot) if body.secondary_snapshot else None,
                body.notes,
                1,
                created_at,
            ),
        )
        conn.commit()
        row = _get_run_row(conn, project_id, run_id)
        light = _row_to_light(row)

    threading.Thread(target=execute_run, args=(run_id,), daemon=True).start()
    return light


@router.get("/{project_id}/runs")
def list_runs(project_id: str):
    """Light run rows for the project, newest first. Reads no blob columns."""
    with get_db() as conn:
        rows = conn.execute(
            f"""SELECT {_LIGHT_SELECT} FROM runs
                 WHERE project_id = ?
                 ORDER BY created_at DESC, rowid DESC""",
            (project_id,),
        ).fetchall()
    return [_row_to_light(r) for r in rows]


#: Headline results the project summary lists, whatever the analysis. Scalars
#: plus the small distance-to-level object; never a route's `points`, a
#: batch's `series` or the route explorer block.
SUMMARY_RESULT_KEYS = (
    # HVAC cross-section
    "max_bfield_uT", "max_efield_Vm", "distance_to_level_uT", "r_max_m",
    # DC cross-section (`max_bipole_uT` on runs stored before `max_cable_uT`)
    "max_cable_uT", "max_bipole_uT", "max_angle_seabed_deg", "max_angle_deg",
    # DC route profile
    "seabed_width_max_m", "seabed_max_angle_deg", "surface_max_deviation_deg",
    "surface_max_angle_deg", "total_distance_km", "disturbed_length_km", "disturbed_area_m2",
    "seabed_max_anomaly_nT", "surface_max_anomaly_nT",
    # DC area map
    "surface_deviation_max_deg", "surface_field_max_nT", "seabed_angle_max_deg",
    # WMM grid and line
    "f_max", "f_min", "h_max", "h_min", "total_points",
    # Bathymetry map
    "elevation_min_m", "elevation_max_m", "water_depth_max_m", "sea_fraction_pct",
    # Batch sweeps
    "total", "done", "failed", "cancelled",
    "peak_b_max", "peak_b_min", "peak_e_max", "peak_e_min",
    # Any map
    "mesh_preset",
)


def _summary_value(value):
    """A value the summary may carry: a finite scalar, or a level -> metres map."""
    if value is None or isinstance(value, (bool, str)):
        return value
    if isinstance(value, (int, float)):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {
            str(k): (v if isinstance(v, (int, float)) and not isinstance(v, bool)
                     and math.isfinite(v) else None)
            for k, v in list(value.items())[:16]
        }
    return None


def summary_results(raw) -> dict:
    """The `SUMMARY_RESULT_KEYS` present in a stored `results` column."""
    results = _parse_json(raw, None)
    if not isinstance(results, dict):
        return {}
    return {
        key: _summary_value(results[key])
        for key in SUMMARY_RESULT_KEYS
        if key in results
    }


@router.get("/{project_id}/runs/summary")
def runs_summary(project_id: str):
    """Every run of the project with its headline numbers, newest first.

    The light row of `GET /runs` plus `summary`: the `SUMMARY_RESULT_KEYS`
    found in the run's `results`. Reads `results`, never `plots`. Declared
    before `GET /{run_id}`, which would otherwise take "summary" for a run id.
    """
    with get_db() as conn:
        rows = conn.execute(
            f"""SELECT {_LIGHT_SELECT}, results FROM runs
                 WHERE project_id = ?
                 ORDER BY created_at DESC, rowid DESC""",
            (project_id,),
        ).fetchall()
    out = []
    for row in rows:
        light = _row_to_light(row)
        light["summary"] = summary_results(row["results"])
        out.append(light)
    return out


@router.get("/{project_id}/runs/{run_id}")
def get_run(project_id: str, run_id: str):
    """Full run including plots, snapshots, results, provenance and the log."""
    with get_db() as conn:
        row = _get_run_row(conn, project_id, run_id, _FULL_SELECT)
        full = _row_to_full(row)
        items = []
        if full.get("input_kind") == "batch":
            items = [
                dict(r) for r in conn.execute(
                    """SELECT run_number, file_id, status, error_message, duration_ms,
                              peak_b, peak_e, started_at, finished_at
                         FROM run_items WHERE run_id = ?
                        ORDER BY run_number ASC, id ASC""",
                    (run_id,),
                ).fetchall()
            ]
        full["events"] = build_events(full, items)
        return full


@router.get("/{project_id}/runs/{run_id}/items")
def get_run_items(project_id: str, run_id: str):
    """Batch items for a run, ordered by run number."""
    with get_db() as conn:
        _run_state(conn, project_id, run_id)
        rows = conn.execute(
            """SELECT id, run_id, file_id, run_number, params, peak_b, peak_e, metrics,
                      status, error_message, duration_ms, started_at, finished_at
                 FROM run_items WHERE run_id = ?
                ORDER BY run_number ASC, id ASC""",
            (run_id,),
        ).fetchall()
        return [_row_to_item(r) for r in rows]


@router.patch("/{project_id}/runs/{run_id}")
def update_run(project_id: str, run_id: str, body: RunUpdate):
    """Rename a run and/or replace its notes."""
    if body.name is None and body.notes is None:
        raise HTTPException(400, "Provide at least one of 'name' or 'notes'")
    assignments = []
    values = []
    if body.name is not None:
        assignments.append("name = ?")
        values.append(body.name)
    if body.notes is not None:
        assignments.append("notes = ?")
        values.append(body.notes or None)
    values.extend([run_id, project_id])
    with get_db() as conn:
        _run_state(conn, project_id, run_id)
        conn.execute(
            f"UPDATE runs SET {', '.join(assignments)} WHERE id = ? AND project_id = ?",
            values,
        )
        conn.commit()
        return _row_to_light(_get_run_row(conn, project_id, run_id))


@router.patch("/{project_id}/runs/{run_id}/views")
def update_run_views(project_id: str, run_id: str, body: ViewsUpdate):
    """Replace the run's derived-view recipes (Plot Tools). Data is not stored —
    each view is recomputed on the client from the run's plots."""
    views = list(body.views)
    with get_db() as conn:
        _run_state(conn, project_id, run_id)
        conn.execute(
            "UPDATE runs SET views = ? WHERE id = ? AND project_id = ?",
            (json.dumps(views), run_id, project_id),
        )
        conn.commit()
    return {"views": views}


class LineRequest(BaseModel):
    """A straight line on a run's cross-section maps, in plot metres."""
    x0: float
    y0: float
    x1: float
    y1: float
    samples: int = Field(default=400, ge=2, le=LINE_MAX_SAMPLES)


@router.post("/{project_id}/runs/{run_id}/line")
def run_line_values(project_id: str, run_id: str, body: LineRequest):
    """Exact field values along a line drawn on a run's maps.

    Re-evaluates the run's own model (same inputs and options) at each sample
    point instead of interpolating the stored map, so a "cable centre to the
    edge" profile is exact whatever the map mesh. Single HVAC and DC
    cross-section runs only. Nothing is written to the database.
    """
    with get_db() as conn:
        row = _get_run_row(
            conn, project_id, run_id, "analysis, input_kind, options, input_snapshot",
        )
    if row["input_kind"] == "batch":
        raise HTTPException(400, "Line extraction works on single-file runs, not batches")
    try:
        return engine_line_values(
            row["analysis"],
            _parse_json(row["input_snapshot"], {}),
            _parse_json(row["options"], {}),
            body.x0, body.y0, body.x1, body.y1, body.samples,
        )
    except RunError as exc:
        raise HTTPException(400, str(exc)) from exc


class PointsRequest(BaseModel):
    """Points on a run's cross-section maps, ``[[x, y], ...]`` in plot metres.

    The count, each pair's length and finiteness are checked by the endpoint
    and the engine, which answer in words: a validation error here would echo
    the input, and a NaN in it cannot be written back as JSON.
    """
    points: list[list[float]] = Field(min_length=1)


@router.post("/{project_id}/runs/{run_id}/points")
def run_point_values(project_id: str, run_id: str, body: PointsRequest):
    """Exact field values at a list of points on a run's maps.

    The same evaluation as `/line` — the run's own model, inputs and options,
    not the stored map interpolated — at points given one by one. Every
    quantity the line export returns comes back, null at a point inside a
    conductor, which is also flagged in `inside`. Single HVAC and DC
    cross-section runs only, at most `POINTS_MAX` points. Nothing is written
    to the database.
    """
    if len(body.points) > POINTS_MAX:
        raise HTTPException(400, f"At most {POINTS_MAX} points can be evaluated at once")
    with get_db() as conn:
        row = _get_run_row(
            conn, project_id, run_id, "analysis, input_kind, options, input_snapshot",
        )
    if row["input_kind"] == "batch":
        raise HTTPException(400, "Values at points work on single-file runs, not batches")
    try:
        return engine_point_values(
            row["analysis"],
            _parse_json(row["input_snapshot"], {}),
            _parse_json(row["options"], {}),
            body.points,
        )
    except RunError as exc:
        raise HTTPException(400, str(exc)) from exc


#: Bounds on what a re-plot may change, so a request stays a few kilobytes.
REPLOT_MAX_KEYS = 100
REPLOT_MAX_VALUE = 500


class ReplotRequest(BaseModel):
    """One plot of a run, with some of the run's inputs changed.

    `params` are laid over the file parameters the run used (the same string
    form a project file stores them in) and `options` over its run options.
    """
    plot: str = Field(min_length=1, max_length=200)
    params: dict[str, str] = Field(default_factory=dict)
    options: dict[str, Any] = Field(default_factory=dict)

    @field_validator("params", "options")
    @classmethod
    def validate_overrides(cls, v: dict) -> dict:
        if len(v) > REPLOT_MAX_KEYS:
            raise ValueError(f"at most {REPLOT_MAX_KEYS} values may be changed")
        for key, value in v.items():
            if len(key) > 100 or len(str(value)) > REPLOT_MAX_VALUE:
                raise ValueError(f"'{key[:100]}' is too long")
        return v


def _plot_refs(plot: dict) -> set[str]:
    """Plots another plot takes its values from (`z_ref`, also on its isolines)."""
    refs = set()
    if isinstance(plot.get("z_ref"), dict):
        refs.add(plot["z_ref"].get("plot"))
    for iso in plot.get("isolines") or []:
        if isinstance(iso, dict) and isinstance(iso.get("z_ref"), dict):
            refs.add(iso["z_ref"].get("plot"))
    return {ref for ref in refs if isinstance(ref, str)}


@router.post("/{project_id}/runs/{run_id}/replot")
def replot_run(project_id: str, run_id: str, body: ReplotRequest):
    """One of a run's plots, computed again with some of its inputs changed.

    The figure editor draws a plot for a report or a paper this way — another
    current, a wider window, a finer mesh — without touching the file or the
    run: the run's own snapshot and options are copied, the changes laid over
    them, and the analysis computed in-process. Nothing is written to the
    database. Single-file runs only. The response holds the plot and any plot
    it takes its values from (`z_ref`), as `GET /{run_id}` would send them.
    """
    with get_db() as conn:
        row = _get_run_row(
            conn, project_id, run_id,
            "analysis, input_kind, options, input_snapshot, secondary_snapshot",
        )
    if row["input_kind"] == "batch":
        raise HTTPException(400, "A figure can be recomputed for a single-file run, not a batch")
    snapshot = _parse_json(row["input_snapshot"], {}) or {}
    params = {**(snapshot.get("params") or {}), **body.params}
    options = {**(_parse_json(row["options"], {}) or {}), **body.options}
    secondary = _parse_json(row["secondary_snapshot"], {}) or {}
    try:
        _endpoint, result = build_single(
            row["analysis"], {**snapshot, "params": params}, secondary, options,
        )
    except (RunError, ValueError) as exc:
        raise HTTPException(400, str(exc)) from exc
    plots = compact_plots(result.get("plots") or {})
    plot = plots.get(body.plot)
    if not isinstance(plot, dict):
        raise HTTPException(404, f"These settings do not produce the plot '{body.plot}'")
    sent = {body.plot: plot}
    for ref in _plot_refs(plot):
        if isinstance(plots.get(ref), dict):
            sent[ref] = plots[ref]
    return {"plot": body.plot, "plots": sanitise(sent)}


@router.post("/{project_id}/runs/{run_id}/cancel")
def cancel_run(project_id: str, run_id: str):
    """Ask a queued or running run to stop.

    Cancellation is cooperative: the flag is set here and the engine notices it
    between batch items, or before it starts. A single calculation already
    inside numpy cannot be interrupted, so a single-file run that has begun will
    finish its compute and then be marked cancelled. Completed batch items are
    kept.
    """
    with get_db() as conn:
        state = _run_state(conn, project_id, run_id)
        if state["status"] in TERMINAL_STATES:
            return {
                "id": run_id,
                "status": state["status"],
                "cancel_requested": False,
                "message": f"Run is already {state['status']}.",
            }
        conn.execute(
            "UPDATE runs SET cancel_requested = 1 WHERE id = ? AND project_id = ?",
            (run_id, project_id),
        )
        conn.commit()
    log.info("cancellation requested for run %s", run_id)
    return {
        "id": run_id,
        "status": state["status"],
        "cancel_requested": True,
        "message": "Stopping after the current item.",
    }


#: How long DELETE waits for a worker to notice the cancel flag before it
#: removes the row anyway. Long enough for the gap between two batch items,
#: short enough that the UI does not feel stuck.
_DELETE_CANCEL_WAIT_S = 3.0
_DELETE_POLL_S = 0.1


@router.delete("/{project_id}/runs/{run_id}", status_code=204)
def delete_run(project_id: str, run_id: str):
    """Delete a run, cancelling it first if it is still in flight.

    Deleting an active run outright would leave a ghost worker holding the
    batch lock and writing to rows that no longer exist. Instead the flag goes
    up, the worker is given a moment to notice, and only then is the row removed — and it is
    removed either way, so a wedged worker cannot make a run undeletable.
    """
    with get_db() as conn:
        state = _run_state(conn, project_id, run_id)
        active = state["status"] not in TERMINAL_STATES
        if active:
            conn.execute(
                "UPDATE runs SET cancel_requested = 1 WHERE id = ?", (run_id,)
            )
            conn.commit()

    if active:
        deadline = time.monotonic() + _DELETE_CANCEL_WAIT_S
        while time.monotonic() < deadline:
            time.sleep(_DELETE_POLL_S)
            with get_db() as conn:
                row = conn.execute(
                    "SELECT status FROM runs WHERE id = ?", (run_id,)
                ).fetchone()
            if row is None or row[0] in TERMINAL_STATES:
                break
        else:
            log.warning(
                "run %s did not stop within %.1f s; deleting anyway",
                run_id, _DELETE_CANCEL_WAIT_S,
            )

    with get_db() as conn:
        # Explicit item delete: the ON DELETE CASCADE only fires when the
        # foreign_keys pragma is on, which get_db() sets, but being explicit
        # keeps this correct if that ever changes.
        conn.execute("DELETE FROM run_items WHERE run_id = ?", (run_id,))
        conn.execute("DELETE FROM runs WHERE id = ? AND project_id = ?",
                     (run_id, project_id))
        conn.commit()
    return None
