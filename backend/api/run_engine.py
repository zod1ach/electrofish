"""
Run Builder execution engine.

Maps a stored run (input snapshot + analysis id + options) onto one of the
calculator `compute` functions and writes the outcome back into the `runs` /
`run_items` tables. Runs execute on a background thread started by
`api/runs.py`; batch runs take a module-level lock so only one batch is in
flight at a time, and the items *inside* a batch are spread over a small thread
pool (numpy/scipy release the GIL for the heavy Bessel work).

Nothing in here raises out to a request handler: `execute_run` records failures
as a human-readable `runs.error_message` (never a stack trace) and logs the
traceback through `api.logging_setup`.

Four invariants worth knowing before editing:

* **No NaN ever reaches the database.** `_dumps` runs `json.dumps` with
  ``allow_nan=False`` over a sanitised copy, so a partially-masked grid stores
  as nulls instead of literal `NaN` tokens that Starlette then cannot render.
* **Workers never touch SQLite.** Batch items compute on pool threads and
  return plain tuples; every INSERT/UPDATE happens on the thread that owns the
  connection.
* **Cancellation is cooperative.** `runs.cancel_requested` is polled between
  items and before a run starts; nothing interrupts a compute already running.
* **Options are forwarded generically.** Any option key naming a field on the
  target pydantic model is passed through and validated by pydantic, so a new
  calculator parameter needs no edit here.
"""

from __future__ import annotations

import json
import math
import os
import platform
import sqlite3
import threading
import time
import zlib
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from typing import Union, get_args, get_origin

import numpy as np

from calculations import field_analysis as fa

from . import param_defs
from .bathymetry import bathymetry_map, resolve_relief, world_relief
from .cable_3d import Cable3DRequest
from .cable_3d import compute as compute_cable_3d
from .dc_area_map import MAX_NODES as AREA_MAP_MAX_NODES
from .dc_area_map import AreaMapRequest, node_count
from .dc_area_map import compute as compute_dc_area_map
from .dc_bipole import DCBipoleParams
from .dc_bipole import compute as compute_dc_bipole
from .dc_bipole import line_values as dc_line_values
from .hvac_common import HARMONICS
from .hvac_common import line_values as hvac_line_values
from .hvac_magnetic import HvacMagParams
from .hvac_magnetic import compute as compute_hvac_mag
from .hvac_magnetic import field_functions as hvac_mag_fields
from .hvac_nonmagnetic import HvacNonmagParams
from .hvac_nonmagnetic import compute as compute_hvac_nonmag
from .hvac_nonmagnetic import field_functions as hvac_nonmag_fields
from .local_projects import get_db
from .logging_setup import get_logger, log_exception
from .wmm_geomag import GridRequest, LineRequest, compute_grid, compute_line

log = get_logger(__name__)


# ── Catalogue ───────────────────────────────────────────────────────

ANALYSES = {
    "hvac-cross-section",
    "dc-cross-section",
    "dc-route-profile",
    "dc-area-map",
    "wmm-grid-map",
    "wmm-line-profile",
    "bathymetry-map",
    "batch-sweep",
}

ENDPOINT_HVAC_NONMAG = "/api/hvac-nonmag/calculate"
ENDPOINT_HVAC_MAG = "/api/hvac-mag/calculate"
ENDPOINT_DC_BIPOLE = "/api/dc-bipole/calculate"
ENDPOINT_CABLE_3D = "/api/cable-3d/calculate"
ENDPOINT_DC_AREA_MAP = "/api/dc-area-map/calculate"
ENDPOINT_WMM_GRID = "/api/wmm/grid"
ENDPOINT_WMM_LINE = "/api/wmm/line"
ENDPOINT_BATHYMETRY = "/api/bathymetry/patch"

#: Statuses from which a run will never move again.
TERMINAL_STATES = ("done", "error", "cancelled")

_BATCH_LOCK = threading.Lock()

_MAX_GRID_SIZE = 1200


def batch_workers() -> int:
    """Threads used for the items inside one batch (`EM_BATCH_WORKERS`).

    Default `min(4, cpu_count)`. scipy's Bessel routines and numpy's array
    maths both release the GIL, so the items scale nearly linearly up to the
    core count; past four the memory traffic of several grid-200 arrays starts
    to dominate, which is why the default is capped.
    """
    raw = (os.environ.get("EM_BATCH_WORKERS") or "").strip()
    default = min(4, os.cpu_count() or 1)
    if not raw:
        return max(1, default)
    try:
        value = int(raw)
    except ValueError:
        log.warning("EM_BATCH_WORKERS=%r is not an integer; using %d", raw, default)
        return max(1, default)
    return max(1, min(value, 32))


class RunError(Exception):
    """A run failed for a reason the user can act on. Message is user-facing."""


class RunCancelled(Exception):
    """The user asked for this run to stop. Not an error."""


# ── Small helpers ───────────────────────────────────────────────────

def _label(key: str) -> str:
    return param_defs.label(key)


def _now_iso() -> str:
    """UTC timestamp with an explicit offset — see runs_init's module docstring."""
    return datetime.now(UTC).isoformat()


def _message(exc: BaseException) -> str:
    """Human-readable one-liner for an exception — never a stack trace."""
    msg = str(exc).strip()
    if not msg:
        msg = exc.__class__.__name__
    msg = " ".join(msg.split())
    return msg[:1000]


def _json_obj(raw) -> dict:
    if not raw:
        return {}
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, (bytes, bytearray)):
        try:
            raw = raw.decode("utf-8")
        except UnicodeDecodeError:
            return {}
    try:
        value = json.loads(raw)
    except (ValueError, TypeError):
        return {}
    return value if isinstance(value, dict) else {}


def _blank(value) -> bool:
    return value is None or (isinstance(value, str) and not value.strip())


# ── JSON that can never carry NaN ───────────────────────────────────

def sanitise(value):
    """Replace every non-finite float with None, recursively.

    numpy happily produces `nan`/`inf` from a fully-masked grid, and
    `json.dumps` writes those as the bare tokens `NaN` / `Infinity`, which are
    not JSON. Such a row parses back with Python's lenient loader but blows up
    when Starlette re-encodes it for the response, so `GET /runs/{id}` returns
    500 forever while the UI polls it at 1 Hz. Nulling them keeps a legitimately
    partial grid storable and renders as a gap in the plot.
    """
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {k: sanitise(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [sanitise(v) for v in value]
    return value


def _dumps(value) -> str:
    """`json.dumps` that refuses to emit NaN, after sanitising the input.

    `allow_nan=False` is the backstop: if `sanitise` ever misses a case (a numpy
    scalar subclass, say) this raises here, on the writer's thread, where the
    error lands in `runs.error_message` — rather than later, on every read.
    """
    return json.dumps(sanitise(value), allow_nan=False)


# ── Stored plot compaction and compression ──────────────────────────

_PLOT_ROUNDED_KEYS = ("x", "y", "z", "contour_levels", "theta", "r")
_SIGNIFICANT_FIGURES = 5

PLOTS_ENCODING_JSON = "json"
PLOTS_ENCODING_ZLIB = "zlib"

#: Below this many characters compression is not worth the CPU or the opacity.
_COMPRESS_MIN_CHARS = 32_768
_COMPRESS_LEVEL = 6


def compression_enabled() -> bool:
    """`EM_PLOTS_COMPRESS=0` stores plots as plain JSON text (for debugging)."""
    raw = (os.environ.get("EM_PLOTS_COMPRESS") or "").strip().lower()
    return raw not in ("0", "false", "no", "off")


def _round_sig(value, digits: int = _SIGNIFICANT_FIGURES):
    """Round a float to `digits` significant figures. None and ints pass through."""
    if value is None or isinstance(value, bool) or not isinstance(value, float):
        return value
    if value == 0.0 or not math.isfinite(value):
        return value
    return round(value, -int(math.floor(math.log10(abs(value)))) + (digits - 1))


def _round_nested(value):
    """Round every float inside an arbitrarily nested list, leaving Nones intact."""
    if isinstance(value, list):
        return [_round_nested(item) for item in value]
    return _round_sig(value)


def compact_plots(plots: dict) -> dict:
    """
    Shrink a plots payload before it is stored on the run.

    Coordinate and contour arrays carry ~17 significant digits from numpy; five
    is well past what the client renders and cuts the stored JSON roughly in
    half. Only `x`, `y`, `z` and `contour_levels` are touched, so titles, axis
    labels, colour scales and the like are untouched. Live calculator endpoints
    keep returning full precision.
    """
    if not isinstance(plots, dict):
        return {}
    out = {}
    for key, plot in plots.items():
        if not isinstance(plot, dict):
            out[key] = plot
            continue
        compacted = dict(plot)
        for field in _PLOT_ROUNDED_KEYS:
            if field in compacted:
                compacted[field] = _round_nested(compacted[field])
        out[key] = compacted
    return out


def encode_plots(plots: dict | None) -> tuple:
    """Serialise a plots dict for storage. Returns `(value, encoding)`.

    `value` is either a JSON string or a zlib-compressed BLOB; `encoding` goes
    into `runs.plots_encoding` so the reader knows which. Rows written before
    that column existed default to 'json', so old rows stay readable.
    Measured on the dev database: ~3.4x smaller for a grid-200 HVAC run.
    """
    if plots is None:
        return None, PLOTS_ENCODING_JSON
    text = _dumps(compact_plots(plots))
    if not compression_enabled() or len(text) < _COMPRESS_MIN_CHARS:
        return text, PLOTS_ENCODING_JSON
    blob = zlib.compress(text.encode("utf-8"), _COMPRESS_LEVEL)
    return sqlite3.Binary(blob), PLOTS_ENCODING_ZLIB


def decode_plots(raw, encoding: str | None) -> str | None:
    """Inverse of `encode_plots`; returns the JSON text (or None).

    Tolerant on purpose: the encoding column is trusted, but a row that says
    'zlib' and does not decompress falls back to treating the bytes as text so
    a single bad row cannot take the whole runs list down.
    """
    if raw is None or raw == "":
        return None
    if encoding == PLOTS_ENCODING_ZLIB or isinstance(raw, (bytes, bytearray, memoryview)):
        data = bytes(raw) if not isinstance(raw, str) else raw.encode("utf-8", "replace")
        try:
            return zlib.decompress(data).decode("utf-8")
        except (zlib.error, UnicodeDecodeError):
            if encoding == PLOTS_ENCODING_ZLIB:
                log.warning("plots blob marked '%s' did not decompress", encoding)
            try:
                return data.decode("utf-8")
            except UnicodeDecodeError:
                return None
    return raw if isinstance(raw, str) else str(raw)


# ── Parameter parsing, with range validation ────────────────────────

def _num(params: dict, key: str, required: bool = True, default=None) -> float:
    """Parse a snapshot parameter (stored as a string) into a validated float.

    Range checking happens here rather than in the calculators because the
    calculators are numeric ports: a lay length of 0 or a NaN current does not
    raise, it produces a grid of NaN and the user sees an empty plot with no
    explanation. `param_defs.check_value` turns that into
    "Conductor Lay Length must be greater than 0".
    """
    value = (params or {}).get(key)
    if _blank(value):
        if required:
            raise RunError(f"Parameter {_label(key)} is missing in file")
        return default
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise RunError(f"Parameter {_label(key)} is not a number: '{value}'") from exc
    try:
        param_defs.check_value(key, number)
    except ValueError as exc:
        raise RunError(str(exc)) from exc
    return number


def _int(params: dict, key: str, required: bool = True, default=None) -> int:
    value = _num(params, key, required=required, default=None)
    if value is None:
        return default
    return int(round(value))


def _flag(params: dict, key: str) -> bool:
    """A yes/no file parameter, stored as a string ("true"/"false")."""
    value = (params or {}).get(key)
    if isinstance(value, bool):
        return value
    if _blank(value):
        return False
    return str(value).strip().lower() in ("1", "true", "yes", "on")


def _choice(params: dict, key: str, choices, default: str) -> str:
    value = (params or {}).get(key)
    if _blank(value):
        return default
    text = str(value).strip().lower()
    if text not in choices:
        raise RunError(
            f"{_label(key)} must be one of {', '.join(choices)} (got '{value}')"
        )
    return text


#: What a run says when an analysis needs the background geomagnetic field and
#: the DC cable file has it switched off.
EARTH_FIELD_REQUIRED = param_defs.EARTH_FIELD_REQUIRED
include_earth = param_defs.include_earth


def _dc_earth_inputs(params: dict) -> dict:
    """The Earth field and the cable direction of a DC cross-section.

    With the background field included they are required and range-checked as
    before. Without it they are not used, so a hidden blank or stale value
    never fails the run; whatever parses is kept for the provenance.
    """
    if include_earth(params):
        return {
            "include_earth": True,
            "cable_angle": _num(params, "cable_angle"),
            "cable_slope": _num(params, "cable_slope", required=False, default=0.0),
            "B_earth_X": _num(params, "B_earth_X"),
            "B_earth_Y": _num(params, "B_earth_Y"),
            "B_earth_Z": _num(params, "B_earth_Z"),
        }
    out: dict = {"include_earth": False}
    for key in ("cable_angle", "cable_slope", "B_earth_X", "B_earth_Y", "B_earth_Z"):
        try:
            out[key] = _num(params, key, required=False, default=0.0)
        except RunError:
            out[key] = 0.0
    return out


def _burial(params: dict) -> dict:
    """Burial toggle and depth, from the file parameters."""
    buried = _flag(params, "buried")
    depth = _num(params, "burial_depth", required=buried, default=1.0)
    return {"buried": buried, "burial_depth": depth}


#: Which DC configurations each optional geometry setting applies to.
DC_GEOMETRY_FOR = {
    "pole_spacing": ("bipole",),
    "circuit_separation": ("bipole",),
    "circuit_polarity": ("bipole",),
    "return_radius": ("monopole_return",),
    "return_spacing": ("monopole_return",),
}

#: The calculator defaults for those settings: touching poles, one circuit,
#: an automatic return cable.
_DC_GEOMETRY_DEFAULTS = {
    "pole_spacing": None,
    "circuit_separation": 0.0,
    "circuit_polarity": "opposite",
    "return_radius": None,
    "return_spacing": None,
}


def _optional_length(source: dict, key: str) -> float | None:
    """An optional length: None when it is blank, zero or negative ("automatic")."""
    raw = (source or {}).get(key)
    if _blank(raw):
        return None
    try:
        if float(str(raw).strip()) <= 0:
            return None
    except ValueError:
        pass  # _num reports the bad value with the parameter's name
    return _num(source, key, required=False, default=None)


def dc_geometry(params: dict, options: dict) -> dict:
    """Configuration and geometry of a DC cable, ready for the calculators.

    Each setting is taken from the cable file, or from the run's options when
    the file does not have it (runs made before these settings were part of
    the cable). A setting that does not apply to the configuration — the pole
    spacing of a monopole, say — is ignored wherever it is stored, and 0 or
    blank means the automatic geometry, so an old or hidden value can never
    stop a run. Every geometry key is returned explicitly, which keeps
    ``forward_options`` from passing a stale option through.
    """
    config = _choice(params, "cable_config", fa.DC_CONFIGS, "bipole")
    out: dict = {"cable_config": config, **_DC_GEOMETRY_DEFAULTS}
    for key, configs in DC_GEOMETRY_FOR.items():
        if config not in configs:
            continue
        source = params if not _blank((params or {}).get(key)) else (options or {})
        if key == "circuit_polarity":
            out[key] = _choice(source, key, ("opposite", "same"), "opposite")
            continue
        value = _optional_length(source, key)
        if value is not None:
            out[key] = value
    return out


def _opt_num(options: dict, key: str, default: float) -> float:
    value = (options or {}).get(key)
    if _blank(value):
        return default
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise RunError(f"{_label(key)} is not a number: '{value}'") from exc
    try:
        param_defs.check_value(key, number)
    except ValueError as exc:
        raise RunError(str(exc)) from exc
    return number


def _opt_or_none(options: dict, key: str) -> float | None:
    """A numeric option, or None when it is blank or absent."""
    if _blank((options or {}).get(key)):
        return None
    return _opt_num(options, key, 0.0)


def _opt_int(options: dict, key: str, default: int) -> int:
    return int(round(_opt_num(options, key, float(default))))


def _opt_date(options: dict, key: str, fallback: str = "") -> str:
    """Validated DD/MM/YYYY date, falling back to a snapshot value."""
    value = (options or {}).get(key)
    if _blank(value):
        value = fallback
    if _blank(value):
        return ""
    text = str(value).strip()
    parts = text.split("/")
    if len(parts) != 3:
        raise RunError(f"Date '{text}' must be in DD/MM/YYYY format")
    try:
        datetime(int(parts[2]), int(parts[1]), int(parts[0]))
    except (TypeError, ValueError):
        raise RunError(f"Date '{text}' must be in DD/MM/YYYY format") from None
    return text


def _wmm_date(options: dict, fallback: str = "") -> str:
    """The date a WMM lookup is made for: the option, else the file's date,
    else today — named, so the run's provenance records the date used."""
    return _opt_date(options, "date", fallback) or datetime.now().strftime("%d/%m/%Y")


def _parse_coords(raw) -> list:
    """Parse `lng,lat` lines (or an existing list of pairs) into [[lon, lat], ...]."""
    coords = []
    if isinstance(raw, (list, tuple)):
        for entry in raw:
            if isinstance(entry, dict):
                lon, lat = entry.get("lng", entry.get("lon")), entry.get("lat")
                if lon is None or lat is None:
                    continue
                coords.append([_finite_coord(lon), _finite_coord(lat)])
            elif isinstance(entry, (list, tuple)) and len(entry) >= 2:
                coords.append([_finite_coord(entry[0]), _finite_coord(entry[1])])
        return coords

    if _blank(raw):
        return coords

    for line in str(raw).replace(";", "\n").splitlines():
        line = line.strip()
        if not line:
            continue
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 2:
            raise RunError(f"Route point '{line}' must be 'lng,lat'")
        try:
            coords.append([_finite_coord(parts[0]), _finite_coord(parts[1])])
        except RunError:
            raise
        except ValueError:
            raise RunError(f"Route point '{line}' must be two numbers 'lng,lat'") from None
    return coords


def _finite_coord(value) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise RunError(f"Route coordinate '{value}' is not a finite number")
    return number


def _route_coords(snapshot: dict, what: str) -> list:
    params = (snapshot or {}).get("params") or {}
    coords = _parse_coords(params.get("waypoints"))
    if len(coords) < 2:
        coords = _parse_coords(params.get("coordinates"))
    if len(coords) < 2:
        raise RunError(f"{what} needs at least 2 coordinate points")
    return coords


def _window(options: dict, grid_default: int = 400) -> dict:
    """Plot-window options shared by the cross-section analyses."""
    grid = _opt_int(options, "grid_size", grid_default)
    grid = max(2, min(grid, _MAX_GRID_SIZE))
    x_min = _opt_num(options, "x_min", -1.0)
    x_max = _opt_num(options, "x_max", 1.0)
    y_min = _opt_num(options, "y_min", -1.0)
    y_max = _opt_num(options, "y_max", 1.0)
    if x_max <= x_min:
        raise RunError("Plot window x max must be greater than x min")
    if y_max <= y_min:
        raise RunError("Plot window y max must be greater than y min")
    return {
        "grid_size": grid,
        "x_min": x_min,
        "x_max": x_max,
        "y_min": y_min,
        "y_max": y_max,
    }


def _window_reach(window: dict, cx: float = 0.0, cy: float = 0.0) -> float:
    """Distance from (cx, cy) to the furthest corner of the plot window."""
    dx = max(abs(window["x_min"] - cx), abs(window["x_max"] - cx))
    dy = max(abs(window["y_min"] - cy), abs(window["y_max"] - cy))
    return math.hypot(dx, dy)


def _check_window_outside_cable(window: dict, radius: float, centres=((0.0, 0.0),)) -> None:
    """Fail when every grid point would fall inside the masked conductor.

    The calculators mask `R < r_AC` (HVAC) or `r < r_DC` around each pole (DC)
    to NaN, because the field inside the conductor is not what this model
    computes. If the whole requested window is inside that disc every value is
    NaN, `np.nanmax` returns NaN with a RuntimeWarning, and the run would
    store `NaN` peaks and an entirely blank plot. Catching it here names the
    actual problem.
    """
    if radius is None or not math.isfinite(radius) or radius <= 0:
        return
    for cx, cy in centres:
        if _window_reach(window, cx, cy) < radius:
            needed = radius * 1.5
            raise RunError(
                "The plot window is inside the cable, so every point would be "
                f"masked out. Widen it to at least +/-{needed:.3g} m in x and y "
                f"(the modelled conductor radius is {radius:.4g} m)."
            )


def peaks(results: dict) -> tuple:
    """Peak |B| (µT) and peak |E| (V/m) out of a calculator `results` dict."""
    results = results or {}
    peak_b = results.get("max_bfield_uT")
    if peak_b is None:
        peak_b = results.get("max_cable_uT")
    if peak_b is None:  # older DC runs, stored under the previous key
        peak_b = results.get("max_bipole_uT")
    peak_e = results.get("max_efield_Vm")
    return _finite_or_none(peak_b), _finite_or_none(peak_e)


def _finite_or_none(value):
    if value is None or isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


# Per-point fields kept for the geographic route map, in column order.
_ROUTE_POINT_FIELDS = {
    "wmm-line-profile": ("lon", "lat", "f", "h", "x", "y", "z", "d", "i"),
    "dc-route-profile": ("lon", "lat", "distance_m", "bearing_deg", "slope_deg",
                         "elevation_m", "water_depth_m", "earth_n_nT", "earth_e_nT",
                         "earth_d_nT", "earth_field_nT", "declination_deg",
                         "inclination_deg", "field_angle_deg", "field_angle_3d_deg",
                         "seabed_max_angle_deg", "seabed_width_m", "surface_height_m",
                         "surface_max_deviation_deg", "surface_max_angle_deg",
                         "surface_cable_field_nT", "eval_max_ratio", "eval_max_angle_deg",
                         "seabed_level_m", "seabed_max_anomaly_nT", "surface_max_anomaly_nT",
                         "sensor_height_m", "sensor_max_deviation_deg", "sensor_max_angle_deg",
                         "sensor_cable_field_nT", "sensor_max_anomaly_nT", "cover_kind",
                         "cover_m"),
}


def route_points(analysis: str, result: dict) -> list:
    """Route samples stored on the run so the Plots tab can draw a map.

    Only the route analyses produce them. lon/lat are rounded to 6 decimals
    (~0.1 m), every other value to 5 significant figures — the same precision
    the stored plots use.
    """
    fields = _ROUTE_POINT_FIELDS.get(analysis)
    points = (result or {}).get("points")
    if not fields or not isinstance(points, list):
        return []

    rows = []
    for point in points:
        if not isinstance(point, dict):
            continue
        row = {}
        for key in fields:
            value = point.get(key)
            if value is None or isinstance(value, bool):
                continue
            if isinstance(value, (int, float)):
                value = float(value)
                if not math.isfinite(value):
                    continue
                row[key] = round(value, 6) if key in ("lon", "lat") else _round_sig(value)
            else:
                row[key] = value
        rows.append(row)
    return rows


def _summarise(result: dict, analysis: str = "") -> dict:
    """Headline numbers for the Results tab.

    Calculators that return a `results` dict are used verbatim. `wmm/line` and
    `cable-3d` return a `points` list instead, so scalar summaries are derived.
    Route analyses additionally keep the per-point list under `points`.
    """
    summary = dict(result.get("results") or {})
    points = result.get("points")
    if isinstance(points, list) and points and not summary:
        if "f" in points[0]:
            f_vals = [p["f"] for p in points]
            h_vals = [p["h"] for p in points]
            summary.update({
                "f_max": max(f_vals), "f_min": min(f_vals),
                "f_mean": sum(f_vals) / len(f_vals),
                "h_max": max(h_vals), "h_min": min(h_vals),
                "total_points": len(points),
            })
        elif "max_perturbation" in points[0]:
            summary.update({
                "max_perturbation": max(p["max_perturbation"] for p in points),
                "max_cable_field_uT": max(p["max_cable_field_uT"] for p in points),
                "earth_field_nT": points[0].get("earth_field_nT"),
                "total_points": len(points),
            })
    if result.get("total_distance_km") is not None:
        summary["total_distance_km"] = result["total_distance_km"]
    route = route_points(analysis, result)
    if route:
        summary["points"] = route
    return summary


# ── Generic option pass-through ─────────────────────────────────────

def _unwrap_optional(annotation):
    """`Optional[float]` -> `float`; anything else unchanged."""
    if get_origin(annotation) is Union:
        args = [a for a in get_args(annotation) if a is not type(None)]
        if len(args) == 1:
            return args[0]
    return annotation


def _coerce_to(key: str, value, annotation):
    """Coerce an option value to a pydantic field's declared scalar type.

    Only the scalar types are handled; lists, dicts and anything exotic are
    handed to pydantic untouched so its own validation (and its own error
    message) applies.
    """
    target = _unwrap_optional(annotation)
    if target is bool:
        if isinstance(value, str):
            return value.strip().lower() in ("1", "true", "yes", "on")
        return bool(value)
    if target is int:
        number = float(value)
        param_defs.check_value(key, number)
        return int(round(number))
    if target is float:
        number = float(value)
        param_defs.check_value(key, number)
        return number
    if target is str:
        return str(value)
    return value


def forward_options(model_cls, options: dict, kwargs: dict) -> list:
    """Copy option keys that name a field on `model_cls` into `kwargs`.

    This is what lets a new calculator parameter (`z_pos`,
    `levels_uT`, `bearing_mode`, `eval_distance`, `field_output`,
    `pole_spacing`, `circuit_separation`, `circuit_polarity`, ...) reach the
    calculator without an edit here. Keys already set explicitly win; keys that
    are not fields on the model are UI-only (`colorscale`, `subset_file_ids`,
    display-only level lists) and are dropped, with a debug log line naming
    them so a typo is still discoverable.

    Returns the list of dropped keys.
    """
    fields = getattr(model_cls, "model_fields", {}) or {}
    dropped = []
    for key, value in (options or {}).items():
        if key in kwargs:
            continue
        field = fields.get(key)
        if field is None:
            dropped.append(key)
            continue
        if _blank(value):
            continue
        try:
            kwargs[key] = _coerce_to(key, value, field.annotation)
        except ValueError as exc:
            # A range violation from param_defs already reads like a form error.
            message = str(exc)
            if message.startswith(param_defs.label(key)):
                raise RunError(message) from exc
            raise RunError(f"{_label(key)} is not a valid value: '{value}'") from exc
        except TypeError as exc:
            raise RunError(f"{_label(key)} is not a valid value: '{value}'") from exc
    if dropped:
        log.debug(
            "options not applicable to %s were ignored: %s",
            model_cls.__name__, ", ".join(sorted(dropped)),
        )
    return dropped


def _build(model_cls, kwargs: dict, options: dict, resolved_out: dict | None):
    """Instantiate a params model, forwarding leftover options, and record it."""
    forward_options(model_cls, options, kwargs)
    try:
        model = model_cls(**kwargs)
    except Exception as exc:  # pydantic ValidationError -> user-facing text
        raise RunError(_pydantic_message(exc)) from exc
    if resolved_out is not None:
        resolved_out.clear()
        resolved_out.update(_resolved_summary(model))
    return model


def _pydantic_message(exc: BaseException) -> str:
    """Flatten a pydantic ValidationError into one line naming the parameters."""
    errors = getattr(exc, "errors", None)
    if not callable(errors):
        return _message(exc)
    try:
        items = errors()
    except Exception:  # pragma: no cover - defensive
        return _message(exc)
    parts = []
    for item in items[:5]:
        location = ".".join(str(p) for p in item.get("loc") or ()) or "value"
        parts.append(f"{_label(location)}: {item.get('msg', 'is invalid')}")
    return "; ".join(parts) if parts else _message(exc)


def _resolved_summary(model) -> dict:
    """The model's field values, JSON-safe and with long arrays summarised."""
    out = {}
    for key, value in model.__dict__.items():
        if isinstance(value, (list, tuple)):
            out[key] = {"count": len(value)} if len(value) > 8 else list(value)
        elif isinstance(value, float):
            out[key] = value if math.isfinite(value) else None
        else:
            out[key] = value
    # Derived inputs the calculation used (the HVAC helix radius from s).
    for key in getattr(model, "DERIVED_INPUTS", ()):
        value = getattr(model, key, None)
        if isinstance(value, float) and math.isfinite(value):
            out[key] = value
    return out


# ── Analysis mapping ────────────────────────────────────────────────

LINE_ANALYSES = ("hvac-cross-section", "dc-cross-section")
LINE_MAX_SAMPLES = 5000
#: Most points one "values at points" request may ask for.
POINTS_MAX = 5000


def build_cross_section_model(analysis: str, snapshot: dict, options: dict,
                              resolved_out: dict | None = None):
    """The validated params model of a cross-section analysis.

    Returns ``(kind, model)`` with kind ``"hvac-mag"``, ``"hvac-nonmag"`` or
    ``"dc"``. Shared by ``build_single`` (the maps) and ``line_values`` (exact
    values along a line drawn on those maps), so both see the same inputs.
    """
    snapshot = snapshot or {}
    options = options or {}
    params = snapshot.get("params") or {}

    if analysis == "hvac-cross-section":
        core = {
            "p_c": _num(params, "p_c"),
            # The helix radius is derived from s (hvac_common.helix_radius); a
            # stored R_h is ignored.
            "r_AC": _num(params, "r_AC"),
            "d_s": _num(params, "d_s"),
            "R_s": _num(params, "R_s"),
            "f": _num(params, "f"),
            "I_AC": _num(params, "I_AC"),
            # Harmonics are fixed at 10; a stored N_calc is ignored.
            "s": _num(params, "s"),
            **_burial(params),
        }
        window = _window(options)
        _check_window_outside_cable(window, core["r_AC"])
        core.update(window)
        core["r_max"] = _opt_num(options, "r_max", 3.0)
        if bool(snapshot.get("magnetic")):
            core.update({
                "N": _int(params, "N"),
                "d_f": _num(params, "d_f"),
                "d_A": _num(params, "d_A"),
                "p_A": _num(params, "p_A"),
                "lay_factor": _num(params, "lay_factor", required=False, default=-1.0),
                "mu_r_real": _num(params, "mu_r_real"),
                "mu_r_imag": _num(params, "mu_r_imag"),
                "sigma": _num(params, "sigma"),
                # t is derived from the wire geometry; a stored
                # "Wire Thickness" is ignored.
            })
            return "hvac-mag", _build(HvacMagParams, core, options, resolved_out)
        return "hvac-nonmag", _build(HvacNonmagParams, core, options, resolved_out)

    if analysis == "dc-cross-section":
        window = _window(options)
        r_DC = _num(params, "r_DC")
        layout_kwargs = dc_geometry(params, options)
        layout = fa.dc_layout(
            layout_kwargs["cable_config"], r_DC,
            layout_kwargs["pole_spacing"],
            circuit_separation=layout_kwargs["circuit_separation"],
            circuit_polarity=layout_kwargs["circuit_polarity"],
            return_radius=layout_kwargs["return_radius"],
            return_spacing=layout_kwargs["return_spacing"],
        )
        for cx, cy, _sign, radius in layout:
            _check_window_outside_cable(window, radius, centres=((cx, cy),))
        kwargs = {
            **layout_kwargs,
            **_burial(params),
            "r_DC": r_DC,
            **_dc_earth_inputs(params),
            "I_DC": _num(params, "I_DC"),
            **window,
        }
        return "dc", _build(DCBipoleParams, kwargs, options, resolved_out)

    raise RunError(f"'{analysis}' has no cross-section model")


def line_values(analysis: str, snapshot: dict, options: dict,
                x0: float, y0: float, x1: float, y1: float, samples: int) -> dict:
    """Exact field values at ``samples`` points from (x0, y0) to (x1, y1).

    Evaluated with the same solver and inputs as the run's maps (not an
    interpolation of them), so a line from the cable centre outwards gives the
    true profile however fine or coarse the map mesh was.
    """
    if analysis not in LINE_ANALYSES:
        raise RunError("Line extraction is available for HVAC and DC cross-sections only")
    for value in (x0, y0, x1, y1):
        if not math.isfinite(value):
            raise RunError("Line end points must be finite numbers")
    samples = int(samples)
    if samples < 2 or samples > LINE_MAX_SAMPLES:
        raise RunError(f"Samples must be between 2 and {LINE_MAX_SAMPLES}")
    length = math.hypot(x1 - x0, y1 - y0)
    if length <= 0:
        raise RunError("The line has zero length")

    kind, model = build_cross_section_model(analysis, snapshot, options)
    t = np.linspace(0.0, 1.0, samples)
    xs = x0 + (x1 - x0) * t
    ys = y0 + (y1 - y0) * t
    columns = _columns_at(kind, model, xs, ys)
    return {
        "analysis": analysis,
        "start": [float(x0), float(y0)],
        "end": [float(x1), float(y1)],
        "length_m": float(length),
        "samples": samples,
        "distance_m": [float(d) for d in t * length],
        "x_m": [float(v) for v in xs],
        "y_m": [float(v) for v in ys],
        "columns": columns,
    }


def _columns_at(kind: str, model, xs, ys) -> list[dict]:
    """Every quantity of a cross-section model at the points (xs, ys)."""
    if kind == "dc":
        return dc_line_values(model, xs, ys)
    fns = hvac_mag_fields(model) if kind == "hvac-mag" else hvac_nonmag_fields(model)
    return hvac_line_values(model, fns[0], fns[1], xs, ys)


def point_values(analysis: str, snapshot: dict, options: dict, points) -> dict:
    """Exact field values at arbitrary points ``[(x, y), ...]`` of the maps' plane.

    The same solver and inputs as ``line_values``, at points the user lists
    instead of along a line. A point inside a conductor (or the cable) has
    every value null and ``inside`` true.
    """
    if analysis not in LINE_ANALYSES:
        raise RunError("Values at points are available for HVAC and DC cross-sections only")
    pts = list(points or [])
    if not pts:
        raise RunError("Give at least one point")
    if len(pts) > POINTS_MAX:
        raise RunError(f"At most {POINTS_MAX} points can be evaluated at once")
    xs = np.empty(len(pts))
    ys = np.empty(len(pts))
    for i, pt in enumerate(pts):
        if len(pt) != 2:
            raise RunError(f"Point {i + 1} must be a pair (x, y)")
        x, y = float(pt[0]), float(pt[1])
        if not (math.isfinite(x) and math.isfinite(y)):
            raise RunError(f"Point {i + 1} must be finite numbers")
        xs[i], ys[i] = x, y

    kind, model = build_cross_section_model(analysis, snapshot, options)
    columns = _columns_at(kind, model, xs, ys)
    inside = [
        all(column["values"][i] is None for column in columns) for i in range(len(pts))
    ]
    return {
        "analysis": analysis,
        "count": len(pts),
        "x_m": [float(v) for v in xs],
        "y_m": [float(v) for v in ys],
        "inside": inside,
        "columns": columns,
    }


def build_single(analysis: str, snapshot: dict, secondary: dict, options: dict,
                 resolved_out: dict | None = None) -> tuple:
    """Run one analysis in-process. Returns (endpoint_path, result_dict).

    `resolved_out`, when given, is filled with the params model's field values
    after defaults and option overrides — i.e. what actually ran, which is what
    the provenance card shows.
    """
    if analysis not in ANALYSES:
        raise RunError(f"Unknown analysis '{analysis}'")
    if analysis == "batch-sweep":
        raise RunError("batch-sweep is executed per file, not as a single run")

    snapshot = snapshot or {}
    options = options or {}
    params = snapshot.get("params") or {}

    if analysis in LINE_ANALYSES:
        kind, model = build_cross_section_model(analysis, snapshot, options, resolved_out)
        if kind == "hvac-mag":
            return ENDPOINT_HVAC_MAG, _checked(compute_hvac_mag(model))
        if kind == "hvac-nonmag":
            return ENDPOINT_HVAC_NONMAG, _checked(compute_hvac_nonmag(model))
        return ENDPOINT_DC_BIPOLE, _checked(compute_dc_bipole(model))

    if analysis == "dc-route-profile":
        if not include_earth(params):
            raise RunError(EARTH_FIELD_REQUIRED)
        if not secondary:
            raise RunError("A WMM line file is required for the route profile")
        kwargs = {
            "route_coords": _route_coords(secondary, "Route"),
            **dc_geometry(params, options),
            **_burial(params),
            "r_DC": _num(params, "r_DC"),
            "cable_angle": _num(params, "cable_angle"),
            "cable_slope": _num(params, "cable_slope", required=False, default=0.0),
            "I_DC": _num(params, "I_DC"),
            "step_size": _opt_num(options, "step_size", 100.0),
            "date": _wmm_date(options, str(params.get("wmm_date") or "")),
        }
        if kwargs["step_size"] <= 0:
            raise RunError("Step size must be greater than zero")
        model = _build(Cable3DRequest, kwargs, options, resolved_out)
        try:
            relief = resolve_relief(model.bathymetry)
        except ValueError as exc:
            raise RunError(str(exc)) from exc
        result = _checked(compute_cable_3d(model, relief))
        if relief is None and model.bathymetry != "none":
            log.warning("route profile ran without bathymetry: no relief file is installed")
            result.setdefault("results", {})["bathymetry"] = (
                "Not installed, so depth and sea-surface outputs are left out"
            )
        return ENDPOINT_CABLE_3D, result

    if analysis == "dc-area-map":
        if not include_earth(params):
            raise RunError(EARTH_FIELD_REQUIRED)
        if not secondary:
            raise RunError("A WMM grid file is required for the area map")
        area = (secondary or {}).get("params") or {}
        bounds = {key: _num(area, key) for key in ("lon0", "lon1", "lat0", "lat1")}
        if bounds["lon1"] <= bounds["lon0"] or bounds["lat1"] <= bounds["lat0"]:
            raise RunError("Each max bound of the WMM grid must be greater than its min")
        resolution = _opt_num(options, "resolution", 0.1)
        if resolution <= 0:
            raise RunError("Resolution must be greater than zero")
        nodes = node_count(**bounds, resolution=resolution)
        if nodes > AREA_MAP_MAX_NODES:
            raise RunError(
                f"The area needs {nodes} grid points at {resolution:g}° (limit "
                f"{AREA_MAP_MAX_NODES}); use a coarser resolution"
            )
        kwargs = {
            **bounds,
            **dc_geometry(params, options),
            **_burial(params),
            "r_DC": _num(params, "r_DC"),
            "I_DC": _num(params, "I_DC"),
            "cable_angle": _num(params, "cable_angle", required=False, default=0.0),
            "resolution": resolution,
            "date": _wmm_date(options, str(params.get("wmm_date") or "")),
        }
        model = _build(AreaMapRequest, kwargs, options, resolved_out)
        try:
            relief = resolve_relief(model.bathymetry)
        except ValueError as exc:
            raise RunError(str(exc)) from exc
        result = _checked(compute_dc_area_map(model, relief))
        if relief is None and model.bathymetry != "none":
            result.setdefault("results", {})["bathymetry"] = (
                "Not installed, so sea-surface outputs are left out"
            )
        return ENDPOINT_DC_AREA_MAP, result

    if analysis == "wmm-grid-map":
        resolution = _opt_num(options, "resolution", 0.5)
        if resolution <= 0:
            raise RunError("Resolution must be greater than zero")
        kwargs = {
            "lon0": _num(params, "lon0"),
            "lon1": _num(params, "lon1"),
            "lat0": _num(params, "lat0"),
            "lat1": _num(params, "lat1"),
            "resolution": resolution,
            "date": _wmm_date(options, str(params.get("date") or "")),
        }
        model = _build(GridRequest, kwargs, options, resolved_out)
        lookups = (
            max(0, int((model.lon1 - model.lon0) / model.resolution))
            * max(0, int((model.lat1 - model.lat0) / model.resolution))
        )
        if lookups <= 0:
            raise RunError("Grid bounds produce no points — check the longitude/latitude range")
        if lookups > 10000:
            raise RunError(
                f"Grid would need {lookups} WMM lookups (limit 10000) — increase the resolution"
            )
        return ENDPOINT_WMM_GRID, _checked(compute_grid(model))

    if analysis == "bathymetry-map":
        bounds = {key: _num(params, key) for key in ("lon0", "lon1", "lat0", "lat1")}
        if bounds["lon1"] <= bounds["lon0"] or bounds["lat1"] <= bounds["lat0"]:
            raise RunError("Each max bound must be greater than its min")
        if bounds["lat0"] < -90 or bounds["lat1"] > 90:
            raise RunError("Latitudes must be between -90° and 90°")
        if bounds["lon1"] - bounds["lon0"] > 360:
            raise RunError("The area spans more than 360° of longitude")
        nodes = max(32, min(_opt_int(options, "max_nodes", 256), 1024))
        relief = world_relief()
        if relief is None:
            raise RunError(
                "No bathymetry is installed. Build it with backend/tools/build_relief.py "
                "(see the README)."
            )
        if resolved_out is not None:
            resolved_out.clear()
            resolved_out.update({**bounds, "max_nodes": nodes, "bathymetry": relief.name})
        return ENDPOINT_BATHYMETRY, _checked(bathymetry_map(
            relief, bounds["lon0"], bounds["lon1"], bounds["lat0"], bounds["lat1"], nodes))

    if analysis == "wmm-line-profile":
        n_points = _opt_int(options, "n_points", _int(params, "n_points", required=False, default=200))
        if n_points < 2:
            raise RunError("Interpolation points must be at least 2")
        if n_points > 10000:
            raise RunError(f"{n_points} interpolation points exceeds the 10000 limit")
        kwargs = {
            "coords": _route_coords(snapshot, "Route"),
            "n_points": n_points,
            "date": _wmm_date(options, str(params.get("date_line") or params.get("date") or "")),
        }
        model = _build(LineRequest, kwargs, options, resolved_out)
        return ENDPOINT_WMM_LINE, _checked(compute_line(model))

    raise RunError(f"Unknown analysis '{analysis}'")


def _checked(result: dict) -> dict:
    """Turn a calculator's `{"status": "error"}` shape into a RunError."""
    if isinstance(result, dict) and result.get("status") == "error":
        raise RunError(result.get("message") or "Calculation failed")
    return result


# ── Provenance ──────────────────────────────────────────────────────

_REPO_ROOT = Path(__file__).resolve().parent.parent.parent


def app_version() -> str:
    """The application version, matching `/api/health`.

    `EM_APP_VERSION` is set by the Electron launcher; the generated
    `backend/_version.py` is written by the PyInstaller spec at build time; the
    root `package.json` is the source of truth in a source checkout. Imported
    lazily and never from `main`, which would be circular.

    The generated module exports exactly one name, `__version__` — the same one
    `main._resolve_version()` reads, so the two can never disagree.
    """
    env = (os.environ.get("EM_APP_VERSION") or "").strip()
    if env:
        return env
    try:
        from _version import __version__ as bundled_version  # type: ignore

        if bundled_version:
            return str(bundled_version)
    except Exception:
        pass
    try:
        with open(_REPO_ROOT / "package.json", encoding="utf-8") as handle:
            version = json.load(handle).get("version")
        if version:
            return str(version)
    except Exception:
        pass
    return "dev"


def _package_versions() -> dict:
    versions = {}
    for name in ("numpy", "scipy", "pygeomag", "pydantic", "fastapi"):
        try:
            module = __import__(name)
            versions[name] = str(getattr(module, "__version__", "unknown"))
        except Exception:
            versions[name] = "not installed"
    return versions


def normalise_wmm_release_date(raw) -> str:
    """Normalise pygeomag's release date to unambiguous ISO ``YYYY-MM-DD``.

    pygeomag reads the date straight out of the WMM ``.COF`` header, where NOAA
    writes it US month-first: WMM2025 reports ``11/13/2024``. The rest of this
    app is DD/MM/YYYY, so rendering that string verbatim in the UI invites the
    reader to parse 13 November as an impossible 11 December. Returns ``""`` for
    a blank input, and the original text unchanged when it is not a date shaped
    like the ones pygeomag emits (so a future format change degrades to raw
    rather than to nothing).
    """
    text = str(raw or "").strip()
    if not text:
        return ""
    for fmt in ("%m/%d/%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(text, fmt).date().isoformat()
        except ValueError:
            continue
    return text


def _wmm_metadata() -> dict:
    """The WMM model actually loaded by pygeomag, and its valid life span."""
    try:
        from pygeomag import GeoMag

        geomag = GeoMag()
        life_span = getattr(geomag, "life_span", None)
        raw_release = str(getattr(geomag, "release_date", "") or "")
        return {
            "model": str(getattr(geomag, "model", "unknown")),
            "valid_from": life_span[0] if life_span else None,
            "valid_to": life_span[1] if life_span else None,
            # ISO for display; the untouched pygeomag string is kept beside it so
            # the provenance record still shows exactly what the library said.
            "release_date": normalise_wmm_release_date(raw_release),
            "release_date_raw": raw_release,
        }
    except Exception as exc:  # pragma: no cover - pygeomag is a hard dependency
        return {"model": "unavailable", "error": _message(exc)}


def build_provenance(run: dict, options: dict, snapshot: dict) -> dict:
    """The static half of a run's provenance, written when the run starts."""
    params = (snapshot or {}).get("params") or {}
    # Harmonics are fixed at 10 for every HVAC calculation; anything
    # stored in an older file is ignored by the calculators, so it is not echoed.
    n_calc = HARMONICS if "p_c" in params else None
    return {
        "app_version": app_version(),
        "python": platform.python_version(),
        "platform": f"{platform.system()} {platform.release()}",
        "packages": _package_versions(),
        "wmm": _wmm_metadata(),
        "analysis": run.get("analysis"),
        "N_calc": n_calc,
        "batch_workers": batch_workers() if run.get("input_kind") == "batch" else 1,
        "requested_options": {
            k: v for k, v in (options or {}).items() if k != "subset_file_ids"
        },
        "geometry_warnings": param_defs.geometry_warnings(params),
        "recorded_at": _now_iso(),
    }


def _finish_provenance(provenance: dict, resolved: dict, endpoint: str) -> dict:
    """Add the inputs that were only known once defaults had been applied."""
    out = dict(provenance or {})
    out["resolved_inputs"] = sanitise(resolved or {})
    out["endpoint"] = endpoint
    for key in ("date", "wmm_date"):
        if resolved and resolved.get(key):
            out["resolved_date"] = resolved[key]
            break
    if resolved:
        window = {
            k: resolved[k]
            for k in ("mesh", "x_min", "x_max", "y_min", "y_max", "z_pos", "r_max")
            if k in resolved
        }
        if window:
            out["resolved_window"] = window
        if "N_calc" in resolved:
            out["N_calc"] = resolved["N_calc"]
    return out


# ── Cancellation ────────────────────────────────────────────────────

def _cancel_requested(conn, run_id: str) -> bool:
    row = conn.execute(
        "SELECT cancel_requested FROM runs WHERE id = ?", (run_id,)
    ).fetchone()
    return bool(row and row[0])


CANCELLED_MESSAGE = "Cancelled at your request."


def _record_cancelled(conn, run_id: str, started: float, done: int = None) -> None:
    duration = int((time.perf_counter() - started) * 1000)
    fields = ["status = 'cancelled'", "error_message = ?", "finished_at = ?",
              "duration_ms = ?", "cancel_requested = 0"]
    values = [CANCELLED_MESSAGE, _now_iso(), duration]
    if done is not None:
        fields.append("progress_done = ?")
        values.append(done)
    values.append(run_id)
    conn.execute(f"UPDATE runs SET {', '.join(fields)} WHERE id = ?", values)
    conn.execute(
        """UPDATE run_items SET status = 'cancelled', finished_at = ?
            WHERE run_id = ? AND status IN ('pending', 'running')""",
        (_now_iso(), run_id),
    )
    conn.commit()
    log.info("run %s cancelled", run_id)


# ── Execution ───────────────────────────────────────────────────────

def execute_run(run_id: str) -> None:
    """Execute a queued run. Never raises; failures land in runs.error_message."""
    started = time.perf_counter()
    try:
        with get_db() as conn:
            row = conn.execute(
                "SELECT * FROM runs WHERE id = ?", (run_id,)
            ).fetchone()
            if row is None:
                return
            run = dict(row)

            options = _json_obj(run.get("options"))
            snapshot = _json_obj(run.get("input_snapshot"))
            secondary = _json_obj(run.get("secondary_snapshot"))
            provenance = build_provenance(run, options, snapshot)

            if _cancel_requested(conn, run_id):
                _record_cancelled(conn, run_id, started, done=0)
                return

            if run["input_kind"] == "batch":
                # Stay 'queued' until the batch lock is actually held, so
                # the UI can say "Queued" instead of "Running 0/1" with a
                # ticking timer while another batch hogs the CPU.
                if not _acquire_batch_lock(conn, run_id):
                    _record_cancelled(conn, run_id, started, done=0)
                    return
                try:
                    _mark_running(conn, run_id, provenance)
                    _execute_batch(conn, run, options, provenance, started)
                finally:
                    _BATCH_LOCK.release()
            else:
                _mark_running(conn, run_id, provenance)
                _execute_single(conn, run, snapshot, secondary, options,
                                provenance, started)
    except RunCancelled:
        _record_terminal_cancel(run_id, started)
    except Exception as exc:  # noqa: BLE001 — message is stored, not raised
        log_exception(log, "run %s failed", run_id, exc=exc)
        _record_failure(run_id, _message(exc), started)


def _mark_running(conn, run_id: str, provenance: dict) -> None:
    conn.execute(
        """UPDATE runs
              SET status = 'running', started_at = ?, error_message = NULL,
                  provenance = ?
            WHERE id = ?""",
        (_now_iso(), _dumps(provenance), run_id),
    )
    conn.commit()


def _acquire_batch_lock(conn, run_id: str, poll_seconds: float = 0.5) -> bool:
    """Block until the batch lock is ours. False means the run was cancelled."""
    if _BATCH_LOCK.acquire(blocking=False):
        return True
    log.info("run %s waiting for the batch lock", run_id)
    while True:
        if _BATCH_LOCK.acquire(timeout=poll_seconds):
            return True
        if _cancel_requested(conn, run_id):
            return False


def _execute_single(conn, run: dict, snapshot: dict, secondary: dict,
                    options: dict, provenance: dict, started: float) -> None:
    resolved: dict = {}
    endpoint, result = build_single(
        run["analysis"], snapshot, secondary, options, resolved_out=resolved
    )
    duration = int((time.perf_counter() - started) * 1000)
    plots_value, plots_encoding = encode_plots(result.get("plots") or {})
    conn.execute(
        """UPDATE runs
           SET status = 'done', results = ?, plots = ?, plots_encoding = ?,
               endpoint = ?, duration_ms = ?, provenance = ?,
               progress_done = 1, progress_total = 1, finished_at = ?,
               error_message = NULL
           WHERE id = ?""",
        (
            _dumps(_summarise(result, run["analysis"])),
            plots_value,
            plots_encoding,
            endpoint,
            duration,
            _dumps(_finish_provenance(provenance, resolved, endpoint)),
            _now_iso(),
            run["id"],
        ),
    )
    conn.commit()
    log.info("run %s done in %d ms (%s)", run["id"], duration, endpoint)


# ── Batch execution ─────────────────────────────────────────────────

def scalar_metrics(results: dict) -> dict:
    """Every finite number in a calculator `results` dict, keyed as stored.

    One level of nesting is flattened with a dot, so `distance_to_level_uT`
    (level → metres) becomes `distance_to_level_uT.10.0` and so on. Text,
    booleans, lists and nulls (a level never reached) are left out.
    """
    out: dict = {}
    for key, value in (results or {}).items():
        if isinstance(value, dict):
            for sub_key, sub_value in value.items():
                number = _finite_or_none(sub_value)
                if number is not None:
                    out[f"{key}.{sub_key}"] = number
            continue
        if isinstance(value, (int, float)):
            number = _finite_or_none(value)
            if number is not None:
                out[key] = number
    return out


def batch_design(sweep_config_raw) -> dict:
    """The design block a batch summary carries: empty for every combination."""
    config = _json_obj(sweep_config_raw)
    if config.get("design") != "one_at_a_time":
        return {}
    axes = config.get("sensitivity")
    return {
        "design": "one_at_a_time",
        "sensitivity": axes if isinstance(axes, list) else [],
    }


class _ItemOutcome:
    __slots__ = ("index", "file_id", "run_number", "params", "peak_b", "peak_e",
                 "metrics", "status", "error", "duration_ms", "endpoint", "resolved",
                 "started_at", "finished_at")

    def __init__(self, index, file_id, run_number, params):
        self.index = index
        self.file_id = file_id
        self.run_number = run_number
        self.params = params
        self.peak_b = None
        self.peak_e = None
        self.metrics = None
        self.status = "pending"
        self.error = None
        self.duration_ms = None
        self.endpoint = None
        self.resolved = None
        self.started_at = None
        self.finished_at = None


def _compute_item(outcome: _ItemOutcome, analysis: str, snapshot: dict,
                  item_options: dict, cancel_event: threading.Event) -> _ItemOutcome:
    """Pool-thread work. Touches no database, returns everything by value.

    Keeping SQLite off the worker threads is deliberate: `sqlite3.Connection`
    objects cannot be shared across threads, and giving each worker its own
    connection would mean several writers on the same file.
    """
    if cancel_event.is_set():
        outcome.status = "cancelled"
        return outcome
    outcome.started_at = _now_iso()
    item_started = time.perf_counter()
    resolved: dict = {}
    try:
        endpoint, result = build_single(
            analysis, snapshot, None, item_options, resolved_out=resolved
        )
        outcome.endpoint = endpoint
        outcome.resolved = resolved
        outcome.peak_b, outcome.peak_e = peaks(result.get("results") or {})
        outcome.metrics = scalar_metrics(result.get("results") or {})
        outcome.status = "done"
    except Exception as exc:  # noqa: BLE001 — per-item failures don't stop the batch
        outcome.error = _message(exc)
        outcome.status = "error"
        log.debug("batch item %s failed: %s", outcome.file_id, outcome.error)
    outcome.duration_ms = int((time.perf_counter() - item_started) * 1000)
    outcome.finished_at = _now_iso()
    return outcome


def _execute_batch(conn, run: dict, options: dict, provenance: dict,
                   started: float) -> None:
    run_id = run["id"]
    batch = conn.execute(
        "SELECT * FROM batch_folders WHERE id = ? AND project_id = ?",
        (run["input_id"], run["project_id"]),
    ).fetchone()
    if batch is None:
        raise RunError("Batch folder not found")

    subset = [str(f) for f in (options.get("subset_file_ids") or [])]
    if subset:
        placeholders = ",".join("?" for _ in subset)
        files = conn.execute(
            f"""SELECT id, name, file_data, batch_run_number FROM project_files
                WHERE batch_folder_id = ? AND id IN ({placeholders})
                ORDER BY batch_run_number ASC""",
            (batch["id"], *subset),
        ).fetchall()
    else:
        files = conn.execute(
            """SELECT id, name, file_data, batch_run_number FROM project_files
               WHERE batch_folder_id = ?
               ORDER BY batch_run_number ASC""",
            (batch["id"],),
        ).fetchall()

    if not files:
        raise RunError("Batch folder contains no runs to execute")

    swept_keys = [
        r["param_key"]
        for r in conn.execute(
            "SELECT param_key FROM batch_sweep_axes WHERE batch_id = ? ORDER BY sort_order",
            (batch["id"],),
        ).fetchall()
    ]
    batch_mode = (dict(batch).get("batch_mode") or "").strip()
    design = batch_design(dict(batch).get("sweep_config"))

    total = len(files)
    conn.execute("DELETE FROM run_items WHERE run_id = ?", (run_id,))
    conn.execute(
        "UPDATE runs SET progress_total = ?, progress_done = 0 WHERE id = ?",
        (total, run_id),
    )

    item_options = dict(options)
    item_options.pop("subset_file_ids", None)
    item_options["grid_size"] = _opt_int(options, "grid_size", 200)
    # Batch items default to the standard mesh: ~4x faster than "fine", and the
    # per-item peaks a sweep compares barely depend on it (HVAC: the cable
    # surface is the first ring, 4e-6 apart at worst; DC: evaluated exactly on
    # the conductor surfaces).
    item_options["mesh"] = str(options.get("mesh") or "standard")
    analysis = "hvac-cross-section" if batch["cable_model_type"] == "hvac" else "dc-cross-section"

    # Insert every item up front so the UI can show the full list immediately.
    outcomes: list = []
    item_ids: dict = {}
    jobs: list = []
    for index, file_row in enumerate(files):
        file_id = file_row["id"]
        file_data = _json_obj(file_row["file_data"])
        item_params = _item_params(conn, batch["id"], file_id)
        conn.execute(
            """INSERT INTO run_items (run_id, file_id, run_number, params, status)
               VALUES (?, ?, ?, ?, 'pending')""",
            (run_id, file_id, file_row["batch_run_number"], _dumps(item_params)),
        )
        item_ids[file_id] = conn.execute("SELECT last_insert_rowid()").fetchone()[0]
        outcome = _ItemOutcome(index, file_id, file_row["batch_run_number"], item_params)
        outcomes.append(outcome)
        jobs.append((outcome, {
            "name": file_data.get("name") or file_row["name"],
            "tag": file_data.get("tag", ""),
            "magnetic": bool(file_data.get("magnetic")),
            "params": file_data.get("params") or {},
        }))
    conn.commit()

    workers = min(batch_workers(), total)
    cancel_event = threading.Event()
    completed: list = []
    done_count = failed_count = cancelled_count = 0
    first_error = None
    endpoint_used = None
    first_resolved = None
    cancelled = False

    log.info("batch run %s: %d items on %d worker(s)", run_id, total, workers)

    with ThreadPoolExecutor(max_workers=workers,
                            thread_name_prefix="em-batch") as pool:
        futures = {
            pool.submit(_compute_item, outcome, analysis, snapshot,
                        item_options, cancel_event): outcome
            for outcome, snapshot in jobs
        }
        try:
            # Consume in submission order rather than completion order: the
            # per-item DB writes stay on this thread either way, and in-order
            # consumption keeps progress_done monotonic *and* meaningful
            # (item N really is finished when it is counted).
            for future in list(futures):
                outcome = futures[future]
                result = future.result()
                completed.append(result)

                if result.status == "cancelled":
                    cancelled_count += 1
                elif result.status == "done":
                    done_count += 1
                    endpoint_used = endpoint_used or result.endpoint
                    first_resolved = first_resolved or result.resolved
                else:
                    failed_count += 1
                    first_error = first_error or result.error

                _write_item(conn, item_ids[result.file_id], result)
                conn.execute(
                    "UPDATE runs SET progress_done = ? WHERE id = ?",
                    (done_count + failed_count, run_id),
                )
                # Commit after every item so a poller sees progress advance.
                conn.commit()

                if not cancelled and _cancel_requested(conn, run_id):
                    cancelled = True
                    cancel_event.set()
                    log.info("batch run %s: cancellation requested", run_id)
        except BaseException:
            cancel_event.set()
            raise

    if cancelled:
        _record_cancelled(conn, run_id, started, done=done_count + failed_count)
        return

    series = [
        {
            "run_number": o.run_number,
            "file_id": o.file_id,
            "params": o.params,
            "peak_b": o.peak_b,
            "peak_e": o.peak_e,
            "metrics": o.metrics or {},
            "status": o.status,
        }
        for o in sorted(completed, key=lambda o: (o.run_number is None, o.run_number, o.index))
    ]

    b_values = [s["peak_b"] for s in series if s["peak_b"] is not None]
    e_values = [s["peak_e"] for s in series if s["peak_e"] is not None]
    summary = {
        "total": total,
        "done": done_count,
        "failed": failed_count,
        "cancelled": cancelled_count,
        "workers": workers,
        "peak_b_max": max(b_values) if b_values else None,
        "peak_b_min": min(b_values) if b_values else None,
        "peak_e_max": max(e_values) if e_values else None,
        "peak_e_min": min(e_values) if e_values else None,
        "swept_keys": swept_keys,
        "series": series,
        **design,
    }

    location = location_summary(batch_mode, swept_keys, series)
    if location:
        summary["location_summary"] = location
        summary["summary_kind"] = "location"
    else:
        summary["summary_kind"] = "parameter"

    all_failed = failed_count == total
    status = "error" if all_failed else "done"
    error_message = (
        f"All {total} batch runs failed: {first_error}" if all_failed else None
    )
    duration = int((time.perf_counter() - started) * 1000)
    endpoint = endpoint_used or _batch_endpoint(batch["cable_model_type"])
    conn.execute(
        """UPDATE runs
           SET status = ?, results = ?, plots = NULL, plots_encoding = 'json',
               endpoint = ?, duration_ms = ?, provenance = ?,
               finished_at = ?, error_message = ?
           WHERE id = ?""",
        (
            status,
            _dumps(summary),
            endpoint,
            duration,
            _dumps(_finish_provenance(provenance, first_resolved or {}, endpoint)),
            _now_iso(),
            error_message,
            run_id,
        ),
    )
    conn.commit()
    log.info("batch run %s finished: %d done, %d failed in %d ms",
             run_id, done_count, failed_count, duration)


def _write_item(conn, item_id: int, outcome: _ItemOutcome) -> None:
    conn.execute(
        """UPDATE run_items
           SET peak_b = ?, peak_e = ?, metrics = ?, status = ?, error_message = ?,
               duration_ms = ?, started_at = ?, finished_at = ?
           WHERE id = ?""",
        (outcome.peak_b, outcome.peak_e,
         _dumps(outcome.metrics) if outcome.metrics else None,
         outcome.status, outcome.error,
         outcome.duration_ms, outcome.started_at, outcome.finished_at, item_id),
    )
    if outcome.status in ("done", "error"):
        conn.execute(
            """UPDATE project_files
               SET calc_peak_b_field = ?, calc_peak_e_field = ?, calc_status = ?
               WHERE id = ?""",
            (outcome.peak_b, outcome.peak_e, outcome.status, outcome.file_id),
        )


def _batch_endpoint(cable_model_type: str) -> str:
    return ENDPOINT_HVAC_NONMAG if cable_model_type == "hvac" else ENDPOINT_DC_BIPOLE


def _item_params(conn, batch_id: str, file_id: str) -> dict:
    rows = conn.execute(
        """SELECT param_key, param_value FROM batch_run_parameters
           WHERE batch_id = ? AND file_id = ?""",
        (batch_id, file_id),
    ).fetchall()
    return {r["param_key"]: r["param_value"] for r in rows}


# ── Location-batch summary ──────────────────────────────────────────

_EARTH_RADIUS_M = 6_371_008.8

#: A location batch's sweep axes are the synthetic lat/lng/date/earth-field
#: ones written by batch generation, not user-chosen parameters. Plotting peak
#: against "lat" produces a meaningless scatter, so the summary is rebuilt
#: against distance along the transect instead.
_LOCATION_AXES = {"lat", "lng", "lon", "wmm_date", "B_EARTH_X", "B_EARTH_Y", "B_EARTH_Z"}


def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """Great-circle distance in metres between two WGS-84 points."""
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    dphi = phi2 - phi1
    dlambda = math.radians(lon2 - lon1)
    a = (math.sin(dphi / 2) ** 2
         + math.cos(phi1) * math.cos(phi2) * math.sin(dlambda / 2) ** 2)
    return 2 * _EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(a)))


def is_location_batch(batch_mode: str, swept_keys) -> bool:
    if (batch_mode or "").strip() == "location":
        return True
    keys = set(swept_keys or ())
    return bool(keys) and keys.issubset(_LOCATION_AXES)


def _coord(params: dict, *names):
    for name in names:
        raw = (params or {}).get(name)
        if _blank(raw):
            continue
        try:
            value = float(raw)
        except (TypeError, ValueError):
            continue
        if math.isfinite(value):
            return value
    return None


def location_summary(batch_mode: str, swept_keys, series: list) -> dict | None:
    """Peak vs transect distance, one series per WMM date.

    Shape (consumed by the Run Builder's batch summary chart):

    ```
    {
      "x_key":   "distance_km" | "run_number",
      "x_label": "Distance along route (km)",
      "series": [
        {"date": "01/01/2026", "label": "01/01/2026", "points": [
            {"run_number": 1, "distance_km": 0.0, "distance_m": 0.0,
             "lat": 50.9, "lng": 1.4, "peak_b": 12.3, "peak_e": null,
             "status": "done"},
            ...
        ]}
      ]
    }
    ```

    Distance is cumulative haversine along the points of that date, in the
    order the batch generated them, starting at 0. When a point has no usable
    lat/lng the x axis falls back to the run number and `distance_km` is null.
    """
    if not series or not is_location_batch(batch_mode, swept_keys):
        return None

    groups: dict = {}
    for entry in series:
        params = entry.get("params") or {}
        date = str(params.get("wmm_date") or "").strip()
        groups.setdefault(date, []).append(entry)

    has_coords = True
    out_series = []
    for date in sorted(groups, key=_date_sort_key):
        rows = sorted(
            groups[date],
            key=lambda e: (e.get("run_number") is None, e.get("run_number") or 0),
        )
        points = []
        cumulative = 0.0
        previous = None
        for entry in rows:
            params = entry.get("params") or {}
            lat = _coord(params, "lat")
            lng = _coord(params, "lng", "lon")
            if lat is None or lng is None:
                has_coords = False
                distance_m = None
            else:
                if previous is not None:
                    cumulative += haversine_m(previous[0], previous[1], lat, lng)
                previous = (lat, lng)
                distance_m = cumulative
            points.append({
                "run_number": entry.get("run_number"),
                "file_id": entry.get("file_id"),
                "lat": lat,
                "lng": lng,
                "distance_m": None if distance_m is None else round(distance_m, 3),
                "distance_km": None if distance_m is None else round(distance_m / 1000.0, 6),
                "peak_b": entry.get("peak_b"),
                "peak_e": entry.get("peak_e"),
                "status": entry.get("status"),
            })
        out_series.append({
            "date": date or None,
            "label": date or "All points",
            "points": points,
        })

    x_key = "distance_km" if has_coords else "run_number"
    return {
        "x_key": x_key,
        "x_label": ("Distance along route (km)" if has_coords else "Run number"),
        "series": out_series,
    }


def _date_sort_key(date: str):
    """Sort DD/MM/YYYY chronologically; anything unparseable sorts last."""
    parts = (date or "").split("/")
    if len(parts) == 3:
        try:
            return (0, int(parts[2]), int(parts[1]), int(parts[0]))
        except ValueError:
            pass
    return (1, 0, 0, 0)


# ── Terminal writes on a fresh connection ───────────────────────────

def _record_failure(run_id: str, message: str, started: float) -> None:
    """Write a terminal error onto the run using a fresh connection."""
    duration = int((time.perf_counter() - started) * 1000)
    try:
        with get_db() as conn:
            conn.execute(
                """UPDATE runs
                   SET status = 'error', error_message = ?, finished_at = ?,
                       duration_ms = ?, cancel_requested = 0
                   WHERE id = ?""",
                (message, _now_iso(), duration, run_id),
            )
            conn.execute(
                """UPDATE run_items SET status = 'error',
                       error_message = COALESCE(error_message, ?)
                    WHERE run_id = ? AND status IN ('pending', 'running')""",
                (message, run_id),
            )
            conn.commit()
    except sqlite3.Error:
        # Nothing further we can do — the run stays 'running' and the start-up
        # recovery sweep will fail it on the next restart.
        log.error("could not record the failure of run %s", run_id, exc_info=True)


def _record_terminal_cancel(run_id: str, started: float) -> None:
    try:
        with get_db() as conn:
            _record_cancelled(conn, run_id, started)
    except sqlite3.Error:
        log.error("could not record the cancellation of run %s", run_id, exc_info=True)
