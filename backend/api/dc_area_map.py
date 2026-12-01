"""DC cable area map: how much a DC cable would disturb the Earth's field
anywhere over an area.

A route profile answers this along one route. Before a route exists, the
question is where in an area a cable would disturb compasses and the seabed
field least. This module evaluates the same quantities as the route profile
(``api/cable_3d.py``) at every node of a longitude/latitude grid, for a cable
laid level on the seabed there:

* the largest compass deviation at the sea surface above the cable;
* the width of seabed where the field's direction changes by at least a
  threshold;
* the largest change of the field's direction at the seabed;
* the cable's own field at the sea surface;
* the largest scalar anomaly |ΔF| (change of total-field intensity) at the
  seabed and at the sea surface.

At each node the WMM gives the Earth's field and the built-in relief model the
water depth. The cable's heading is either one fixed bearing, or the worst of
a sweep of bearings, which is what a siting study asks for before the route is
known. Every number is the route profile's formula at one sample: the same
conductor layout (``fa.dc_layout``), line-current field (``fa.dc_line_field``),
rotation of the Earth's field into the cable frame and corridor reach. The
cable is taken as level (no slope); land nodes have no value.
"""

from __future__ import annotations

import math

import numpy as np
from fastapi import APIRouter
from pydantic import BaseModel, Field, field_validator, model_validator

from calculations import field_analysis as fa

from .cable_3d import (
    REACH_FRACTION,
    _angle_between,
    _dec_year,
    _error,
    auto_half_width,
)
from .plot_helpers import surface_plot

router = APIRouter()

try:
    from pygeomag import GeoMag
    WMM_AVAILABLE = True
except ImportError:
    WMM_AVAILABLE = False

#: Grid nodes one map may compute.
MAX_NODES = 10000
#: Nodes evaluated together, which bounds the memory of the heading sweep.
CHUNK_NODES = 400


class AreaMapRequest(BaseModel):
    lon0: float
    lon1: float
    lat0: float
    lat1: float
    resolution: float = Field(0.1, description="Grid spacing in degrees")
    date: str = ""
    cable_config: str = Field("bipole", description="'bipole', 'monopole' or 'monopole_return'")
    r_DC: float = Field(0.060)
    I_DC: float = Field(1000)
    pole_spacing: float | None = None
    circuit_separation: float = 0
    circuit_polarity: str = "opposite"
    return_radius: float | None = None
    return_spacing: float | None = None
    buried: bool = False
    burial_depth: float = Field(1.0, description="Depth from the seabed down to the cable centre (m)")
    heading_mode: str = Field(
        "worst",
        description="'worst' takes the largest value over headings 0-360° at each node; "
                    "'fixed' uses cable_angle everywhere.",
    )
    cable_angle: float = Field(0.0, description="Degrees from true north towards east (fixed mode)")
    heading_step: float = Field(10.0, description="Bearing step of the worst-heading sweep (°)")
    bathymetry: str = Field("global", description="'global' or 'none' (use water_depth)")
    water_depth: float | None = Field(None, description="Water depth (m) when bathymetry is 'none'")
    min_water_depth: float = Field(
        10.0,
        description="Sea-surface values are left out where the water is shallower than this (m): "
                    "at a coast the surface is barely above the cable and would swamp the map.",
    )
    angle_threshold: float = Field(1.0, description="Direction change (°) the disturbed width is measured at")
    seabed_half_width: float | None = None
    surface_half_width: float | None = None
    corridor_samples: int = Field(81, description="Points across each corridor")
    dpi: int = Field(150)

    @field_validator("cable_config")
    @classmethod
    def _config(cls, value: str) -> str:
        kind = (value or "bipole").strip().lower()
        if kind not in fa.DC_CONFIGS:
            raise ValueError(
                f"Cable configuration must be bipole, monopole or monopole_return (got '{value}')"
            )
        return kind

    @field_validator("heading_mode", "bathymetry")
    @classmethod
    def _lower(cls, value: str) -> str:
        return (value or "").strip().lower()

    @field_validator("resolution", "heading_step")
    @classmethod
    def _positive(cls, value: float) -> float:
        if not math.isfinite(value) or value <= 0:
            raise ValueError("Resolution and heading step must be greater than 0")
        return float(value)

    @field_validator("burial_depth")
    @classmethod
    def _depth(cls, value: float) -> float:
        if not math.isfinite(value) or value <= 0:
            raise ValueError("Burial depth must be greater than 0 m")
        return float(value)

    @field_validator("water_depth", "seabed_half_width", "surface_half_width")
    @classmethod
    def _optional_positive(cls, value: float | None) -> float | None:
        if value is None:
            return None
        if not math.isfinite(value) or value <= 0:
            raise ValueError("Water depth and corridor half-widths must be greater than 0 m")
        return float(value)

    @field_validator("min_water_depth")
    @classmethod
    def _min_depth(cls, value: float) -> float:
        if not math.isfinite(value) or value < 0:
            raise ValueError("The shallowest water mapped must be 0 m or more")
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
        return value | 1

    @model_validator(mode="after")
    def _bounds(self) -> AreaMapRequest:
        if not (self.lon1 > self.lon0 and self.lat1 > self.lat0):
            raise ValueError("Each max bound must be greater than its min")
        if self.lat0 < -90 or self.lat1 > 90:
            raise ValueError("Latitudes must be between -90° and 90°")
        if self.heading_mode not in ("worst", "fixed"):
            raise ValueError("Cable heading must be 'worst' or 'fixed'")
        return self


def grid_axes(lon0: float, lon1: float, lat0: float, lat1: float, resolution: float):
    """Longitudes and latitudes of the grid, both bounds included."""
    nx = int(round((lon1 - lon0) / resolution)) + 1
    ny = int(round((lat1 - lat0) / resolution)) + 1
    return np.linspace(lon0, lon1, max(nx, 2)), np.linspace(lat0, lat1, max(ny, 2))


def node_count(lon0: float, lon1: float, lat0: float, lat1: float, resolution: float) -> int:
    lons, lats = grid_axes(lon0, lon1, lat0, lat1, resolution)
    return int(lons.size * lats.size)


def _headings(req: AreaMapRequest) -> np.ndarray:
    if req.heading_mode == "fixed":
        return np.array([req.cable_angle % 360.0])
    steps = max(1, int(round(360.0 / req.heading_step)))
    return np.arange(steps) * (360.0 / steps)


def _width(above: np.ndarray, xs: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Width (m) of the span flagged in ``above`` along its last axis, and
    whether that span touches an end of the line."""
    dx = float(xs[1] - xs[0])
    m = above.shape[-1]
    has = above.any(axis=-1)
    first = np.argmax(above, axis=-1)
    last = m - 1 - np.argmax(above[..., ::-1], axis=-1)
    width = np.where(has, xs[last] - xs[first] + dx, 0.0)
    edge = has & (above[..., 0] | above[..., -1])
    return width, edge


def _nanmax(a: np.ndarray, axis: int) -> np.ndarray:
    """Max along ``axis`` ignoring NaN; NaN where every value is NaN (no warning)."""
    top = np.where(np.isfinite(a), a, -np.inf).max(axis=axis)
    return np.where(np.isfinite(top), top, np.nan)


def compute(req: AreaMapRequest, relief=None) -> dict:
    """Pure calculation, shared by the HTTP route and the run engine.

    ``relief`` is a relief grid to sample the water depth from, or None to use
    ``req.water_depth`` (or leave the sea-surface quantities out).
    """
    if not WMM_AVAILABLE:
        return _error("pygeomag is not installed")
    lons, lats = grid_axes(req.lon0, req.lon1, req.lat0, req.lat1, req.resolution)
    ny, nx = lats.size, lons.size
    n_nodes = nx * ny
    if n_nodes > MAX_NODES:
        return _error(
            f"The area needs {n_nodes} grid points at {req.resolution:g}°; the limit is "
            f"{MAX_NODES}. Use a coarser resolution or a smaller area."
        )
    LON, LAT = np.meshgrid(lons, lats)
    lon_f, lat_f = LON.ravel(), LAT.ravel()
    dpi = min(max(req.dpi, 72), 600)

    # ── The Earth's field at every node, north/east/down in tesla ───────
    dec = _dec_year(req.date)
    gm = GeoMag()
    b_ned = np.empty((n_nodes, 3))
    for i in range(n_nodes):
        m = gm.calculate(float(lat_f[i]), float(lon_f[i]), 0, dec)
        b_ned[i] = (m.x * 1e-9, m.y * 1e-9, m.z * 1e-9)
    b_norm = np.linalg.norm(b_ned, axis=1)

    # ── Water depth ─────────────────────────────────────────────────────
    elevation = None
    if relief is not None:
        elevation = np.asarray(relief.sample(lon_f, lat_f), dtype=float)
        if not np.isfinite(elevation).any():
            elevation = None
    if elevation is not None:
        sea = np.isfinite(elevation) & (elevation < 0.0)
        water = np.where(sea, -elevation, np.nan)
    elif req.water_depth is not None:
        sea = np.ones(n_nodes, dtype=bool)
        water = np.full(n_nodes, req.water_depth)
    else:
        sea = np.ones(n_nodes, dtype=bool)
        water = None

    # ── The conductors, the same in the cable frame everywhere ──────────
    layout = fa.dc_layout(
        req.cable_config, req.r_DC, req.pole_spacing, req.circuit_separation,
        req.circuit_polarity, req.return_radius, req.return_spacing,
    )
    conductors = [c[:3] for c in layout]
    k = 4 * np.pi * 1e-7 * req.I_DC / (2 * np.pi)
    outer = fa.dc_outer_extent(conductors, req.r_DC)
    top = max(cy + r for _cx, cy, _s, r in layout)
    bottom = min(cy - r for _cx, cy, _s, r in layout)
    if req.buried and req.burial_depth <= top:
        return _error(
            f"Burial depth {req.burial_depth:g} m leaves the cable above the seabed: "
            f"it must exceed {top:.3g} m, the top of the cable."
        )
    seabed_y = req.burial_depth if req.buried else bottom
    threshold_T = REACH_FRACTION * float(np.median(b_norm))
    m = req.corridor_samples

    w_seabed = req.seabed_half_width or auto_half_width(conductors, k, seabed_y, threshold_T, outer)
    xs_s = np.linspace(-w_seabed, w_seabed, m)
    bx_s, by_s, _ = fa.dc_line_field(xs_s, np.full(m, seabed_y), conductors, k)
    inside_s = fa.dc_layout_mask(xs_s, np.full(m, seabed_y), layout)

    surface_ok = None
    w_surface = None
    if water is not None:
        height = seabed_y + water
        surface_ok = (
            sea & np.isfinite(height) & (height > top + 1e-6) & (water >= req.min_water_depth)
        )
        if surface_ok.any():
            typical = float(np.percentile(height[surface_ok], 90))
            w_surface = req.surface_half_width or auto_half_width(
                conductors, k, typical, threshold_T, outer)
        else:
            surface_ok = None

    headings = _headings(req)
    th = np.radians(headings)
    sin_t, cos_t = np.sin(th), np.cos(th)

    out = {
        "seabed_angle": np.full(n_nodes, np.nan),
        "seabed_width": np.full(n_nodes, np.nan),
        "seabed_width_heading": np.full(n_nodes, np.nan),
        "seabed_anomaly": np.full(n_nodes, np.nan),
    }
    width_at_edge = 0
    if surface_ok is not None:
        out.update({
            "surface_deviation": np.full(n_nodes, np.nan),
            "surface_deviation_heading": np.full(n_nodes, np.nan),
            "surface_field": np.full(n_nodes, np.nan),
            "surface_anomaly": np.full(n_nodes, np.nan),
        })
        xs_t = np.linspace(-w_surface, w_surface, m)

    for start in range(0, n_nodes, CHUNK_NODES):
        idx = np.arange(start, min(start + CHUNK_NODES, n_nodes))
        idx = idx[sea[idx]]
        if idx.size == 0:
            continue
        bn = b_ned[idx, 0][:, None]
        be = b_ned[idx, 1][:, None]
        bd = b_ned[idx, 2][:, None]
        norm = b_norm[idx][:, None]
        # The Earth's field in each heading's cable frame (level cable):
        # x across to the right, y up, z along the heading.
        e_x = -sin_t[None, :] * bn + cos_t[None, :] * be
        e_y = -bd * np.ones_like(e_x)
        e_z = cos_t[None, :] * bn + sin_t[None, :] * be

        # Seabed: the cable's own field on the line is the same at every node.
        angle, total = _angle_between(
            bx_s[None, None, :] + e_x[..., None], by_s[None, None, :] + e_y[..., None],
            np.broadcast_to(e_z[..., None], e_x.shape + (m,)),
            e_x[..., None], e_y[..., None], e_z[..., None], norm[..., None],
        )
        angle[..., inside_s] = np.nan
        anomaly = np.abs(total - norm[..., None]) * 1e9
        anomaly[..., inside_s] = np.nan
        max_angle = _nanmax(angle, axis=2)
        width, edge = _width(angle >= req.angle_threshold, xs_s)
        worst_w = np.argmax(width, axis=1)
        rows = np.arange(idx.size)
        out["seabed_angle"][idx] = _nanmax(max_angle, axis=1)
        out["seabed_width"][idx] = width[rows, worst_w]
        out["seabed_width_heading"][idx] = np.where(width[rows, worst_w] > 0, headings[worst_w], np.nan)
        out["seabed_anomaly"][idx] = _nanmax(_nanmax(anomaly, axis=2), axis=1)
        width_at_edge += int(edge[rows, worst_w].sum())

        if surface_ok is None:
            continue
        ok = surface_ok[idx]
        if not ok.any():
            continue
        sub = idx[ok]
        h = (seabed_y + water[sub])[:, None]
        bx_t, by_t, _ = fa.dc_line_field(xs_t[None, :], h, conductors, k)
        out["surface_field"][sub] = np.hypot(bx_t, by_t).max(axis=1) * 1e9
        # Total field in north/east: Earth plus the cable field along x
        # (the cable frame's y is vertical for a level cable).
        bn_s, be_s = bn[ok][:, :, None], be[ok][:, :, None]
        tn = bn_s - bx_t[:, None, :] * sin_t[None, :, None]
        te = be_s + bx_t[:, None, :] * cos_t[None, :, None]
        deviation = np.degrees(np.arctan2(bn_s * te - be_s * tn, bn_s * tn + be_s * te))
        max_dev = np.abs(deviation).max(axis=2)
        worst_d = np.argmax(max_dev, axis=1)
        sub_rows = np.arange(sub.size)
        out["surface_deviation"][sub] = max_dev[sub_rows, worst_d]
        out["surface_deviation_heading"][sub] = headings[worst_d]
        _, total_t = _angle_between(
            bx_t[:, None, :] + e_x[ok][..., None], by_t[:, None, :] + e_y[ok][..., None],
            np.broadcast_to(e_z[ok][..., None], (sub.size, headings.size, m)),
            e_x[ok][..., None], e_y[ok][..., None], e_z[ok][..., None], norm[ok][..., None],
        )
        out["surface_anomaly"][sub] = np.abs(total_t - norm[ok][..., None]).max(axis=(1, 2)) * 1e9

    # ── Plots ───────────────────────────────────────────────────────────
    worst = req.heading_mode == "worst"
    heading_note = (
        f"Worst cable heading at each point, bearings every {360.0 / headings.size:g}°"
        if worst else f"Cable heading {headings[0]:g}° from true north"
    )
    seabed_note = (
        f"At the seabed, {seabed_y:g} m above the cable centre"
        if req.buried else "At the seabed under the cable"
    )
    xlabel, ylabel = "Longitude (°)", "Latitude (°)"

    def grid(values):
        return np.asarray(values, dtype=float).reshape(ny, nx)

    def range_of(values):
        """Colour range: zero to the 98th percentile, or the 2nd to the 98th
        when every value sits far from zero (a surface-laid cable's seabed
        maps are all near their peak, and a range from zero shows one colour)."""
        finite = np.abs(values[np.isfinite(values)])
        if finite.size == 0:
            return (0.0, 1.0)
        top = float(np.percentile(finite, 98))
        if not top > 0:
            return (0.0, max(float(finite.max()), 1e-9))
        low = float(np.percentile(finite, 2))
        if low > 0.5 * top and top > low:
            return (low, top)
        return (0.0, top)

    def headings_map(plot):
        # A bearing is a category, not a level: contours would only trace
        # the steps between the bearings tried.
        plot["contour_levels"] = []
        return plot

    plots: dict = {}
    plots["area_seabed_width"] = surface_plot(
        LON, LAT, grid(out["seabed_width"]),
        f"Seabed width with a direction change over {req.angle_threshold:g}°",
        xlabel, ylabel, "Width (m)", cmap="viridis", dpi=dpi,
        subtitle=f"{heading_note}; {seabed_note.lower()}",
    )
    plots["area_seabed_angle"] = surface_plot(
        LON, LAT, grid(out["seabed_angle"]), "Largest field direction change at the seabed",
        xlabel, ylabel, "Angle (°)", cmap="inferno", dpi=dpi,
        subtitle=heading_note, zrange=range_of(out["seabed_angle"]),
    )
    plots["area_seabed_anomaly"] = surface_plot(
        LON, LAT, grid(out["seabed_anomaly"]), "Largest scalar anomaly |ΔF| at the seabed",
        xlabel, ylabel, "|ΔF| (nT)", cmap="magma", dpi=dpi,
        subtitle=f"{heading_note}; change of the total-field intensity",
        zrange=range_of(out["seabed_anomaly"]),
    )
    if worst:
        plots["area_seabed_width_heading"] = headings_map(surface_plot(
            LON, LAT, grid(out["seabed_width_heading"]),
            "Cable heading with the widest disturbed seabed",
            xlabel, ylabel, "Heading (°)", cmap="plasma", dpi=dpi,
            subtitle="Bearing from true north towards east", zrange=(0.0, 360.0),
        ))
    if surface_ok is not None:
        shallow = (
            f"; left out where the water is shallower than {req.min_water_depth:g} m"
            if req.min_water_depth > 0 else ""
        )
        plots["area_surface_deviation"] = surface_plot(
            LON, LAT, grid(out["surface_deviation"]), "Largest compass deviation at the sea surface",
            xlabel, ylabel, "Deviation (°)", cmap="inferno", dpi=dpi,
            subtitle=f"{heading_note}{shallow}", zrange=range_of(out["surface_deviation"]),
        )
        plots["area_surface_field"] = surface_plot(
            LON, LAT, grid(out["surface_field"]), "Cable field at the sea surface",
            xlabel, ylabel, "|B| (nT)", cmap="magma", dpi=dpi,
            subtitle=f"The cable's own field, largest across the cable{shallow}",
            zrange=range_of(out["surface_field"]),
        )
        plots["area_surface_anomaly"] = surface_plot(
            LON, LAT, grid(out["surface_anomaly"]), "Largest scalar anomaly |ΔF| at the sea surface",
            xlabel, ylabel, "|ΔF| (nT)", cmap="magma", dpi=dpi,
            subtitle=f"{heading_note}; change of the total-field intensity{shallow}",
            zrange=range_of(out["surface_anomaly"]),
        )
        if worst:
            plots["area_surface_deviation_heading"] = headings_map(surface_plot(
                LON, LAT, grid(out["surface_deviation_heading"]),
                "Cable heading with the largest compass deviation",
                xlabel, ylabel, "Heading (°)", cmap="plasma", dpi=dpi,
                subtitle="Bearing from true north towards east", zrange=(0.0, 360.0),
            ))
    if water is not None:
        plots["area_water_depth"] = surface_plot(
            LON, LAT, grid(water), "Water depth", xlabel, ylabel, "Depth (m)",
            cmap="viridis", dpi=dpi,
            subtitle=relief.name if relief is not None else f"Fixed water depth {req.water_depth:g} m",
        )

    # ── Headline results ────────────────────────────────────────────────
    def where_max(values):
        if not np.isfinite(values).any():
            return None
        i = int(np.nanargmax(values))
        return {"value": float(values[i]), "lon": float(lon_f[i]), "lat": float(lat_f[i])}

    def put(prefix: str, values, unit_key: str):
        hit = where_max(values)
        if hit is None:
            return
        results[f"{prefix}_{unit_key}"] = hit["value"]
        results[f"{prefix}_lon"] = hit["lon"]
        results[f"{prefix}_lat"] = hit["lat"]

    results: dict = {
        "heading_mode": req.heading_mode,
        "headings_evaluated": int(headings.size),
        "grid_points": int(n_nodes),
        "sea_points": int(sea.sum()),
        "resolution_deg": float(req.resolution),
        "angle_threshold_deg": float(req.angle_threshold),
        "seabed_level_m": float(seabed_y),
        "seabed_half_width_m": float(w_seabed),
        "max_cable_uT": float(fa.dc_surface_peak(layout, k) * 1e6),
    }
    if not worst:
        results["cable_heading_deg"] = float(headings[0])
    put("seabed_width_max", out["seabed_width"], "m")
    put("seabed_angle_max", out["seabed_angle"], "deg")
    put("seabed_anomaly_max", out["seabed_anomaly"], "nT")
    if width_at_edge:
        results["seabed_width_note"] = (
            f"At {width_at_edge} grid points the disturbed width reaches the edge of the "
            f"±{w_seabed:g} m corridor, so it is at least the value shown there. Widen the "
            f"seabed corridor to measure it."
        )
    if surface_ok is not None:
        results["surface_half_width_m"] = float(w_surface)
        results["min_water_depth_m"] = float(req.min_water_depth)
        put("surface_deviation_max", out["surface_deviation"], "deg")
        put("surface_field_max", out["surface_field"], "nT")
        put("surface_anomaly_max", out["surface_anomaly"], "nT")
        dev = out["surface_deviation"][np.isfinite(out["surface_deviation"])]
        if dev.size:
            results["surface_deviation_median_deg"] = float(np.median(dev))
    if water is not None:
        depths = water[np.isfinite(water)]
        if depths.size:
            results["water_depth_min_m"] = round(float(depths.min()), 3)
            results["water_depth_max_m"] = round(float(depths.max()), 3)
    if relief is not None:
        results["bathymetry"] = relief.name
    elif req.water_depth is not None:
        results["bathymetry"] = f"Fixed water depth {req.water_depth:g} m"

    return {"status": "success", "plots": plots, "results": results}


@router.post("/calculate")
def calculate(req: AreaMapRequest):
    from .bathymetry import resolve_relief
    from .run_engine import sanitise

    try:
        relief = resolve_relief(req.bathymetry)
    except ValueError as exc:
        return _error(str(exc))
    return sanitise(compute(req, relief))
