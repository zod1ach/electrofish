"""DC cable route profile: the cable's field along a geographic route.

A DC cable's own field is the same at every point of the route: the
conductors, their spacing and the current do not change. What changes from
point to point is everything that field is added to — the Earth's field (the
WMM at each point), the cable's heading and slope relative to it, and, with
bathymetry, how far below the sea surface the cable lies. This module samples
the route and reports those changes:

* the route itself: distance, heading, seabed elevation and slope;
* the Earth's field at each sample and its angle to the cable;
* the disturbance along a line across the cable at the seabed: how much the
  field's direction and strength change, out to a corridor half-width either
  side;
* the same at the sea surface, where the water depth comes from bathymetry:
  the compass deviation a vessel would see, the change in the field's
  direction, and the cable's own field;
* the field on a ring ``eval_distance`` from the cable axis.

Every sample is a DC cross-section (``api/dc_bipole.py``) with that sample's
Earth field, heading and slope: the same conductor layout
(``fa.dc_layout``), the same line-current field (``fa.dc_line_field``) and
the same rotation of the Earth's field into the cable frame (MATLAB lines
748-757). A route sample and a cross-section run with those inputs therefore
agree exactly.

The cable frame: ``x`` is horizontal and across the cable (to the right
looking along the heading), ``y`` is up for a level cable, and the cable axis
``z`` points along the heading. A positive slope tilts the axis upwards, so a
seabed that rises along the route gives a positive slope.
"""

from __future__ import annotations

import math
from datetime import datetime

import numpy as np
from fastapi import APIRouter
from pydantic import BaseModel, Field, field_validator

from calculations import field_analysis as fa
from calculations import geo

from .plot_helpers import LINE_COLORS, line_plot, multi_line_plot, surface_plot

router = APIRouter()

try:
    from pygeomag import GeoMag
    WMM_AVAILABLE = True
except ImportError:
    WMM_AVAILABLE = False

#: Route samples one run may compute.
MAX_SAMPLES = 20000
#: Route samples stored on a run for the map, the explorer and the CSV.
MAX_STORED_POINTS = 2000
#: The automatic corridor reaches out to where the cable's own field has
#: fallen to this fraction of the Earth's (about 500 nT).
REACH_FRACTION = 0.01
#: Points on the reference ring around the cable axis.
RING_POINTS = 360
#: Corridor colour ranges run to this percentile of the values (see colour_top).
COLOUR_PERCENTILE = 98.0

_NICE_STEPS = (1.0, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0, 6.0, 8.0, 10.0)


class Cable3DRequest(BaseModel):
    route_coords: list[list[float]]  # [[lon, lat], ...]
    cable_config: str = Field(
        "bipole",
        description="'bipole', 'monopole' or 'monopole_return' — as the cross-section.",
    )
    r_DC: float = Field(0.060)
    cable_angle: float = Field(
        15.119, description="Degrees from true north towards east; used when bearing_mode is 'fixed'"
    )
    cable_slope: float = Field(
        0, description="Degrees; positive tilts the cable axis up along its heading"
    )
    I_DC: float = Field(1000)
    step_size: float = Field(100, description="metres between sample points")
    date: str = ""
    bearing_mode: str = Field(
        "route",
        description="'route' (default) takes the cable bearing from the local "
                    "route direction at each sample; 'fixed' uses cable_angle "
                    "everywhere, as though the route ran straight.",
    )
    eval_distance: float = Field(
        1.0,
        description="Radius (m) from the cable axis of the reference ring.",
    )
    pole_spacing: float | None = Field(
        None,
        description="Centre-to-centre distance between the two poles (m). "
                    "Null means 2*r_DC, the touching-conductor layout.",
    )
    circuit_separation: float = Field(
        0, description="Centre-to-centre distance to a second circuit (m)."
    )
    circuit_polarity: str = Field(
        "opposite", description="Second circuit's pole order: 'opposite' or 'same'."
    )
    return_radius: float | None = Field(None, description="Monopole with return: return cable radius (m)")
    return_spacing: float | None = Field(None, description="Monopole with return: centre spacing (m)")
    buried: bool = Field(False, description="Cable buried below the seabed")
    burial_depth: float = Field(1.0, description="Depth from the seabed down to the cable centre (m)")
    bathymetry: str = Field(
        "global",
        description="'global' samples the built-in world relief model; 'none' uses "
                    "water_depth everywhere (or leaves the sea surface out).",
    )
    water_depth: float | None = Field(
        None, description="Water depth (m) when bathymetry is 'none'. Null: no sea-surface outputs."
    )
    slope_mode: str = Field(
        "seabed",
        description="'seabed' (default) tilts the cable with the seabed along the route "
                    "when bathymetry is in use; 'fixed' keeps cable_slope everywhere.",
    )
    seabed_half_width: float | None = Field(
        None, description="Half-width (m) of the seabed corridor. Null: automatic."
    )
    surface_half_width: float | None = Field(
        None, description="Half-width (m) of the sea-surface corridor. Null: automatic."
    )
    angle_threshold: float = Field(
        1.0, description="Direction change (°) the disturbed seabed width is measured at."
    )
    cover_segments: str | list | None = Field(
        None,
        description="How the cable is installed along stretches of the route, overriding the "
                    "file's burial: one 'from_km, to_km, kind, depth_m' per line (or a list of "
                    "{from_km, to_km, kind, depth_m}), kind 'buried' (depth to the cable centre), "
                    "'surface' (laid on the seabed) or 'berm' (on the seabed under a rock berm "
                    "that reaches depth_m above the seabed).",
    )
    sensor_height: float | None = Field(
        None,
        description="A third level the corridors are measured at: height (m) above the seabed, "
                    "or depth below the sea surface with sensor_reference 'surface'.",
    )
    sensor_reference: str = Field("seabed", description="'seabed' or 'surface'")
    summary_bin_km: float = Field(1.0, description="Length of each stretch in the summary by distance (km)")
    corridor_samples: int = Field(121, description="Points across each corridor")
    corridor_columns: int = Field(480, description="Route positions in each corridor map")
    dpi: int = Field(150, description="Plot DPI (72-600)")

    @field_validator("cable_config")
    @classmethod
    def _config(cls, value: str) -> str:
        kind = (value or "bipole").strip().lower()
        if kind not in fa.DC_CONFIGS:
            raise ValueError(
                "Cable configuration must be bipole, monopole or monopole_return "
                f"(got '{value}')"
            )
        return kind

    @field_validator("step_size")
    @classmethod
    def _step(cls, value: float) -> float:
        if not math.isfinite(value) or value <= 0:
            raise ValueError("Step size must be greater than 0 m")
        return float(value)

    @field_validator("burial_depth")
    @classmethod
    def _depth(cls, value: float) -> float:
        if not math.isfinite(value) or value <= 0:
            raise ValueError("Burial depth must be greater than 0 m")
        return float(value)

    @field_validator("eval_distance")
    @classmethod
    def _eval(cls, value: float) -> float:
        if not math.isfinite(value) or value <= 0:
            raise ValueError("Evaluation distance must be greater than 0 m")
        return float(value)

    @field_validator("water_depth")
    @classmethod
    def _water(cls, value: float | None) -> float | None:
        if value is None:
            return None
        if not math.isfinite(value) or value <= 0:
            raise ValueError("Water depth must be greater than 0 m")
        return float(value)

    @field_validator("seabed_half_width", "surface_half_width")
    @classmethod
    def _half_width(cls, value: float | None) -> float | None:
        if value is None:
            return None
        if not math.isfinite(value) or value <= 0:
            raise ValueError("A corridor half-width must be greater than 0 m")
        return float(value)

    @field_validator("angle_threshold")
    @classmethod
    def _threshold(cls, value: float) -> float:
        if not math.isfinite(value) or value <= 0 or value >= 180:
            raise ValueError("The direction-change threshold must be between 0° and 180°")
        return float(value)

    @field_validator("corridor_samples")
    @classmethod
    def _samples(cls, value: int) -> int:
        value = int(value)
        if value < 21 or value > 401:
            raise ValueError("Corridor samples must be between 21 and 401")
        return value | 1  # odd, so the line passes through x = 0

    @field_validator("corridor_columns")
    @classmethod
    def _columns(cls, value: int) -> int:
        value = int(value)
        if value < 20 or value > 1000:
            raise ValueError("Corridor columns must be between 20 and 1000")
        return value

    @field_validator("bearing_mode", "slope_mode", "bathymetry", "sensor_reference")
    @classmethod
    def _lower(cls, value: str) -> str:
        return (value or "").strip().lower()

    @field_validator("cover_segments")
    @classmethod
    def _segments(cls, value):
        return parse_cover_segments(value)

    @field_validator("sensor_height")
    @classmethod
    def _sensor(cls, value: float | None) -> float | None:
        if value is None:
            return None
        if not math.isfinite(value) or value < 0:
            raise ValueError("The sensor height must be 0 m or more")
        return float(value)

    @field_validator("summary_bin_km")
    @classmethod
    def _bin(cls, value: float) -> float:
        if not math.isfinite(value) or value <= 0:
            raise ValueError("The summary stretch length must be greater than 0 km")
        return float(value)


#: Installation kinds along a route, and the words accepted for each.
COVER_KINDS = {
    "buried": "buried", "burial": "buried", "trenched": "buried",
    "surface": "surface", "surface-laid": "surface", "surface laid": "surface",
    "exposed": "surface", "laid": "surface",
    "berm": "berm", "rock": "berm", "rock berm": "berm", "rock-berm": "berm",
    "rock placement": "berm", "protected": "berm",
}


def parse_cover_segments(value) -> list[dict] | None:
    """Stretches of the route with their own installation, from text or a list.

    Text is one ``from_km, to_km, kind, depth_m`` per line (``#`` starts a
    comment; a surface-laid stretch needs no depth). Returns a list of
    ``{from_km, to_km, kind, depth_m}`` sorted by start, or None when empty.
    """
    if value is None:
        return None
    rows: list = []
    if isinstance(value, str):
        for number, line in enumerate(value.replace(";", "\n").splitlines(), start=1):
            text = line.split("#", 1)[0].strip()
            if not text:
                continue
            parts = [p.strip() for p in text.replace("\t", ",").split(",")]
            parts = [p for p in parts if p]
            if len(parts) < 3:
                raise ValueError(
                    f"Installation line {number} ('{text}') needs from km, to km, kind and depth"
                )
            rows.append({"from_km": parts[0], "to_km": parts[1], "kind": parts[2],
                         "depth_m": parts[3] if len(parts) > 3 else None, "line": number})
    elif isinstance(value, list):
        for number, entry in enumerate(value, start=1):
            if not isinstance(entry, dict):
                raise ValueError("Each installation stretch must be an object")
            rows.append({**entry, "line": number})
    else:
        raise ValueError("Installation stretches must be text or a list")

    out = []
    for row in rows:
        where = f"Installation line {row['line']}"
        try:
            start = float(row.get("from_km"))
            end = float(row.get("to_km"))
        except (TypeError, ValueError):
            raise ValueError(f"{where}: from and to must be distances in km") from None
        if not (math.isfinite(start) and math.isfinite(end)) or end <= start or start < 0:
            raise ValueError(f"{where}: the stretch must run from a smaller to a larger distance")
        kind = COVER_KINDS.get(str(row.get("kind") or "").strip().lower())
        if kind is None:
            raise ValueError(f"{where}: kind must be buried, surface or berm (got '{row.get('kind')}')")
        raw = row.get("depth_m")
        depth = 0.0
        if kind != "surface":
            try:
                depth = float(raw)
            except (TypeError, ValueError):
                raise ValueError(f"{where}: a {kind} stretch needs a depth in m") from None
            if not math.isfinite(depth) or depth <= 0:
                raise ValueError(f"{where}: the depth must be greater than 0 m")
        out.append({"from_km": start, "to_km": end, "kind": kind, "depth_m": depth})
    out.sort(key=lambda r: r["from_km"])
    return out or None


def _dec_year(date_str: str) -> float:
    if date_str:
        parts = date_str.split("/")
        dt = datetime(int(parts[2]), int(parts[1]), int(parts[0]))
    else:
        dt = datetime.now()
    days = 366 if dt.year % 4 == 0 and (dt.year % 100 != 0 or dt.year % 400 == 0) else 365
    return dt.year + (dt.timetuple().tm_yday - 1) / days


def _error(message: str) -> dict:
    return {"status": "error", "message": message}


def nice_ceil(value: float) -> float:
    """The next 'round' length at or above ``value`` (1, 1.5, 2, 2.5, 3, 4, 5, 6, 8 × 10ⁿ)."""
    if not math.isfinite(value) or value <= 0:
        return 1.0
    base = 10.0 ** math.floor(math.log10(value))
    for step in _NICE_STEPS:
        if step * base >= value * (1 - 1e-12):
            return step * base
    return 10.0 * base


def field_reach(conductors, k: float, level_y: float, threshold_T: float) -> float:
    """Furthest sideways distance (m) at which the cable's own field on the
    line ``y = level_y`` is still at least ``threshold_T``; 0 if nowhere."""
    xs = np.geomspace(1e-3, 1e5, 2000)
    best = 0.0
    for side in (1.0, -1.0):
        bx, by, _ = fa.dc_line_field(side * xs, np.full_like(xs, level_y), conductors, k)
        above = np.hypot(bx, by) >= threshold_T
        if above.any():
            best = max(best, float(xs[above].max()))
    return best


def auto_half_width(conductors, k: float, level_y: float, threshold_T: float,
                    outer: float) -> float:
    """A corridor half-width that contains the cable's field down to ``threshold_T``."""
    reach = field_reach(conductors, k, level_y, threshold_T)
    return nice_ceil(max(1.25 * reach, 2.0 * abs(level_y), 4.0 * outer, 1.0))


def _fill_gaps(values: np.ndarray) -> np.ndarray | None:
    """Linear fill of NaNs from the finite neighbours; None if under two are finite."""
    finite = np.isfinite(values)
    if finite.sum() < 2:
        return None
    if finite.all():
        return values
    idx = np.arange(values.size)
    return np.interp(idx, idx[finite], values[finite])


def _angle_between(tx, ty, tz, ex, ey, ez, e_norm):
    """Angle (°) between the total field and the Earth's field, 0-180."""
    total = np.sqrt(tx**2 + ty**2 + tz**2)
    with np.errstate(invalid="ignore", divide="ignore"):
        cos = (tx * ex + ty * ey + tz * ez) / (e_norm * total)
    return np.degrees(np.arccos(np.clip(cos, -1.0, 1.0))), total


def _nanmax_rows(a: np.ndarray) -> np.ndarray:
    """Row-wise max ignoring NaN; NaN for an all-NaN row (no warning)."""
    out = np.full(a.shape[0], np.nan)
    has = np.isfinite(a).any(axis=1)
    if has.any():
        out[has] = np.nanmax(a[has], axis=1)
    return out


def section_values(layout, current_A: float, bearing_deg: float, slope_deg: float,
                   earth_ned_nT, xs, ys) -> dict:
    """Every route quantity at points ``(xs, ys)`` of one sample's cross-section.

    The same formulas ``compute`` applies along its corridor lines, for any
    points: the direction change and strength change of the field, the compass
    deviation (positive towards east), the cable's own field in nT and the
    scalar anomaly ΔF = |B_total| − |B_earth| in nT (what a total-field
    magnetometer records, positive where the field is stronger). NaN
    inside a conductor. The route explorer draws its cross-sections with a
    TypeScript copy of this (``frontend/src/lib/route-field.ts``), which a test
    checks against it.
    """
    xs = np.asarray(xs, dtype=float)
    ys = np.asarray(ys, dtype=float)
    ca, sa = math.cos(math.radians(bearing_deg)), math.sin(math.radians(bearing_deg))
    cs, ss = math.cos(math.radians(slope_deg)), math.sin(math.radians(slope_deg))
    x_hat = np.array([-sa, ca, 0.0])
    y_hat = np.array([-ca * ss, -sa * ss, -cs])
    z_hat = np.array([ca * cs, sa * cs, -ss])
    b = np.asarray(earth_ned_nT, dtype=float) * 1e-9
    e_x, e_y, e_z = x_hat @ b, y_hat @ b, z_hat @ b
    e_norm = float(np.linalg.norm(b))
    k = 4 * np.pi * 1e-7 * current_A / (2 * np.pi)
    with np.errstate(divide="ignore", invalid="ignore"):  # a point on a conductor's axis
        bx, by, _ = fa.dc_line_field(xs, ys, [c[:3] for c in layout], k)
    angle, total = _angle_between(bx + e_x, by + e_y, np.full_like(bx, e_z), e_x, e_y, e_z, e_norm)
    tn = b[0] + bx * x_hat[0] + by * y_hat[0]
    te = b[1] + bx * x_hat[1] + by * y_hat[1]
    deviation = np.degrees(np.arctan2(b[0] * te - b[1] * tn, b[0] * tn + b[1] * te))
    out = {
        "angle": angle,
        "strength": np.log10(total / e_norm),
        "deviation": deviation,
        "cable_nT": np.hypot(bx, by) * 1e9,
        "anomaly": (total - e_norm) * 1e9,
    }
    inside = fa.dc_layout_mask(xs, ys, layout)
    for values in out.values():
        values[inside] = np.nan
    return out


def colour_top(values, percentile: float = COLOUR_PERCENTILE) -> float:
    """Top of a corridor map's colour range: a high percentile, not the maximum.

    Right at the cable (or where a surface-laid cable touches the seabed) the
    values are many times those a few metres away; scaled to that maximum,
    the rest of the corridor would all be one colour. The few points above
    the top take the end colour; their values still read out on hover.
    """
    finite = np.abs(np.asarray(values, dtype=float))
    finite = finite[np.isfinite(finite)]
    if finite.size == 0:
        return 1.0
    top = float(np.percentile(finite, percentile))
    return top if top > 0 else max(float(finite.max()), 1e-9)


#: Stretches the summary by distance may have; longer routes get longer stretches.
MAX_SUMMARY_ROWS = 2000


def _sig(value, digits: int = 6):
    """A float to ``digits`` significant figures, None when it is not finite."""
    if value is None:
        return None
    value = float(value)
    if not math.isfinite(value):
        return None
    return float(f"{value:.{digits}g}")


def route_summary(dist_km, seabed_width, seabed_max_angle, seabed_max_anomaly, water, on_land,
                  surface, sensor, cover_kind, bin_km: float) -> dict:
    """The route in stretches of ``bin_km``, from every sample, and its totals.

    Each sample stands for the length of route around it (half a step at the
    two ends), so the stretches add up to the route. The disturbed length is
    where the seabed width is above zero, and the disturbed area is the width
    integrated along the route.
    """
    n = dist_km.size
    total_km = float(dist_km[-1])
    step_m = total_km * 1000.0 / max(n - 1, 1)
    weight = np.full(n, step_m)
    weight[0] = weight[-1] = step_m / 2
    if math.ceil(total_km / bin_km) > MAX_SUMMARY_ROWS:
        bin_km = nice_ceil(total_km / MAX_SUMMARY_ROWS)
    bins = max(1, math.ceil(total_km / bin_km - 1e-9))
    which = np.minimum((dist_km / bin_km).astype(int), bins - 1)
    disturbed = seabed_width > 0

    def peak(values, sel):
        finite = values[sel][np.isfinite(values[sel])]
        return _sig(finite.max()) if finite.size else None

    rows = []
    for b in range(bins):
        sel = which == b
        if not sel.any():
            continue
        hit = sel & disturbed
        row = {
            "from_km": _sig(b * bin_km),
            "to_km": _sig(min((b + 1) * bin_km, total_km)),
            "samples": int(sel.sum()),
            "disturbed_m": _sig((weight * hit).sum()),
            "width_mean_m": _sig(seabed_width[hit].mean()) if hit.any() else None,
            "width_max_m": _sig(seabed_width[sel].max()),
            "area_m2": _sig((seabed_width * weight)[sel].sum()),
            "seabed_max_angle_deg": peak(seabed_max_angle, sel),
            "seabed_max_anomaly_nT": peak(seabed_max_anomaly, sel),
        }
        if water is not None:
            sea = sel & np.isfinite(water) & ~on_land
            row["water_depth_min_m"] = _sig(water[sea].min()) if sea.any() else None
            row["water_depth_max_m"] = _sig(water[sea].max()) if sea.any() else None
            row["land_m"] = _sig((weight * (sel & on_land)).sum())
        if surface is not None:
            row["surface_max_deviation_deg"] = peak(surface["max_deviation"], sel)
            row["surface_max_cable_field_nT"] = peak(surface["max_cable"], sel)
            row["surface_max_anomaly_nT"] = peak(surface["max_anomaly"], sel)
        if sensor is not None:
            row["sensor_max_deviation_deg"] = peak(sensor["max_deviation"], sel)
            row["sensor_max_cable_field_nT"] = peak(sensor["max_cable"], sel)
            row["sensor_max_anomaly_nT"] = peak(sensor["max_anomaly"], sel)
        kinds = [k for k in ("buried", "surface", "berm") if (cover_kind[sel] == k).any()]
        row["installation"] = ", ".join(kinds)
        rows.append(row)

    disturbed_m = float((weight * disturbed).sum())
    return {
        "summary_bin_km": float(bin_km),
        "km_summary": rows,
        "disturbed_length_km": disturbed_m / 1000.0,
        "disturbed_area_m2": float((seabed_width * weight).sum()),
        "disturbed_share_pct": (
            min(100.0, 100.0 * disturbed_m / (total_km * 1000.0)) if total_km > 0 else 0.0
        ),
    }


def _decimate(n: int, limit: int) -> np.ndarray:
    if n <= limit:
        return np.arange(n)
    return np.unique(np.round(np.linspace(0, n - 1, limit)).astype(int))


def _round_list(values, digits: int = 6):
    out = []
    for v in np.asarray(values, dtype=float):
        out.append(None if not math.isfinite(v) else round(float(v), digits))
    return out


def level_corridor(xs, level_y, ok, b_ned, x_hat, y_hat, e_x, e_y, e_z, b_earth,
                   conductors, k) -> dict:
    """The corridor quantities on a line across the cable at a height above it.

    ``level_y`` is the line's height above the cable centre at each sample
    (the sea surface, or a sensor level); samples where ``ok`` is False are
    left as NaN. Returns the compass deviation (positive towards east), the
    change in the field's direction, the cable's own field (nT) and the scalar
    anomaly ΔF (nT) at each sample and offset, and each one's largest size
    across the line.
    """
    n, m = level_y.size, xs.size
    h = np.where(ok, level_y, np.nan)
    bx, by, _ = fa.dc_line_field(xs[None, :], h[:, None], conductors, k)
    # Total field back in north/east/down: Earth + cable field along x and y.
    tn = b_ned[:, 0:1] + bx * x_hat[:, 0:1] + by * y_hat[:, 0:1]
    te = b_ned[:, 1:2] + bx * x_hat[:, 1:2] + by * y_hat[:, 1:2]
    en, ee = b_ned[:, 0:1], b_ned[:, 1:2]
    deviation = np.degrees(np.arctan2(en * te - ee * tn, en * tn + ee * te))
    angle, total = _angle_between(
        bx + e_x[:, None], by + e_y[:, None], np.broadcast_to(e_z[:, None], (n, m)),
        e_x[:, None], e_y[:, None], e_z[:, None], b_earth[:, None],
    )
    cable = np.hypot(bx, by) * 1e9
    anomaly = (total - b_earth[:, None]) * 1e9
    for grid in (deviation, angle, cable, anomaly):
        grid[~ok, :] = np.nan
    return {
        "xs": xs,
        "deviation": deviation,
        "angle": angle,
        "cable": cable,
        "anomaly": anomaly,
        "max_deviation": _nanmax_rows(np.abs(deviation)),
        "max_angle": _nanmax_rows(angle),
        "max_cable": _nanmax_rows(cable),
        "max_anomaly": _nanmax_rows(np.abs(anomaly)),
    }


def compute(req: Cable3DRequest, relief=None) -> dict:
    """Pure calculation — shared by the HTTP route and the run engine.

    ``relief`` is a relief grid (``calculations/relief.py``) to sample the
    seabed from, or None to use ``req.water_depth`` (or no sea surface).
    """
    if len(req.route_coords) < 2:
        return _error("Need at least 2 route points")
    coords = np.asarray([c[:2] for c in req.route_coords], dtype=float)
    if not np.all(np.isfinite(coords)):
        return _error("Route coordinates must be finite numbers")

    mu0 = 4 * np.pi * 1e-7
    dpi = min(max(req.dpi, 72), 600)

    # ── Route: haversine resampling and per-sample heading ──────────────
    cum = geo.cumulative_distance_m(coords[:, 0], coords[:, 1])
    total_m = float(cum[-1])
    if total_m <= 0:
        return _error("The route has zero length")
    n = max(int(total_m / req.step_size), 2)
    if n > MAX_SAMPLES:
        need = math.ceil(total_m / MAX_SAMPLES)
        return _error(
            f"A {total_m / 1000:.0f} km route at a {req.step_size:g} m step needs {n} samples; "
            f"the limit is {MAX_SAMPLES}. Use a step of at least {need} m."
        )
    dist = np.linspace(0.0, total_m, n)
    lons = np.interp(dist, cum, coords[:, 0])
    lats = np.interp(dist, cum, coords[:, 1])
    dist_km = dist / 1000.0

    if req.bearing_mode == "fixed":
        heading = np.full(n, np.deg2rad(req.cable_angle))
    else:
        heading = geo.per_sample_bearing_rad(lons, lats, np.deg2rad(req.cable_angle))

    # ── Bathymetry: seabed elevation, water depth, slope ────────────────
    elevation = None
    if relief is not None:
        elevation = np.asarray(relief.sample(lons, lats), dtype=float)
        if not np.isfinite(elevation).any():
            elevation = None
    if elevation is not None:
        water = np.where(np.isfinite(elevation), np.maximum(-elevation, 0.0), np.nan)
        on_land = np.isfinite(elevation) & (elevation >= 0.0)
    elif req.water_depth is not None:
        water = np.full(n, req.water_depth)
        on_land = np.zeros(n, dtype=bool)
    else:
        water = None
        on_land = np.zeros(n, dtype=bool)

    slope = np.full(n, np.deg2rad(req.cable_slope))
    slope_source = "cable"
    if elevation is not None and req.slope_mode != "fixed" and req.bearing_mode != "fixed":
        filled = _fill_gaps(elevation)
        if filled is not None:
            slope = np.arctan(np.gradient(filled, dist))
            slope_source = "seabed"

    # ── Earth's field at each sample (WMM), north/east/down in tesla ─────
    dec = _dec_year(req.date)
    b_ned = np.empty((n, 3))
    if WMM_AVAILABLE:
        gm = GeoMag()
        for i in range(n):
            m = gm.calculate(float(lats[i]), float(lons[i]), 0, dec)
            b_ned[i] = (m.x * 1e-9, m.y * 1e-9, m.z * 1e-9)
    else:
        b_ned[:] = (9578e-9, 2588e-9, 53601e-9)
    b_earth = np.linalg.norm(b_ned, axis=1)

    # ── The cable frame at each sample (MATLAB lines 748-757) ────────────
    sa, ca = np.sin(heading), np.cos(heading)
    ss, cs = np.sin(slope), np.cos(slope)
    x_hat = np.stack([-sa, ca, np.zeros(n)], axis=1)
    y_hat = np.stack([-ca * ss, -sa * ss, -cs], axis=1)
    z_hat = np.stack([ca * cs, sa * cs, -ss], axis=1)
    e_x = np.einsum("ij,ij->i", x_hat, b_ned)
    e_y = np.einsum("ij,ij->i", y_hat, b_ned)
    e_z = np.einsum("ij,ij->i", z_hat, b_ned)

    declination = np.degrees(np.arctan2(b_ned[:, 1], b_ned[:, 0]))
    inclination = np.degrees(np.arctan2(b_ned[:, 2], np.hypot(b_ned[:, 0], b_ned[:, 1])))
    relative = (declination - np.degrees(heading) + 180.0) % 360.0 - 180.0
    acute = np.abs(relative)
    acute = np.where(acute > 90.0, 180.0 - acute, acute)
    angle_3d = np.degrees(np.arccos(np.clip(e_z / b_earth, -1.0, 1.0)))

    # ── The conductors ──────────────────────────────────────────────────
    layout = fa.dc_layout(
        req.cable_config, req.r_DC, req.pole_spacing, req.circuit_separation,
        req.circuit_polarity, req.return_radius, req.return_spacing,
    )
    conductors = [c[:3] for c in layout]
    k = mu0 * req.I_DC / (2 * np.pi)
    outer = fa.dc_outer_extent(conductors, req.r_DC)
    top = max(cy + r for _cx, cy, _s, r in layout)
    bottom = min(cy - r for _cx, cy, _s, r in layout)
    if req.buried and req.burial_depth <= top:
        return _error(
            f"Burial depth {req.burial_depth:g} m leaves the cable above the seabed: "
            f"it must exceed {top:.3g} m, the top of the cable."
        )
    # Line-current |B| has no maximum away from the conductors, so the peak is
    # on a conductor surface (as in the cross-section).
    peak_uT = fa.dc_surface_peak(layout, k) * 1e6
    threshold_T = REACH_FRACTION * float(np.median(b_earth))

    # ── Installation along the route ────────────────────────────────────
    # level_y: the seabed line the exposure is measured on (the top of the
    # cover), above the cable centre; natural_y: the natural seabed, which the
    # water depth is measured from. A rock berm raises the first, not the second.
    cover_kind = np.full(n, "buried" if req.buried else "surface", dtype=object)
    cover_m = np.full(n, req.burial_depth if req.buried else 0.0)
    for seg in req.cover_segments or []:
        within = (dist_km >= seg["from_km"] - 1e-9) & (dist_km <= seg["to_km"] + 1e-9)
        cover_kind[within] = seg["kind"]
        cover_m[within] = seg["depth_m"]
        span = f"{seg['from_km']:g}-{seg['to_km']:g} km"
        if seg["kind"] == "buried" and seg["depth_m"] <= top:
            return _error(
                f"The stretch {span} buries the cable {seg['depth_m']:g} m deep, which leaves "
                f"it above the seabed: the depth must exceed {top:.3g} m, the top of the cable."
            )
        if seg["kind"] == "berm" and bottom + seg["depth_m"] <= top:
            return _error(
                f"The rock berm on {span} ({seg['depth_m']:g} m) does not cover the cable: it "
                f"must be higher than {top - bottom:.3g} m."
            )
    buried_at = cover_kind == "buried"
    level_y = np.where(buried_at, cover_m, np.where(cover_kind == "berm", bottom + cover_m, bottom))
    natural_y = np.where(buried_at, cover_m, bottom)
    variable_cover = bool(req.cover_segments) and not np.all(level_y == level_y[0])
    seabed_y = float(level_y[0]) if not variable_cover else float(np.min(level_y))

    # ── Seabed corridor ─────────────────────────────────────────────────
    w_seabed = req.seabed_half_width or auto_half_width(conductors, k, seabed_y, threshold_T, outer)
    m = req.corridor_samples
    xs_s = np.linspace(-w_seabed, w_seabed, m)
    if variable_cover:
        ys_s = np.broadcast_to(level_y[:, None], (n, m))
        bx_s, by_s, _ = fa.dc_line_field(xs_s[None, :], level_y[:, None], conductors, k)
        inside_s = fa.dc_layout_mask(np.broadcast_to(xs_s[None, :], (n, m)), ys_s, layout)
    else:
        ys_s = np.full(m, seabed_y)
        bx_s, by_s, _ = fa.dc_line_field(xs_s, ys_s, conductors, k)
        bx_s, by_s = bx_s[None, :], by_s[None, :]
        inside_s = fa.dc_layout_mask(xs_s, ys_s, layout)[None, :]
    sb_angle, sb_total = _angle_between(
        bx_s + e_x[:, None], by_s + e_y[:, None],
        np.broadcast_to(e_z[:, None], (n, m)),
        e_x[:, None], e_y[:, None], e_z[:, None], b_earth[:, None],
    )
    sb_log = np.log10(sb_total / b_earth[:, None])
    sb_anomaly = (sb_total - b_earth[:, None]) * 1e9
    sb_angle = np.where(inside_s, np.nan, sb_angle)
    sb_log = np.where(inside_s, np.nan, sb_log)
    sb_anomaly = np.where(inside_s, np.nan, sb_anomaly)
    seabed_max_angle = _nanmax_rows(sb_angle)
    seabed_max_anomaly = _nanmax_rows(np.abs(sb_anomaly))
    above = sb_angle >= req.angle_threshold
    dx = xs_s[1] - xs_s[0]
    seabed_width = np.zeros(n)
    width_at_edge = 0
    for i in np.nonzero(above.any(axis=1))[0]:
        hit = xs_s[above[i]]
        seabed_width[i] = float(hit.max() - hit.min() + dx)
        if above[i, 0] or above[i, -1]:
            width_at_edge += 1

    frame = (b_ned, x_hat, y_hat, e_x, e_y, e_z, b_earth, conductors, k)

    # ── Sea-surface corridor ────────────────────────────────────────────
    surface = None
    height = None
    if water is not None:
        height = natural_y + water
        ok = np.isfinite(height) & ~on_land & (height > top + 1e-6)
        if ok.any():
            typical = float(np.percentile(height[ok], 90))
            w_surface = req.surface_half_width or auto_half_width(
                conductors, k, typical, threshold_T, outer)
            surface = level_corridor(np.linspace(-w_surface, w_surface, m), height, ok, *frame)
            surface["height"] = np.where(ok, height, np.nan)
            surface["half_width"] = w_surface

    # ── A sensor level: a height above the seabed or a depth below the surface ──
    sensor = None
    sensor_level = None
    sensor_note = None
    if req.sensor_height is not None:
        if req.sensor_reference == "surface":
            sensor_y = None if height is None else height - req.sensor_height
            sensor_level = f"{req.sensor_height:g} m below the sea surface"
        else:
            sensor_y = natural_y + req.sensor_height
            sensor_level = f"{req.sensor_height:g} m above the seabed"
        # Subtitles open with a word, so the phrase casing leaves the rest alone.
        sensor_note = f"Sensor {sensor_level}"
        if sensor_y is not None:
            ok = np.isfinite(sensor_y) & ~on_land & (sensor_y > top + 1e-6)
            if height is not None:
                ok &= np.isfinite(height) & (sensor_y <= height + 1e-9)
            if ok.any():
                typical = float(np.percentile(sensor_y[ok], 90))
                w_sensor = auto_half_width(conductors, k, typical, threshold_T, outer)
                sensor = level_corridor(np.linspace(-w_sensor, w_sensor, m), sensor_y, ok, *frame)
                sensor["height"] = np.where(ok, sensor_y, np.nan)
                sensor["half_width"] = w_sensor

    # ── Reference ring at eval_distance from the cable axis ─────────────
    phi = np.linspace(0.0, 2 * np.pi, RING_POINTS, endpoint=False)
    xr = req.eval_distance * np.cos(phi)
    yr = req.eval_distance * np.sin(phi)
    bx_r, by_r, _ = fa.dc_line_field(xr, yr, conductors, k)
    inside_r = fa.dc_layout_mask(xr, yr, layout)
    ring_angle, ring_total = _angle_between(
        bx_r[None, :] + e_x[:, None], by_r[None, :] + e_y[:, None],
        np.broadcast_to(e_z[:, None], (n, RING_POINTS)),
        e_x[:, None], e_y[:, None], e_z[:, None], b_earth[:, None],
    )
    ring_ratio = ring_total / b_earth[:, None]
    ring_angle[:, inside_r] = np.nan
    ring_ratio[:, inside_r] = np.nan
    eval_max_ratio = _nanmax_rows(ring_ratio)
    eval_max_angle = _nanmax_rows(ring_angle)
    ring_cable = np.hypot(bx_r, by_r)[~inside_r]
    cable_eval_uT = float(ring_cable.max() * 1e6) if ring_cable.size else float("nan")

    # ── Plots ───────────────────────────────────────────────────────────
    cols = _decimate(n, req.corridor_columns)
    xk = dist_km[cols]
    plots: dict = {}
    if variable_cover:
        seabed_note = "at the seabed, or the top of the rock over the cable, along the route"
    else:
        seabed_note = (
            f"at the seabed, {seabed_y:g} m above the cable centre"
            if cover_kind[0] == "buried" else
            f"at the top of the rock berm, {seabed_y:g} m above the cable centre"
            if cover_kind[0] == "berm" else "at the seabed under the cable"
        )
    corridor_x = "Distance along route (km)"
    corridor_y = "Lateral offset (m)"

    def corridor(key, xs, grid, title, zlabel, cmap, subtitle, zrange=None):
        X, Y = np.meshgrid(xk, xs)
        plots[key] = surface_plot(
            X, Y, grid[cols].T, title, corridor_x, corridor_y, zlabel,
            cmap=cmap, dpi=dpi, subtitle=subtitle, zrange=zrange,
        )

    top = colour_top(sb_angle[cols])
    corridor("corridor_seabed_angle", xs_s, sb_angle, "Field direction change at the seabed",
             "angle (°)", "RdYlBu_r", f"{seabed_note}; positive to the right looking along the route",
             zrange=(0.0, top))
    top = colour_top(sb_log[cols])
    corridor("corridor_seabed_strength", xs_s, sb_log, "Field strength change at the seabed",
             "log₁₀(|B_total| / |B_earth|)", "RdBu_r", seabed_note, zrange=(-top, top))
    top = colour_top(sb_anomaly[cols])
    corridor("corridor_seabed_anomaly", xs_s, sb_anomaly, "Scalar anomaly ΔF at the seabed",
             "ΔF (nT)", "RdBu_r", f"{seabed_note}; the change in total-field intensity",
             zrange=(-top, top))
    if surface is not None:
        dev = surface["deviation"]
        top = colour_top(dev[cols])
        corridor("corridor_surface_deviation", surface["xs"], dev,
                 "Compass deviation at the sea surface", "deviation (°)", "RdBu_r",
                 "at the sea surface above the cable; positive deviation is towards east",
                 zrange=(-top, top))
        corridor("corridor_surface_angle", surface["xs"], surface["angle"],
                 "Field direction change at the sea surface", "angle (°)", "RdYlBu_r",
                 "at the sea surface above the cable", zrange=(0.0, colour_top(surface["angle"][cols])))
        corridor("corridor_surface_field", surface["xs"], surface["cable"],
                 "Cable field at the sea surface", "|B| (nT)", "magma",
                 "the cable's own field, without the Earth's",
                 zrange=(0.0, colour_top(surface["cable"][cols])))
        top = colour_top(surface["anomaly"][cols])
        corridor("corridor_surface_anomaly", surface["xs"], surface["anomaly"],
                 "Scalar anomaly ΔF at the sea surface", "ΔF (nT)", "RdBu_r",
                 "at the sea surface above the cable; the change in total-field intensity",
                 zrange=(-top, top))
    if sensor is not None:
        dev = sensor["deviation"]
        top = colour_top(dev[cols])
        corridor("corridor_sensor_deviation", sensor["xs"], dev,
                 "Compass deviation at the sensor level", "deviation (°)", "RdBu_r",
                 f"{sensor_note}; positive deviation is towards east", zrange=(-top, top))
        corridor("corridor_sensor_angle", sensor["xs"], sensor["angle"],
                 "Field direction change at the sensor level", "angle (°)", "RdYlBu_r",
                 sensor_note, zrange=(0.0, colour_top(sensor["angle"][cols])))
        corridor("corridor_sensor_field", sensor["xs"], sensor["cable"],
                 "Cable field at the sensor level", "|B| (nT)", "magma",
                 f"{sensor_note}; the cable's own field, without the Earth's",
                 zrange=(0.0, colour_top(sensor["cable"][cols])))
        top = colour_top(sensor["anomaly"][cols])
        corridor("corridor_sensor_anomaly", sensor["xs"], sensor["anomaly"],
                 "Scalar anomaly ΔF at the sensor level", "ΔF (nT)", "RdBu_r",
                 f"{sensor_note}; the change in total-field intensity", zrange=(-top, top))

    # Line plots are drawn from the stored samples: at most MAX_STORED_POINTS,
    # far more than a plot's width in pixels.
    keep = _decimate(n, MAX_STORED_POINTS)
    km = dist_km[keep]
    km_list = km.tolist()
    if elevation is not None:
        plots["route_seabed"] = line_plot(
            km, elevation[keep], "Seabed along the route", corridor_x, "Elevation (m)",
            color=LINE_COLORS["secondary"], dpi=dpi,
            subtitle=f"{relief.name}; negative below sea level" if relief is not None else None,
        )
    plots["route_directions"] = multi_line_plot(
        [
            {"x": km_list, "y": (np.degrees(heading[keep]) % 360.0).tolist(),
             "label": "Heading"},
            {"x": km_list, "y": acute[keep].tolist(), "label": "Angle to horizontal field"},
            {"x": km_list, "y": declination[keep].tolist(), "label": "Declination"},
            {"x": km_list, "y": inclination[keep].tolist(), "label": "Inclination"},
        ],
        "Cable and Earth-field directions", corridor_x, "angle (°)", dpi=dpi,
        subtitle="bearings from true north towards east",
    )
    plots["route_earth_field"] = line_plot(
        km, b_earth[keep] * 1e9, "Earth's field strength along the route", corridor_x,
        "|B_earth| (nT)", color=LINE_COLORS["tertiary"], dpi=dpi,
        subtitle=f"WMM at each sample, {req.date or 'today'}",
    )
    disturbance = [
        {"x": km_list, "y": seabed_max_angle[keep].tolist(), "label": "Seabed: direction change"}]
    if surface is not None:
        disturbance.append({"x": km_list, "y": surface["max_deviation"][keep].tolist(),
                            "label": "Sea surface: compass deviation"})
    if sensor is not None:
        disturbance.append({"x": km_list, "y": sensor["max_deviation"][keep].tolist(),
                            "label": "Sensor level: compass deviation"})
    plots["route_disturbance"] = multi_line_plot(
        disturbance, "Largest field disturbance across the corridor", corridor_x, "angle (°)",
        dpi=dpi, subtitle="the most disturbed point across the cable at each sample",
    )
    plots["route_seabed_width"] = line_plot(
        km, seabed_width[keep], f"Seabed width with a direction change over {req.angle_threshold:g}°",
        corridor_x, "width (m)", color=LINE_COLORS["warning"], dpi=dpi, subtitle=seabed_note,
    )
    if surface is not None:
        plots["route_surface_field"] = line_plot(
            km, surface["max_cable"][keep], "Cable field at the sea surface", corridor_x,
            "|B| (nT)", color=LINE_COLORS["success"], dpi=dpi,
            subtitle="largest across the corridor, normally directly above the cable",
        )
    anomaly = [{"x": km_list, "y": seabed_max_anomaly[keep].tolist(), "label": "Seabed"}]
    if surface is not None:
        anomaly.append({"x": km_list, "y": surface["max_anomaly"][keep].tolist(),
                        "label": "Sea surface"})
    if sensor is not None:
        anomaly.append({"x": km_list, "y": sensor["max_anomaly"][keep].tolist(),
                        "label": "Sensor level"})
    plots["route_anomaly"] = multi_line_plot(
        anomaly, "Largest scalar anomaly |ΔF| across the corridor", corridor_x, "|ΔF| (nT)",
        dpi=dpi, subtitle="what a total-field magnetometer would record, at each level",
    )
    if sensor is not None:
        plots["route_sensor_field"] = line_plot(
            km, sensor["max_cable"][keep], "Cable field at the sensor level", corridor_x,
            "|B| (nT)", color=LINE_COLORS["success"], dpi=dpi,
            subtitle=f"{sensor_note}; largest across the corridor",
        )
    if req.cover_segments:
        def only(kind):
            return np.where(cover_kind[keep] == kind, cover_m[keep], np.nan).tolist()
        installation = [{"x": km_list, "y": only("buried"), "label": "Burial depth"}]
        if (cover_kind == "berm").any():
            installation.append({"x": km_list, "y": only("berm"), "label": "Rock berm height"})
        if (cover_kind == "surface").any():
            installation.append({
                "x": km_list,
                "y": np.where(cover_kind[keep] == "surface", 0.0, np.nan).tolist(),
                "label": "Surface-laid",
            })
        plots["route_cover"] = multi_line_plot(
            installation, "Cable installation along the route", corridor_x, "Depth or height (m)",
            dpi=dpi, subtitle="burial depth to the cable centre; rock berm height above the seabed",
        )
    if slope_source == "seabed":
        plots["route_slope"] = line_plot(
            km, np.degrees(slope[keep]), "Cable inclination along the route", corridor_x, "inclination (°)",
            color=LINE_COLORS["secondary"], dpi=dpi,
            subtitle="following the seabed; positive rises along the route",
        )

    # ── Per-sample points (stored, decimated like the line plots) ───────
    points = []
    for i in keep:
        row = {
            "lon": float(lons[i]), "lat": float(lats[i]),
            "distance_m": float(dist[i]),
            "bearing_deg": float(np.degrees(heading[i]) % 360.0),
            "slope_deg": float(np.degrees(slope[i])),
            "earth_n_nT": float(b_ned[i, 0] * 1e9),
            "earth_e_nT": float(b_ned[i, 1] * 1e9),
            "earth_d_nT": float(b_ned[i, 2] * 1e9),
            "earth_field_nT": float(b_earth[i] * 1e9),
            "declination_deg": float(declination[i]),
            "inclination_deg": float(inclination[i]),
            "field_angle_deg": float(acute[i]),
            "field_angle_3d_deg": float(angle_3d[i]),
            "seabed_max_angle_deg": float(seabed_max_angle[i]),
            "seabed_width_m": float(seabed_width[i]),
            "seabed_level_m": float(level_y[i]),
            "seabed_max_anomaly_nT": float(seabed_max_anomaly[i]),
            "eval_max_ratio": float(eval_max_ratio[i]),
            "eval_max_angle_deg": float(eval_max_angle[i]),
        }
        if elevation is not None:
            row["elevation_m"] = float(elevation[i])
        if water is not None:
            row["water_depth_m"] = float(water[i])
        if surface is not None:
            row["surface_height_m"] = float(surface["height"][i])
            row["surface_max_deviation_deg"] = float(surface["max_deviation"][i])
            row["surface_max_angle_deg"] = float(surface["max_angle"][i])
            row["surface_cable_field_nT"] = float(surface["max_cable"][i])
            row["surface_max_anomaly_nT"] = float(surface["max_anomaly"][i])
        if sensor is not None:
            row["sensor_height_m"] = float(sensor["height"][i])
            row["sensor_max_deviation_deg"] = float(sensor["max_deviation"][i])
            row["sensor_max_angle_deg"] = float(sensor["max_angle"][i])
            row["sensor_cable_field_nT"] = float(sensor["max_cable"][i])
            row["sensor_max_anomaly_nT"] = float(sensor["max_anomaly"][i])
        if req.cover_segments:
            row["cover_kind"] = str(cover_kind[i])
            row["cover_m"] = float(cover_m[i])
        points.append(row)

    # ── Headline results ────────────────────────────────────────────────
    def where_max(values):
        if not np.isfinite(values).any():
            return None, None
        i = int(np.nanargmax(values))
        return float(values[i]), float(dist_km[i])

    sb_max, sb_at = where_max(seabed_max_angle)
    results = {
        "max_cable_uT": float(peak_uT),
        "total_distance_km": total_m / 1000.0,
        "total_points": int(n),
        "stored_points": len(points),
        "step_m": float(dist[1] - dist[0]),
        "seabed_level_m": float(seabed_y),
        "seabed_half_width_m": float(w_seabed),
        "seabed_max_angle_deg": sb_max,
        "seabed_max_angle_at_km": sb_at,
        "angle_threshold_deg": float(req.angle_threshold),
        "seabed_width_max_m": float(seabed_width.max()),
        "seabed_max_anomaly_nT": where_max(seabed_max_anomaly)[0],
        "eval_distance_m": float(req.eval_distance),
        "cable_field_at_eval_uT": cable_eval_uT,
        "eval_max_ratio": where_max(eval_max_ratio)[0],
        "eval_max_angle_deg": where_max(eval_max_angle)[0],
        "earth_field_min_nT": float(b_earth.min() * 1e9),
        "earth_field_max_nT": float(b_earth.max() * 1e9),
        "field_angle_min_deg": float(acute.min()),
        "field_angle_max_deg": float(acute.max()),
        "slope_max_deg": float(np.degrees(np.abs(slope)).max()),
    }
    if width_at_edge:
        results["seabed_width_note"] = (
            f"At {width_at_edge} of {n} samples the disturbed width reaches the edge of the "
            f"±{w_seabed:g} m corridor, so it is at least the value shown there. Widen the "
            f"seabed corridor to measure it."
        )
    if water is not None:
        depths = water[np.isfinite(water) & ~on_land]
        if depths.size:
            results["water_depth_min_m"] = float(depths.min())
            results["water_depth_max_m"] = float(depths.max())
        if on_land.any():
            results["land_km"] = float(on_land.mean() * total_m / 1000.0)
    if surface is not None:
        dev_max, dev_at = where_max(surface["max_deviation"])
        results.update({
            "surface_half_width_m": float(surface["half_width"]),
            "surface_max_deviation_deg": dev_max,
            "surface_max_deviation_at_km": dev_at,
            "surface_max_angle_deg": where_max(surface["max_angle"])[0],
            "surface_max_cable_field_nT": where_max(surface["max_cable"])[0],
            "surface_max_anomaly_nT": where_max(surface["max_anomaly"])[0],
        })
    if sensor is not None:
        dev_max, dev_at = where_max(sensor["max_deviation"])
        results.update({
            "sensor_level": sensor_level,
            "sensor_half_width_m": float(sensor["half_width"]),
            "sensor_max_deviation_deg": dev_max,
            "sensor_max_deviation_at_km": dev_at,
            "sensor_max_angle_deg": where_max(sensor["max_angle"])[0],
            "sensor_max_cable_field_nT": where_max(sensor["max_cable"])[0],
            "sensor_max_anomaly_nT": where_max(sensor["max_anomaly"])[0],
        })
    elif req.sensor_height is not None:
        results["sensor_note"] = (
            f"The sensor level ({sensor_level}) is not inside the water anywhere along the route, "
            f"so it has no results."
        )
    if req.cover_segments:
        step_km = total_m / 1000.0 / max(n - 1, 1)
        for kind, key in (("buried", "buried_km"), ("surface", "surface_laid_km"), ("berm", "berm_km")):
            results[key] = float((cover_kind == kind).sum() * step_km)
    results.update(route_summary(
        dist_km, seabed_width, seabed_max_angle, seabed_max_anomaly, water, on_land,
        surface, sensor, cover_kind, req.summary_bin_km,
    ))
    if relief is not None:
        results["bathymetry"] = relief.name
    elif req.water_depth is not None:
        results["bathymetry"] = f"Fixed water depth {req.water_depth:g} m"

    results["explorer"] = {
        "version": 2,
        "layout": [[float(cx), float(cy), float(s), float(r)] for cx, cy, s, r in layout],
        "current_A": float(req.I_DC),
        "cable_config": req.cable_config,
        "buried": bool(req.buried),
        "burial_depth_m": float(req.burial_depth),
        "seabed_y_m": float(seabed_y),
        "variable_cover": variable_cover,
        "has_sensor": sensor is not None,
        "sensor_reference": req.sensor_reference if sensor is not None else None,
        "sensor_offset_m": float(req.sensor_height) if sensor is not None else None,
        "sensor_half_width_m": float(sensor["half_width"]) if sensor is not None else None,
        "seabed_half_width_m": float(w_seabed),
        "surface_half_width_m": float(surface["half_width"]) if surface is not None else None,
        "angle_threshold_deg": float(req.angle_threshold),
        "has_depth": surface is not None,
        "slope_source": slope_source,
        "relief": relief.describe() if relief is not None else None,
        "route_bbox": [float(lons.min()), float(lats.min()), float(lons.max()), float(lats.max())],
        "corridors": [key for key in plots if key.startswith("corridor_")],
    }

    return {
        "status": "success",
        "plots": plots,
        "points": points,
        "results": results,
        "total_distance_km": total_m / 1000.0,
        "eval_distance_m": float(req.eval_distance),
    }


@router.post("/calculate")
def calculate(req: Cable3DRequest):
    from .bathymetry import resolve_relief
    from .run_engine import sanitise

    try:
        relief = resolve_relief(req.bathymetry)
    except ValueError as exc:
        return _error(str(exc))
    # NaN (no sea surface over land, say) is not valid JSON; send null.
    return sanitise(compute(req, relief))
