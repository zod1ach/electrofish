"""
Batch file generation logic.
Generates parameter files by computing cartesian product of sweep values
or interpolating location transects with WMM lookups.
"""

import calendar
import json
import math
import re
import sqlite3
import uuid
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from itertools import product as cartesian_product
from typing import Any

import numpy as np

# Imported under an alias, not as the `geo` module: `_generate_location_files`
# binds a local `geo = _geomag()` (the pygeomag handle) that would shadow it.
from calculations.geo import haversine_km as geo_haversine_km

# Strict DD/MM/YYYY. Anchored at both ends on purpose: unanchored, a string
# such as "13/01/2024-ish" or "01/01/20255" would parse as a valid date and the
# trailing garbage would flow on into the WMM lookup.
DDMMYYYY_RE = re.compile(r"^(\d{2})/(\d{2})/(\d{4})$")

DATE_FORMAT_HINT = "dates must be written DD/MM/YYYY (for example 01/06/2026)"


class BatchDateError(ValueError):
    """A batch was asked for a date the WMM model cannot answer for.

    Raised by the generation layer; `batch_files.create_batch` turns it into an
    HTTP 400 *before* any file row is written, so a batch is never created
    half-wrong.
    """


class BatchDesignError(ValueError):
    """A one-at-a-time batch cannot be built from the values it was given.

    Like `BatchDateError`, `batch_files.create_batch` turns it into an HTTP 400
    before any row is written.
    """


#: `sweep_config["design"]` of a one-at-a-time (sensitivity) batch. A batch
#: without the key is a cartesian product of its sweep values.
DESIGN_ONE_AT_A_TIME = "one_at_a_time"
DESIGN_EVERY_COMBINATION = "every_combination"
DESIGNS = (DESIGN_EVERY_COMBINATION, DESIGN_ONE_AT_A_TIME)


def _parse_ddmmyyyy(s: str) -> date | None:
    """Parse a strict DD/MM/YYYY string to a date object, else None."""
    if not isinstance(s, str):
        return None
    m = DDMMYYYY_RE.match(s.strip())
    if not m:
        return None
    try:
        return date(int(m.group(3)), int(m.group(2)), int(m.group(1)))
    except ValueError:
        return None


def parse_ddmmyyyy(s: str) -> date | None:
    """Public alias — used by the Pydantic validators in `batch_files`."""
    return _parse_ddmmyyyy(s)


def _days_in_month(year: int, month: int) -> int:
    """Return number of days in a given month."""
    return calendar.monthrange(year, month)[1]


def _date_str_to_decimal(date_str: str) -> float | None:
    """Convert DD/MM/YYYY to decimal year for pygeomag."""
    d = _parse_ddmmyyyy(date_str)
    if not d:
        return None
    year_start = date(d.year, 1, 1)
    year_end = date(d.year + 1, 1, 1)
    fraction = (d - year_start).days / (year_end - year_start).days
    return d.year + fraction


# ── WMM life span ──────────────────────────────────────────────────────
#
# `pygeomag.GeoMag` refuses a decimal year outside its coefficient file's
# five-year life span with "Time extends beyond model 5-year life span". Every
# single-run path surfaces that. Batch generation does not pass
# `allow_date_outside_lifespan=True` or fall back to the hard-coded constants
# 9578/2588/53601 nT, which would let a mistyped year write plausible but wrong
# Earth fields into hundreds of files with no marker at all. Instead, batches
# validate every expanded date up front and refuse the whole request.

_GEOMAG_SINGLETON = None


def _geomag():
    """One shared GeoMag instance — constructing it parses a coefficient file."""
    global _GEOMAG_SINGLETON
    if _GEOMAG_SINGLETON is None:
        from pygeomag import GeoMag
        _GEOMAG_SINGLETON = GeoMag()
    return _GEOMAG_SINGLETON


def wmm_model_name() -> str:
    """The WMM coefficient set in use, e.g. 'WMM-2025'."""
    return str(getattr(_geomag(), "model", "WMM"))


def wmm_life_span() -> tuple[float, float]:
    """The model's valid decimal-year range, inclusive at both ends."""
    span = getattr(_geomag(), "life_span", (2025.0, 2030.0))
    return float(span[0]), float(span[1])


def _decimal_to_date_str(dec: float) -> str:
    """Render a decimal year back as DD/MM/YYYY (for the error message)."""
    year = int(dec)
    year_start = date(year, 1, 1)
    days_in_year = (date(year + 1, 1, 1) - year_start).days
    return (year_start + timedelta(days=round((dec - year) * days_in_year))).strftime("%d/%m/%Y")


def wmm_window_hint() -> str:
    """Human-readable statement of the accepted date range."""
    lo, hi = wmm_life_span()
    return (
        f"{wmm_model_name()} is valid for dates from "
        f"{_decimal_to_date_str(lo)} to {_decimal_to_date_str(hi)}"
    )


def date_is_usable(date_str: str) -> bool:
    """True when `date_str` parses and sits inside the WMM life span."""
    dec = _date_str_to_decimal(date_str)
    if dec is None:
        return False
    lo, hi = wmm_life_span()
    return lo <= dec <= hi


def resolve_batch_dates(
    date_sweep: dict[str, Any] | None,
    base_params: dict[str, str] | None,
) -> list[str]:
    """The dates a location batch will actually use, in run order.

    `expand_dates` yields "" when there is no date sweep; the generator then
    falls back to the parent file's `wmm_date`. Applying that fallback here
    means validation sees exactly the strings the generator will use.
    """
    fallback = ((base_params or {}).get("wmm_date") or "").strip()
    return [(d or fallback) for d in expand_dates(date_sweep)]


def check_batch_dates(dates: list[str]) -> None:
    """Raise `BatchDateError` naming every unusable date in one message.

    All dates are reported together so a user fixing a sweep does not have to
    discover them one failed request at a time.
    """
    if not dates:
        return

    missing = any(not d for d in dates)
    # dict, not set: preserves order and de-duplicates a repeated bad date.
    bad = list(dict.fromkeys(d for d in dates if d and not date_is_usable(d)))

    if missing:
        raise BatchDateError(
            "This batch has no WMM date. Set a date on the parent cable file or "
            f"add a date sweep before generating it — {wmm_window_hint()}."
        )
    if bad:
        listed = ", ".join(bad[:20]) + (f" (and {len(bad) - 20} more)" if len(bad) > 20 else "")
        raise BatchDateError(
            f"{len(bad)} date(s) cannot be used: {listed}. {wmm_window_hint()}; "
            f"{DATE_FORMAT_HINT}. No files were created."
        )


def expand_dates(date_sweep: dict[str, Any] | None) -> list[str]:
    """Expand date sweep config into a list of DD/MM/YYYY date strings."""
    if not date_sweep:
        return [""]

    mode = date_sweep.get("mode", "single")
    start_str = date_sweep.get("start_date", "")

    if not start_str:
        return [""]

    start = _parse_ddmmyyyy(start_str)
    if not start:
        return [start_str]

    if mode == "single":
        return [start_str]

    if mode == "daily":
        end_str = date_sweep.get("end_date", "")
        end = _parse_ddmmyyyy(end_str)
        if not end or end < start:
            return [start_str]
        dates = []
        current = start
        while current <= end:
            dates.append(current.strftime("%d/%m/%Y"))
            current += timedelta(days=1)
        return dates

    if mode == "monthly":
        num_months = max(1, date_sweep.get("num_months", 1))
        dates = []
        for i in range(num_months):
            year = start.year + (start.month - 1 + i) // 12
            month = (start.month - 1 + i) % 12 + 1
            day = min(start.day, _days_in_month(year, month))
            d = date(year, month, day)
            dates.append(d.strftime("%d/%m/%Y"))
        return dates

    return [start_str]


def generate_batch_files(
    conn: sqlite3.Connection,
    batch_id: str,
    project_id: str,
    batch_tag: str,
    cable_model_type: str,
    batch_mode: str,
    base_params: dict[str, str],
    sweep_parameters: list[Any],
):
    """Generate files from cartesian product of sweep parameter values."""
    # Build value lists from sweep params
    axes_values = [sp.values for sp in sweep_parameters]
    axes_keys = [sp.key for sp in sweep_parameters]

    if not axes_values:
        return

    combinations = list(cartesian_product(*axes_values))
    pad_width = max(3, len(str(len(combinations))))

    is_magnetic = batch_mode == "magnetic"

    file_rows = []
    param_rows = []

    for run_num, combo in enumerate(combinations, 1):
        # Build complete param set: base + swept overrides
        params = {**base_params}
        swept = {}
        for key, value in zip(axes_keys, combo, strict=False):
            params[key] = str(value)
            swept[key] = value

        # Format run name
        swept_str = ", ".join(f"{k}={v}" for k, v in swept.items())
        run_name = f"Run {str(run_num).zfill(pad_width)}: {swept_str}"
        run_tag = f"{batch_tag}/run{str(run_num).zfill(pad_width)}"

        # File data JSON
        file_data = json.dumps({
            "name": run_name,
            "tag": run_tag,
            "magnetic": is_magnetic,
            "params": params,
        })

        file_id = uuid.uuid4().hex
        now = datetime.now(UTC).isoformat()

        file_rows.append((
            file_id, project_id, "cable", cable_model_type,
            run_name, file_data, batch_id, run_num, now, now,
        ))

        # Param index rows for filtering
        for key, value in swept.items():
            param_rows.append((file_id, batch_id, key, value))

    # Bulk insert files
    conn.executemany(
        """INSERT INTO project_files
           (id, project_id, category, sub_type, name, file_data,
            batch_folder_id, batch_run_number, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        file_rows,
    )

    # Bulk insert param index
    if param_rows:
        conn.executemany(
            """INSERT INTO batch_run_parameters
               (file_id, batch_id, param_key, param_value)
               VALUES (?, ?, ?, ?)""",
            param_rows,
        )


# ── One parameter at a time (sensitivity) ──────────────────────────────
#
# A sensitivity batch holds 2N + 1 members: the parent file's own values, then
# each chosen parameter at its low and at its high value with every other one
# left at base. Every member records all N parameters in
# `batch_run_parameters`, so a reader can tell which one moved, and which way,
# by comparing them with the per-axis base kept in `sweep_config`.

#: Significant figures kept on a computed low/high, so 10 % of 0.035 is 0.0035
#: and not 0.0035000000000000005.
_DESIGN_SIG_FIGS = 12


def tidy_number(value: float) -> float:
    """`value` rounded to 12 significant figures."""
    return float(f"{value:.{_DESIGN_SIG_FIGS}g}")


def format_param(value: float) -> str:
    """A parameter value as stored in `file_data.params` ("900", "0.0315")."""
    return f"{tidy_number(value):.{_DESIGN_SIG_FIGS}g}"


def _field(source: Any, name: str, default: Any = None) -> Any:
    if isinstance(source, dict):
        return source.get(name, default)
    return getattr(source, name, default)


def resolve_sensitivity_axes(
    base_params: dict[str, str],
    parameters: list[Any],
    default: Callable[[str], Any] | None = None,
) -> list[dict[str, Any]]:
    """Low, base and high of every parameter in a one-at-a-time batch.

    `parameters` are `SensitivityParameterIn` models (or dicts of the same
    shape). The base is the parent file's value, or `default(key)` when the
    file does not carry the key (the value the calculator would use). A
    percentage gives base ± |base| × percent / 100; absolute values are used
    as given. Raises `BatchDesignError` naming the first parameter that cannot
    be varied.
    """
    if not parameters:
        raise BatchDesignError("Choose at least one parameter to vary one at a time.")

    axes: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in parameters:
        key = str(_field(item, "key", ""))
        label = str(_field(item, "label", "") or key)
        unit = str(_field(item, "unit", "") or "")
        mode = str(_field(item, "mode", "percent") or "percent")
        if key in seen:
            raise BatchDesignError(f"{label} is listed twice.")
        seen.add(key)

        raw_base = str((base_params or {}).get(key, "")).strip()
        if not raw_base and default is not None:
            fallback = default(key)
            raw_base = "" if fallback is None else str(fallback).strip()
        try:
            base = float(raw_base)
        except ValueError:
            base = math.nan
        if not math.isfinite(base):
            raise BatchDesignError(
                f"{label} has no numeric value in the parent file, so there is no "
                "base value to vary it from."
            )

        percent = None
        if mode == "percent":
            percent = float(_field(item, "percent", 10.0) or 0.0)
            if not math.isfinite(percent) or percent <= 0:
                raise BatchDesignError(f"{label}: the percentage must be greater than 0.")
            delta = abs(base) * percent / 100.0
            if delta == 0:
                raise BatchDesignError(
                    f"{label} is 0 in the parent file, so a percentage does not change "
                    "it. Give absolute low and high values instead."
                )
            low, high = tidy_number(base - delta), tidy_number(base + delta)
        else:
            low_raw, high_raw = _field(item, "low"), _field(item, "high")
            if low_raw is None or high_raw is None:
                raise BatchDesignError(f"{label}: give both a low and a high value.")
            low, high = float(low_raw), float(high_raw)
            if not (math.isfinite(low) and math.isfinite(high)):
                raise BatchDesignError(f"{label}: the low and high values must be numbers.")
            if low >= high:
                raise BatchDesignError(f"{label}: the low value must be below the high value.")
            if low == base or high == base:
                raise BatchDesignError(
                    f"{label}: the low and high values must both differ from the base "
                    f"value ({format_param(base)})."
                )

        axes.append({
            "key": key,
            "label": label,
            "unit": unit,
            "mode": mode,
            "percent": percent,
            "low": low,
            "base": base,
            "high": high,
        })
    return axes


def sensitivity_member_count(axes: list[Any]) -> int:
    """2N + 1: the base, then each parameter at its low and at its high."""
    return 2 * len(axes) + 1 if axes else 0


def generate_one_at_a_time_files(
    conn: sqlite3.Connection,
    batch_id: str,
    project_id: str,
    batch_tag: str,
    cable_model_type: str,
    batch_mode: str,
    base_params: dict[str, str],
    axes: list[dict[str, Any]],
):
    """Write the 2N + 1 members of a one-at-a-time batch, base first."""
    if not axes:
        return

    members: list[tuple[dict[str, Any] | None, str]] = [(None, "base")]
    for axis in axes:
        members.append((axis, "low"))
        members.append((axis, "high"))
    pad_width = max(3, len(str(len(members))))
    is_magnetic = batch_mode == "magnetic"
    base_values = {axis["key"]: axis["base"] for axis in axes}

    file_rows = []
    param_rows = []
    for run_num, (axis, level) in enumerate(members, 1):
        params = {**base_params}
        # A base taken from the parameter's default is written out, so every
        # member carries the value it was computed with.
        for key, value in base_values.items():
            if not str(params.get(key, "")).strip():
                params[key] = format_param(value)
        swept = dict(base_values)
        number = str(run_num).zfill(pad_width)
        if axis is None:
            run_name = f"Run {number}: base values"
        else:
            value = axis[level]
            params[axis["key"]] = format_param(value)
            swept[axis["key"]] = value
            run_name = f"Run {number}: {axis['key']}={format_param(value)} ({level})"
        run_tag = f"{batch_tag}/run{number}"

        file_data = json.dumps({
            "name": run_name,
            "tag": run_tag,
            "magnetic": is_magnetic,
            "params": params,
        })
        file_id = uuid.uuid4().hex
        now = datetime.now(UTC).isoformat()
        file_rows.append((
            file_id, project_id, "cable", cable_model_type,
            run_name, file_data, batch_id, run_num, now, now,
        ))
        for key, value in swept.items():
            param_rows.append((file_id, batch_id, key, value))

    conn.executemany(
        """INSERT INTO project_files
           (id, project_id, category, sub_type, name, file_data,
            batch_folder_id, batch_run_number, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        file_rows,
    )
    conn.executemany(
        """INSERT INTO batch_run_parameters
           (file_id, batch_id, param_key, param_value)
           VALUES (?, ?, ?, ?)""",
        param_rows,
    )


def generate_location_batch(
    conn: sqlite3.Connection,
    batch_id: str,
    project_id: str,
    batch_tag: str,
    cable_model_type: str,
    base_params: dict[str, str],
    location_config: dict[str, Any],
    is_magnetic: bool = False,
):
    """Generate files along a transect line with WMM lookups at each point × date."""
    waypoints = location_config.get("waypoints", [])
    total_points = location_config.get("total_points", 10)
    method = location_config.get("interpolation", "linear")

    if len(waypoints) < 2:
        return

    # Interpolate points along the transect
    points = _interpolate_transect(waypoints, total_points, method)

    # Expand dates from sweep config, with the parent file's wmm_date as the
    # fallback for an empty entry, then refuse the whole batch if any of them
    # is unusable. `create_batch` runs the same check before it writes the
    # batch_folders row; this call is the second line of defence for any other
    # caller, and it still runs before the first file row is built.
    date_sweep = location_config.get("date_sweep", None)
    dates = resolve_batch_dates(date_sweep, base_params)
    check_batch_dates(dates)
    multi_date = len(dates) > 1

    # Single GeoMag instance for all lookups (performance)
    geo = _geomag()

    total = len(points) * len(dates)
    pad_width = max(3, len(str(total)))
    file_rows = []
    param_rows = []

    run_num = 0
    for wmm_date_str in dates:
        # `check_batch_dates` above guarantees this parses and is in range.
        wmm_decimal = _date_str_to_decimal(wmm_date_str)

        for point in points:
            run_num += 1
            lat, lng = point["lat"], point["lng"]

            # WMM lookup for earth field components. No `allow_date_outside_
            # lifespan` and no except-fallback: a failure here means a real
            # problem, and it must reach the user rather than becoming a
            # plausible-looking constant.
            try:
                result = geo.calculate(glat=lat, glon=lng, alt=0, time=wmm_decimal)
            except Exception as exc:
                raise BatchDateError(
                    f"WMM lookup failed for {wmm_date_str} at "
                    f"lat {lat:.4f}, lng {lng:.4f}: {exc}. No files were created."
                ) from exc
            b_earth_x, b_earth_y, b_earth_z = result.x, result.y, result.z

            # Build param set with WMM overrides
            params = {**base_params}
            params["B_earth_X"] = str(b_earth_x)
            params["B_earth_Y"] = str(b_earth_y)
            params["B_earth_Z"] = str(b_earth_z)
            effective_date = wmm_date_str if wmm_date_str else base_params.get("wmm_date", "")
            if effective_date:
                params["wmm_date"] = effective_date

            swept = {
                "lat": lat,
                "lng": lng,
                "wmm_date": effective_date,
                "B_EARTH_X": b_earth_x,
                "B_EARTH_Y": b_earth_y,
                "B_EARTH_Z": b_earth_z,
            }

            date_label = f"{effective_date}, " if multi_date else ""
            run_name = f"Run {str(run_num).zfill(pad_width)}: {date_label}lat={lat:.4f}, lng={lng:.4f}"
            run_tag = f"{batch_tag}/run{str(run_num).zfill(pad_width)}"

            file_data = json.dumps({
                "name": run_name,
                "tag": run_tag,
                "magnetic": is_magnetic,
                "params": params,
            })

            file_id = uuid.uuid4().hex
            now = datetime.now(UTC).isoformat()

            file_rows.append((
                file_id, project_id, "cable", cable_model_type,
                run_name, file_data, batch_id, run_num, now, now,
            ))

            for key, value in swept.items():
                param_rows.append((file_id, batch_id, key, value))

    # Bulk insert
    conn.executemany(
        """INSERT INTO project_files
           (id, project_id, category, sub_type, name, file_data,
            batch_folder_id, batch_run_number, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        file_rows,
    )

    if param_rows:
        conn.executemany(
            """INSERT INTO batch_run_parameters
               (file_id, batch_id, param_key, param_value)
               VALUES (?, ?, ?, ?)""",
            param_rows,
        )


def _interpolate_transect(
    waypoints: list[dict[str, float]],
    total_points: int,
    method: str = "linear",
) -> list[dict[str, float]]:
    """Interpolate evenly-spaced points along a polyline of waypoints."""
    if len(waypoints) < 2 or total_points < 1:
        return []

    lats = [w["lat"] for w in waypoints]
    lngs = [w["lng"] for w in waypoints]

    # Cumulative distance along polyline
    dists = [0.0]
    for i in range(1, len(lats)):
        d = _haversine_km(lats[i - 1], lngs[i - 1], lats[i], lngs[i])
        dists.append(dists[-1] + d)

    total_dist = dists[-1]
    if total_dist == 0:
        return [{"lat": lats[0], "lng": lngs[0]}]

    # Evenly spaced sample distances
    sample_d = np.linspace(0, total_dist, total_points)

    # Interpolate
    interp_lats = np.interp(sample_d, dists, lats)
    interp_lngs = np.interp(sample_d, dists, lngs)

    return [
        {"lat": round(float(lat), 6), "lng": round(float(lng), 6)}
        for lat, lng in zip(interp_lats, interp_lngs, strict=False)
    ]


def _haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    """Great-circle distance in km — thin alias for `calculations.geo`.

    One spherical distance, one implementation (and one Earth radius,
    6371.0088 km): see `calculations/geo.py`. The name is kept because it
    is the local call-site vocabulary and returns a plain float.
    """
    return float(geo_haversine_km(lat1, lng1, lat2, lng2))
