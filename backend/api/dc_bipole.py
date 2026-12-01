"""DC cable cross-section: bipole, monopole, or monopole with a return cable.

Follows the "DC cables" section of ``main_code_field_plots.m`` (MATLAB_Updated):

* the cable field of parallel infinite line currents (lines 770-775, 972-976);
* the Earth's field resolved into the cable frame (lines 748-757);
* the magnitude perturbation ``log10(|B_total| / |B_earth|)`` with the line
  where the cable's own field equals the Earth's drawn over it (lines 816-829);
* the angle perturbation — the angle between the total field and the
  undisturbed Earth field, 0-180 deg (lines 888-890, "Phase Shift" in the
  MATLAB);
* |B| against distance from the cable surface, both sides, one curve per
  current (lines 919-932).

In addition to the MATLAB: the monopole and monopole-with-return
configurations (``cable_config``), the bipole pole spacing on the cable form,
burial depth with the seabed line and profiles along it, and the directions of
the Earth's field relative to the cable (``field_*`` results, drawn as a
compass in the app). Exposure: the scalar anomaly ΔF a magnetometer reads and
its gradient, the furthest each level reaches in any direction, the width of
seabed at or above each level, the field straight up from the seabed to the
sea surface (with the compass deviation there), and the effect against the
cable's heading.

With ``include_earth`` false the background geomagnetic field is left out:
only the cable's own field is computed (its map, profiles, the reach of each
|B| level and the seabed widths at them, ``max_cable_uT``), and the results
carry ``earth_field_included: False``. Nothing that compares the cable's field
with the Earth's is returned.
"""
from datetime import datetime

import numpy as np
from fastapi import APIRouter
from pydantic import BaseModel, Field, field_validator

from calculations import field_analysis as fa
from calculations import mesh as mesh_mod

from .plot_helpers import (
    LINE_COLORS,
    multi_line_plot,
    polar_multi_plot,
    polar_surface_plot,
    sea_surface_shapes,
)

router = APIRouter()

try:
    from pygeomag import GeoMag
    WMM_AVAILABLE = True
except ImportError:
    WMM_AVAILABLE = False

#: Samples along each profile line.
PROFILE_SAMPLES = 400

#: How far from the cable (m) the widths, the reaches and the heading rose
#: search. The field of line currents has no natural end (a monopole's falls
#: off only as 1/r), so the search stops here and says so.
SEARCH_LIMIT = 1.0e5

#: Geometric steps past the profile range (or the plotted seabed line) in
#: that search.
SEARCH_TAIL = 400

#: Spokes per turn for the worst-case reach: close to a conductor the field
#: changes quickly with direction.
REACH_SPOKES = 360

#: Heights sampled on the line straight up from the seabed.
COLUMN_SAMPLES = 400

#: Bearing step of the heading rose (°).
ROSE_STEP_DEG = 5.0

#: |ΔF| levels (nT) when none are given.
DEFAULT_ANOMALY_LEVELS_NT = (1.0, 5.0, 10.0, 50.0)

CONFIG_TITLES = {
    "bipole": "DC bipole",
    "monopole": "DC monopole",
    "monopole_return": "DC monopole with return cable",
}


class DCBipoleParams(BaseModel):
    cable_config: str = Field(
        "bipole",
        description="'bipole' (default), 'monopole' (single cable, sea/electrode "
                    "return) or 'monopole_return' (main cable plus a smaller return cable).",
    )
    r_DC: float = Field(0.060, description="Cable radius (m); the main cable for a monopole")
    cable_angle: float = Field(15.119, description="degrees from true north towards east")
    cable_slope: float = Field(
        0, description="degrees; positive tilts the cable axis up along its heading")
    I_DC: float = Field(1000)
    B_earth_X: float = Field(9578, description="nT, true north")
    B_earth_Y: float = Field(2588, description="nT, true east")
    B_earth_Z: float = Field(53601, description="nT, vertical (down)")
    include_earth: bool = Field(
        True,
        description="Add the cable's field to the background geomagnetic field. False: "
                    "only the cable's own field is computed and returned (no perturbation, "
                    "anomaly, direction or compass outputs); the Earth field and the cable "
                    "direction are then not used.",
    )
    grid_size: int = Field(
        400, description="Ignored: the maps use a graded polar mesh (see `mesh`).",
    )
    mesh: str = Field(
        mesh_mod.DEFAULT_PRESET,
        description="Map mesh: 'standard', 'fine' (default) or 'ultra'; finest at the "
                    "conductor surfaces (calculations/mesh.py).",
    )
    x_min: float = Field(-1, description="X-axis min (m)")
    x_max: float = Field(1, description="X-axis max (m)")
    y_min: float = Field(-1, description="Y-axis min (m)")
    y_max: float = Field(1, description="Y-axis max (m)")
    r_max: float = Field(
        50,
        description="Radial profile max distance (m) from the cable centre. Governs "
                    "the profiles and the distance-to-level search, not the heatmap window.",
    )
    pole_spacing: float | None = Field(
        None,
        description="Bipole only: centre-to-centre distance between the two poles (m). "
                    "Null means 2*r_DC, the touching layout of the MATLAB.",
    )
    circuit_separation: float = Field(
        0,
        description="Bipole only: centre-to-centre distance to a second bipole "
                    "circuit (m). 0 (default) means a single circuit.",
    )
    circuit_polarity: str = Field(
        "opposite",
        description="Second circuit's pole order: 'opposite' (default, mirrored) or 'same'.",
    )
    return_radius: float | None = Field(
        None,
        description="Monopole with return: radius of the return cable (m). Null is half of r_DC.",
    )
    return_spacing: float | None = Field(
        None,
        description="Monopole with return: centre-to-centre distance between the main and "
                    "return cables (m). Null means touching.",
    )
    buried: bool = Field(False, description="Cable buried below the seabed")
    burial_depth: float = Field(1.0, description="Depth from the seabed down to the cable centre (m)")
    profile_currents: str | list[float] | None = Field(
        None,
        description="Currents (A) to draw one profile curve each for, e.g. "
                    "'1000, 1500, 2000'. Null or blank: the cable's own current.",
    )
    levels_uT: str | list[float] | None = Field(
        None,
        description="Field levels in µT to report a distance for, e.g. "
                    "'1, 10, 100'. Null uses 1/10/100; '' disables.",
    )
    anomaly_levels_nT: str | list[float] | None = Field(
        None,
        description="|ΔF| levels in nT for the seabed widths, the worst-case reach and the "
                    "heights above the cable, e.g. '1, 5, 10, 50'. Null uses 1/5/10/50; "
                    "'' disables.",
    )
    angle_threshold: float = Field(
        1.0,
        description="Direction change (°) the disturbed seabed width and height are "
                    "measured at, as in the route profile.",
    )
    water_depth: float | None = Field(
        None,
        description="Water depth (m) from the seabed to the sea surface. Null: the field "
                    "above the cable runs up to r_max from the cable centre, with no sea surface.",
    )
    field_output: str = Field(
        "resultant",
        description="'resultant' (default) or anything else to add the "
                    "|Bx| and |By| component surfaces.",
    )
    dpi: int = Field(150, description="Plot DPI (72-600)")

    @field_validator("water_depth")
    @classmethod
    def _water(cls, value: float | None) -> float | None:
        if value is None:
            return None
        if not np.isfinite(value) or value <= 0:
            raise ValueError("Water depth must be greater than 0 m")
        return float(value)

    @field_validator("angle_threshold")
    @classmethod
    def _threshold(cls, value: float) -> float:
        if not np.isfinite(value) or value <= 0 or value >= 180:
            raise ValueError("The direction-change threshold must be between 0° and 180°")
        return float(value)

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

    @field_validator("burial_depth")
    @classmethod
    def _depth(cls, value: float) -> float:
        if not np.isfinite(value) or value <= 0:
            raise ValueError("Burial depth must be greater than 0 m")
        return float(value)

    @field_validator("mesh")
    @classmethod
    def _mesh(cls, value: str) -> str:
        return mesh_mod.preset_of(value, mesh_mod.DC_MESH_PRESETS)[0]

    def layout(self):
        return fa.dc_layout(
            self.cable_config, self.r_DC, self.pole_spacing, self.circuit_separation,
            self.circuit_polarity, self.return_radius, self.return_spacing,
        )


class WMMRequest(BaseModel):
    lat: float
    lon: float
    date: str = ""  # DD/MM/YYYY


def _signed_profile(r_from_centre, left_edge, right_edge, layout, k):
    """|B| (µT) to the left and right of the cable group, both measured out from
    the outermost conductor surface on that side (MATLAB lines 919-932)."""
    reach = r_from_centre
    right_x = right_edge + reach
    left_x = left_edge - reach
    bx, by, _ = fa.dc_line_field(right_x, np.zeros_like(right_x), [c[:3] for c in layout], k)
    right = np.sqrt(bx**2 + by**2) * 1e6
    bx, by, _ = fa.dc_line_field(left_x, np.zeros_like(left_x), [c[:3] for c in layout], k)
    left = np.sqrt(bx**2 + by**2) * 1e6
    x = (-reach[::-1]).tolist() + [None] + reach.tolist()
    y = left[::-1].tolist() + [None] + right.tolist()
    return x, y, right


def _listed(values) -> list:
    """A float list for a plot, with None where there is no value."""
    return [float(v) if np.isfinite(v) else None for v in np.asarray(values, dtype=float)]


def _node_areas(mesh) -> np.ndarray:
    """``(n_theta, n_r)`` area each node of a polar mesh stands for (m²)."""
    r = mesh.r
    edges = np.concatenate([[r[0]], (r[1:] + r[:-1]) / 2.0, [r[-1]]])
    ring = r * np.diff(edges) * (2 * np.pi / mesh.n_theta)
    return np.broadcast_to(ring[None, :], (mesh.n_theta, mesh.n_r))


def _area_quantile(values, areas, q: float) -> float:
    """The value below which a fraction ``q`` of the area lies.

    By area, not by node: the graded mesh crowds its nodes round the
    conductors, where the values are largest.
    """
    v = np.asarray(values, dtype=float).ravel()
    w = np.asarray(areas, dtype=float).ravel()
    ok = np.isfinite(v) & (w > 0)
    if not ok.any():
        return float("nan")
    order = np.argsort(v[ok])
    cum = np.cumsum(w[ok][order])
    i = int(np.searchsorted(cum, q * cum[-1]))
    return float(v[ok][order][min(i, order.size - 1)])


def compute(p: DCBipoleParams) -> dict:
    """Pure calculation — shared by the HTTP route and the run engine."""
    mu0 = 4 * np.pi * 1e-7
    ca = np.deg2rad(p.cable_angle)
    cs = np.deg2rad(p.cable_slope)

    Bx = p.B_earth_X * 1e-9
    By = p.B_earth_Y * 1e-9
    Bz = p.B_earth_Z * 1e-9

    # Earth's field in the cable frame (MATLAB lines 748-757).
    x_hat = np.array([-np.sin(ca), np.cos(ca), 0])
    y_hat = np.array([-np.cos(ca) * np.sin(cs), -np.sin(ca) * np.sin(cs), -np.cos(cs)])
    z_hat = np.array([np.cos(ca) * np.cos(cs), np.sin(ca) * np.cos(cs), -np.sin(cs)])
    Be = np.array([Bx, By, Bz])
    Bcx, Bcy, Bcz = x_hat @ Be, y_hat @ Be, z_hat @ Be
    B_earth = np.linalg.norm(Be)

    dpi = min(max(p.dpi, 72), 600)
    y_max = p.y_max
    if p.buried and p.burial_depth >= y_max:
        y_max = p.burial_depth * 1.25
    window = (p.x_min, p.x_max, p.y_min, y_max)

    layout = p.layout()
    conductors = [c[:3] for c in layout]
    k_DC = mu0 * p.I_DC / (2 * np.pi)

    # The seabed: the burial depth above the cable centre, or the base of the
    # cable when it lies on the seabed (as the route profile takes it).
    bottom = min(cy - radius for _cx, cy, _s, radius in layout)
    top = max(cy + radius for _cx, cy, _s, radius in layout)
    seabed_y = float(p.burial_depth) if p.buried else float(bottom)
    if p.water_depth is not None and seabed_y + p.water_depth <= top:
        return {
            "status": "error",
            "message": (
                f"Water depth {p.water_depth:g} m leaves the top of the cable above the sea "
                f"surface: it must exceed {top - seabed_y:.3g} m."
            ),
        }

    # Graded polar mesh about the conductor group (calculations/mesh.py):
    # rings finest at every conductor surface, coarser far out.
    mesh = mesh_mod.dc_mesh(layout, window, p.mesh)
    X, Y = mesh.xy()
    Bfx, Bfy, _ = fa.dc_line_field(X, Y, conductors, k_DC)
    Bnorm = np.sqrt(Bfx**2 + Bfy**2)
    # "inside" = no value to show: deep inside a conductor, or well beyond the
    # window. One node of margin is kept past each edge (the line-current field
    # continues smoothly inside a conductor's surface; the drawn disc covers
    # it), so the cells along a conductor or the window edge render cleanly
    # instead of leaving a saw-tooth of empty cells. `outside` is the strict
    # set — every conductor and everything beyond the window — for the
    # reported extremes, the colour range and the contour levels.
    conductor = fa.dc_layout_mask(X, Y, layout)
    # Per conductor, so touching cables each keep their own margin where they meet.
    deep = np.zeros_like(conductor)
    for c in layout:
        deep |= mesh_mod.deep_inside(fa.dc_layout_mask(X, Y, [c]))
    inside = deep | mesh_mod.beyond_window(mesh, window)
    outside = conductor | ~mesh_mod.inside_window(mesh, window)
    valid = ~outside
    earth = p.include_earth

    Bnorm_uT = Bnorm * 1e6
    Bnorm_uT[inside] = np.nan

    shapes = fa.dc_layout_shapes(layout)
    if p.buried:
        shapes.append(fa.seabed_shape(p.burial_depth))
    shapes += sea_surface_shapes(seabed_y, p.water_depth, window)
    title = CONFIG_TITLES[p.cable_config]
    mesh_note = f"Mesh of {mesh.n_r} × {mesh.n_theta} points"

    plots = {
        "cable_field": polar_surface_plot(
            mesh, Bnorm_uT, f"{title} |B|", "x (m)", "y (m)",
            "|B| (µT)", window, shapes=shapes, subtitle=mesh_note, valid=valid),
    }
    earth_results: dict = {}
    scalar_results: dict = {}
    if earth:
        earth_results = _earth_maps(
            p, mesh, plots, window, shapes, valid, inside, outside, layout, conductors, k_DC,
            X, Y, Bfx, Bfy, Bnorm, (Bcx, Bcy, Bcz, B_earth))
        scalar_results = earth_results.pop("scalar")

    if (p.field_output or "resultant").lower() != "resultant":
        for key, arr, label in (
            ("bx_surface", Bfx, "|Bx| — Cartesian component"),
            ("by_surface", Bfy, "|By| — Cartesian component"),
        ):
            data = np.abs(arr) * 1e6
            plots[key] = polar_surface_plot(
                mesh, np.where(inside, np.nan, data), label, "x (m)", "y (m)",
                "|B| (µT)", window, shapes=shapes, valid=valid)

    # ── |B| against distance from the cable surface, both sides ──
    left_edge, right_edge = fa.dc_layout_edges(layout)
    reach_end = max(float(p.r_max) - right_edge, 1e-3)
    if not np.isfinite(reach_end):
        reach_end = 10 * max(right_edge, 1e-3)
    reach = np.linspace(0.0, reach_end, PROFILE_SAMPLES)
    currents = fa.parse_currents_A(p.profile_currents, p.I_DC)
    series = []
    own_right = None
    for I in currents:
        k = mu0 * I / (2 * np.pi)
        xs, ys, right = _signed_profile(reach, left_edge, right_edge, layout, k)
        series.append({"x": xs, "y": ys, "label": fa.current_label(I)})
        if I == p.I_DC:
            own_right = right
    if own_right is None:
        own_right = _signed_profile(reach, left_edge, right_edge, layout, k_DC)[2]
    plots["radial_profile"] = multi_line_plot(
        series, "|B| against distance from the cable", "Distance from the surface (m)",
        "|B| (µT)", dpi=dpi,
        subtitle="along the line through the cable centres; left and right of the outer surfaces",
        legacy_xy=True)

    # ── Along the seabed ──
    seabed: dict = {}
    if p.buried:
        half = fa.seabed_half_width(p.burial_depth, (p.x_min, p.x_max))
        xs = np.linspace(-half, half, PROFILE_SAMPLES)
        ys = np.full_like(xs, p.burial_depth)
        sb_series = []
        for I in currents:
            k = mu0 * I / (2 * np.pi)
            bx, by, _ = fa.dc_line_field(xs, ys, conductors, k)
            sb_series.append({"x": xs.tolist(), "y": (np.sqrt(bx**2 + by**2) * 1e6).tolist(),
                              "label": fa.current_label(I)})
        bx, by, _ = fa.dc_line_field(xs, ys, conductors, k_DC)
        sb_sub = f"along the seabed, {p.burial_depth:.4g} m above the cable centre"
        plots["seabed_profile"] = multi_line_plot(
            sb_series, "|B| along the seabed", "x (m)", "|B| (µT)", dpi=dpi,
            subtitle=sb_sub, legacy_xy=True)
        if earth:
            sb_total = np.sqrt((bx + Bcx)**2 + (by + Bcy)**2 + Bcz**2)
            sb_angle = (180 / np.pi) * np.arccos(np.clip(
                ((bx + Bcx) * Bcx + (by + Bcy) * Bcy + Bcz * Bcz) / (B_earth * sb_total),
                -1.0, 1.0))
            plots["seabed_angle_profile"] = multi_line_plot(
                [{"x": xs.tolist(), "y": sb_angle.tolist(), "label": fa.current_label(p.I_DC)}],
                "Earth-field direction change along the seabed", "x (m)", "angle (°)", dpi=dpi,
                subtitle=sb_sub, legacy_xy=True)
        seabed = {
            "burial_depth_m": float(p.burial_depth),
            "max_cable_seabed_uT": float(np.nanmax(np.sqrt(bx**2 + by**2) * 1e6)),
        }
        if earth:
            seabed["max_angle_seabed_deg"] = float(np.nanmax(sb_angle))

    levels = fa.parse_levels_uT(p.levels_uT)
    r_prof = right_edge + reach

    layout_results = {"cable_config": p.cable_config}
    if p.cable_config == "bipole":
        layout_results.update({
            "pole_spacing_m": float(2 * p.r_DC if p.pole_spacing is None else p.pole_spacing),
            "circuit_separation_m": float(p.circuit_separation or 0.0),
        })
    elif p.cable_config == "monopole_return":
        (x_main, _, _, _), (x_ret, _, _, r_ret) = layout
        layout_results.update({
            "return_radius_m": float(r_ret),
            "return_spacing_m": float(x_ret - x_main),
        })

    # The peak is on a conductor surface (dc_surface_peak); evaluate it there
    # so the number does not depend on the map mesh.
    max_cable_uT = max(float(np.nanmax(np.where(outside, np.nan, Bnorm_uT))),
                       fa.dc_surface_peak(layout, k_DC, window) * 1e6)

    exposure = _exposure(
        p, layout, k_DC, Be, (x_hat, y_hat), (Bcx, Bcy, Bcz, B_earth), seabed_y, r_prof, levels,
        fa.distance_to_levels(r_prof, own_right, levels), plots, dpi)

    if not earth:
        return {
            "status": "success",
            "plots": plots,
            "results": {
                "max_cable_uT": max_cable_uT,
                "min_cable_uT": float(np.nanmin(np.where(outside, np.nan, Bnorm_uT))),
                "earth_field_included": False,
                "r_max_m": float(r_prof[-1]),
                "distance_to_level_uT": fa.distance_to_levels(r_prof, own_right, levels),
                "mesh_preset": mesh.preset,
                "mesh_nodes": mesh.nodes,
                **layout_results,
                **seabed,
                **exposure,
            },
        }

    geometry = fa.field_cable_geometry(
        p.B_earth_X, p.B_earth_Y, p.B_earth_Z, p.cable_angle, p.cable_slope)

    return {
        "status": "success",
        "plots": plots,
        "results": {
            "max_cable_uT": max_cable_uT,
            "min_cable_uT": float(np.nanmin(np.where(outside, np.nan, Bnorm_uT))),
            "earth_field_nT": float(B_earth * 1e9),
            # |B_total - B_earth| is the cable's own field, in nT.
            "max_anomaly_nT": max_cable_uT * 1e3,
            "max_angle_deg": earth_results["max_angle_deg"],
            # The radial distance the distance-to-level search actually reached,
            # so the UI can say "not reached within 50 m" instead of "within r_max".
            "r_max_m": float(r_prof[-1]),
            "distance_to_level_uT": fa.distance_to_levels(r_prof, own_right, levels),
            "field_declination_deg": geometry["declination_deg"],
            "field_inclination_deg": geometry["inclination_deg"],
            "field_cable_horizontal_angle_deg": geometry["horizontal_angle_deg"],
            "field_cable_acute_angle_deg": geometry["acute_horizontal_angle_deg"],
            "field_cable_angle_3d_deg": geometry["angle_3d_deg"],
            "field_parallel_nT": geometry["parallel_nT"],
            "field_perpendicular_nT": geometry["perpendicular_horizontal_nT"],
            "field_vertical_nT": geometry["vertical_nT"],
            "cable_heading_deg": float(p.cable_angle),
            "mesh_preset": mesh.preset,
            "mesh_nodes": mesh.nodes,
            **layout_results,
            **seabed,
            **scalar_results,
            **exposure,
        },
    }


def _earth_maps(p: DCBipoleParams, mesh, plots: dict, window, shapes, valid, inside, outside,
                layout, conductors, k_DC: float, X, Y, Bfx, Bfy, Bnorm, earth) -> dict:
    """The maps that need the Earth's field: perturbation, direction change,
    anomaly and the scalar anomaly with its gradient. Adds them to ``plots``
    (in that order, after the cable field) and returns ``max_angle_deg`` and,
    under ``scalar``, the scalar anomaly extremes."""
    Bcx, Bcy, Bcz, B_earth = earth

    # Perturbation of the Earth's field (MATLAB lines 816-819, 888-890).
    Bxp = Bfx + Bcx
    Byp = Bfy + Bcy
    Bnorm_per = np.sqrt(Bxp**2 + Byp**2 + Bcz**2)
    pert_log = np.log10(np.abs(Bnorm_per / B_earth))
    with np.errstate(invalid="ignore"):
        cos_angle = (Bxp * Bcx + Byp * Bcy + Bcz * Bcz) / (B_earth * Bnorm_per)
    angle_deg = (180 / np.pi) * np.arccos(np.clip(cos_angle, -1.0, 1.0))
    pert_log[inside] = np.nan
    angle_deg[inside] = np.nan

    earth_note = f"Earth field |B| = {B_earth * 1e9:.0f} nT"
    plots.update({
        "perturbation": polar_surface_plot(
            mesh, pert_log, "Earth-field magnitude perturbation", "x (m)", "y (m)",
            "log₁₀(|B_total| / |B_earth|)", window, cmap="RdBu_r", shapes=shapes, valid=valid,
            subtitle=f"{earth_note}; line: cable field equals the Earth field",
            # ratio = |B_cable| / |B_earth| = cable_field (µT) × 1e-6 / |B_earth|:
            # sent as a scaled reference to that map, not a second grid.
            isolines=[{"z_ref": {"plot": "cable_field", "scale": 1e-6 / B_earth},
                       "level": 1.0, "label": "|B_cable| = |B_earth|"}]),
        "angle_perturbation": polar_surface_plot(
            mesh, angle_deg, "Earth-field direction change", "x (m)", "y (m)",
            "angle (°)", window, cmap="RdYlBu_r", shapes=shapes, zrange=(0.0, 180.0), valid=valid,
            subtitle="angle between the total field and the undisturbed Earth field"),
    })

    # Anomaly in nanotesla. |B_total - B_earth| reduces exactly to
    # the cable's own field, because the Earth field is uniform across the
    # section and cancels in the difference.
    anomaly_nT = Bnorm * 1e9
    anomaly_nT[inside] = np.nan
    plots["anomaly_nT"] = polar_surface_plot(
        mesh, anomaly_nT, "Earth-field anomaly", "x (m)", "y (m)", "|ΔB| (nT)",
        window, cmap="magma", shapes=shapes, subtitle=f"ambient {earth_note}",
        z_ref={"plot": "cable_field", "scale": 1e3}, valid=valid)

    # Scalar anomaly: the change of total-field intensity a magnetometer reads,
    # |B_total| - |B_earth|, signed; and how fast it changes across the section.
    dF_nT = fa.scalar_anomaly(Bfx, Bfy, Bcx, Bcy, Bcz, B_earth) * 1e9
    gxx, gxy = fa.dc_line_field_gradient(X, Y, conductors, k_DC)
    dF_grad = fa.scalar_anomaly_gradient(Bfx, Bfy, gxx, gxy, Bcx, Bcy, Bcz) * 1e9
    dF_nT[inside] = np.nan
    dF_grad[inside] = np.nan
    areas = np.where(valid, _node_areas(mesh), 0.0)
    span = _area_quantile(np.abs(dF_nT), areas, 0.98)
    if not (np.isfinite(span) and span > 0):
        span = float(np.nanmax(np.abs(np.where(valid, dF_nT, np.nan)))) or 1.0
    plots["scalar_anomaly"] = polar_surface_plot(
        mesh, dF_nT, "Scalar anomaly ΔF", "x (m)", "y (m)", "ΔF (nT)", window,
        cmap="RdBu_r", shapes=shapes, zrange=(-span, span), valid=valid,
        subtitle=f"|B_total| − |B_earth|, as a total-field magnetometer reads it; {earth_note}; "
                 f"colours span 98 % of the area")
    plots["scalar_anomaly"]["zmid"] = 0.0
    plots["scalar_anomaly_gradient"] = polar_surface_plot(
        mesh, dF_grad, "Scalar anomaly gradient", "x (m)", "y (m)", "|∇ΔF| (nT/m)", window,
        cmap="magma", shapes=shapes, valid=valid,
        subtitle="how fast ΔF changes across the section; it does not change along the cable")
    # ΔF peaks on a conductor surface (|B_total| has no maximum away from the
    # conductors); its minimum can lie anywhere, so the map's is taken too.
    surf_x, surf_y = fa.dc_surface_points(layout, window)
    surf_bx, surf_by, _ = fa.dc_line_field(surf_x, surf_y, conductors, k_DC)
    surf_dF = fa.scalar_anomaly(surf_bx, surf_by, Bcx, Bcy, Bcz, B_earth) * 1e9
    map_dF = np.where(valid, dF_nT, np.nan)
    scalar_results = {
        "max_scalar_anomaly_nT": float(np.nanmax(np.concatenate([map_dF.ravel(), surf_dF]))),
        "min_scalar_anomaly_nT": float(np.nanmin(np.concatenate([map_dF.ravel(), surf_dF]))),
    }

    return {"max_angle_deg": float(np.nanmax(np.where(outside, np.nan, angle_deg))),
            "scalar": scalar_results}


def _exposure(p: DCBipoleParams, layout, k: float, Be, frame, earth, seabed_y: float,
              r_prof, levels, profile_reach: dict, plots: dict, dpi: int) -> dict:
    """Worst-case reach, the seabed, the line straight up and the heading rose.

    ``Be`` is the Earth's field north-east-down (T), ``frame`` the cable's
    ``(x_hat, y_hat)`` and ``earth`` the Earth's field in the cable frame with
    its magnitude, as ``compute`` has them; ``profile_reach`` is the radial
    profile's distance to each level. Adds the plots to ``plots`` and returns
    the results.
    """
    conductors = [c[:3] for c in layout]
    x_hat, y_hat = frame
    e_x, e_y, e_z, e_norm = earth
    threshold = float(p.angle_threshold)
    earth_on = p.include_earth
    anomaly_levels = fa.parse_levels_uT(p.anomaly_levels_nT, default=DEFAULT_ANOMALY_LEVELS_NT)
    limit = max(SEARCH_LIMIT, float(r_prof[-1]))

    def cable_uT(bx, by):
        return np.sqrt(bx**2 + by**2) * 1e6

    def angle(bx, by):
        return fa.direction_change(bx, by, e_x, e_y, e_z, e_norm)

    def anomaly(bx, by):
        return fa.scalar_anomaly(bx, by, e_x, e_y, e_z, e_norm) * 1e9

    def anomaly_size(bx, by):
        return np.abs(anomaly(bx, by))

    def deviation(bx, by):
        return fa.compass_deviation(Be, x_hat, y_hat, bx, by)

    def at(xs, ys, quantity):
        """``quantity`` of the cable's field at the points; NaN inside a conductor."""
        with np.errstate(divide="ignore", invalid="ignore"):
            bx, by, _ = fa.dc_line_field(xs, ys, conductors, k)
            values = quantity(bx, by)
        return np.where(fa.dc_layout_mask(xs, ys, layout), np.nan, values)

    # ── The furthest each level reaches, in any direction ──
    r_search = fa.extend_radii(r_prof, limit, SEARCH_TAIL)

    def ring(quantity, radii):
        return fa.ring_max(
            lambda r, phi: at(r * np.cos(phi), r * np.sin(phi), quantity), radii, REACH_SPOKES)

    def reach(quantity, lvls):
        peak, direction = ring(quantity, r_search)
        return fa.reach_to_levels(r_search, peak, direction, lvls,
                                  lambda radii: ring(quantity, radii)[0])

    b_reach, b_direction = reach(cable_uT, levels)
    if not earth_on:
        out: dict = {
            "worst_distance_to_level_uT": fa.no_shorter_than(b_reach, profile_reach),
            "worst_direction_to_level_uT": b_direction,
            "worst_search_m": float(r_search[-1]),
        }
    else:
        f_reach, f_direction = reach(anomaly_size, anomaly_levels)
        out = {
            "worst_distance_to_level_uT": fa.no_shorter_than(b_reach, profile_reach),
            "worst_direction_to_level_uT": b_direction,
            "worst_distance_to_level_nT": f_reach,
            "worst_direction_to_level_nT": f_direction,
            "worst_search_m": float(r_search[-1]),
            "angle_threshold_deg": threshold,
        }

    # ── Along the seabed, searched past the plotted line ──
    half = fa.seabed_half_width(p.burial_depth if p.buried else abs(seabed_y), (p.x_min, p.x_max))
    line = fa.search_line(half, limit, PROFILE_SAMPLES, SEARCH_TAIL)
    on_line = np.full_like(line, seabed_y)

    def on_seabed(quantity):
        return lambda xs: at(xs, np.full_like(xs, seabed_y), quantity)

    seabed_groups = [
        fa.line_exposure("B", "|B|", "µT", line, at(line, on_line, cable_uT), levels,
                         on_seabed(cable_uT)),
    ]
    if earth_on:
        seabed_groups += [
            fa.line_exposure("angle", "Direction change", "°", line, at(line, on_line, angle),
                             [threshold], on_seabed(angle)),
            fa.line_exposure("anomaly", "|ΔF|", "nT", line, at(line, on_line, anomaly_size),
                             anomaly_levels, on_seabed(anomaly_size)),
        ]
    out["seabed_width_uT"] = fa.widths_by_level(seabed_groups[0]["rows"])
    if earth_on:
        out["seabed_angle_width_m"] = seabed_groups[1]["rows"][0]["width_m"]
        out["seabed_width_nT"] = fa.widths_by_level(seabed_groups[2]["rows"])
    out["seabed_exposure"] = {
        "seabed_y_m": seabed_y,
        "surface_laid": not p.buried,
        "half_width_m": float(line[-1]),
        "basis": "section",
        "groups": seabed_groups,
    }
    if "seabed_profile" in plots:
        plots["seabed_profile"]["shapes"] = fa.level_lines(levels, "µT")
    if "seabed_angle_profile" in plots:
        plots["seabed_angle_profile"]["shapes"] = fa.level_lines([threshold], "°")

    # ── Straight up from the seabed over the cable centre ──
    surface = p.water_depth
    column_top = float(surface) if surface is not None else float(r_prof[-1]) - seabed_y
    if column_top <= 0:
        column_top = float(r_prof[-1])
    heights = fa.column_heights(column_top, COLUMN_SAMPLES)
    centre = np.zeros_like(heights)
    up_y = seabed_y + heights

    def up(quantity):
        return lambda hs: at(np.zeros_like(hs), seabed_y + hs, quantity)

    col_b = at(centre, up_y, cable_uT)
    groups = [
        fa.column_exposure("B", "|B|", "µT", heights, col_b, levels, surface, fn=up(cable_uT)),
    ]
    col_dev = None
    if earth_on:
        col_angle = at(centre, up_y, angle)
        col_dF = at(centre, up_y, anomaly)
        groups.append(fa.column_exposure("angle", "Direction change", "°", heights, col_angle,
                                         [threshold], surface, fn=up(angle)))
        if surface is not None:
            col_dev = at(centre, up_y, deviation)
            groups.append(fa.column_exposure("deviation", "Compass deviation", "°", heights,
                                             col_dev, [], surface))
        groups.append(fa.column_exposure("anomaly", "ΔF", "nT", heights, np.abs(col_dF),
                                         anomaly_levels, surface, readings=col_dF,
                                         fn=up(anomaly_size)))
    out["water_column"] = {
        "seabed_y_m": seabed_y,
        "height_m": column_top,
        "to_surface": surface is not None,
        "basis": "section",
        "groups": groups,
    }
    if surface is not None:
        out["water_depth_m"] = float(surface)

    seabed_note = (f"seabed {p.burial_depth:.4g} m above the cable centre" if p.buried
                   else "seabed at the cable's base")
    top_note = (f"sea surface {column_top:.4g} m above the seabed" if surface is not None
                else f"up to {float(r_prof[-1]):.4g} m from the cable centre (r max)")
    col_sub = f"straight up from the seabed over the cable centre; {seabed_note}; {top_note}"
    plots["field_above"] = multi_line_plot(
        [{"x": heights.tolist(), "y": _listed(col_b), "label": fa.current_label(p.I_DC)}],
        "|B| above the cable", "Height above the seabed (m)", "|B| (µT)", dpi=dpi,
        subtitle=col_sub)
    plots["field_above"]["shapes"] = fa.level_lines(levels, "µT")
    if not earth_on:
        return out
    series = [{"x": heights.tolist(), "y": _listed(col_angle), "label": "direction change"}]
    if col_dev is not None:
        series.append({"x": heights.tolist(), "y": _listed(col_dev),
                       "label": "compass deviation, positive towards east"})
    plots["field_above_angle"] = multi_line_plot(
        series, "Field direction above the cable", "Height above the seabed (m)", "Angle (°)",
        dpi=dpi, subtitle=col_sub)
    plots["field_above_angle"]["shapes"] = fa.level_lines([threshold], "°")

    # ── Against the cable's heading: the same site, current and cable at every
    # bearing, the Earth's field turned into each bearing's cable frame.
    headings = np.arange(0.0, 360.0, ROSE_STEP_DEG)
    hx, hy, hz = fa.cable_frame(headings, p.cable_slope)
    ex, ey, ez = hx @ Be, hy @ Be, hz @ Be
    with np.errstate(divide="ignore", invalid="ignore"):
        bx_l, by_l, _ = fa.dc_line_field(line, on_line, conductors, k)
    inside_l = fa.dc_layout_mask(line, on_line, layout)
    rose_angle = fa.direction_change(bx_l[None, :], by_l[None, :], ex[:, None], ey[:, None],
                                     ez[:, None], e_norm)
    rose_angle = np.nanmax(np.where(inside_l[None, :], np.nan, rose_angle), axis=1)
    rose = [{"r": _listed(rose_angle), "label": "largest direction change at the seabed"}]
    rose_dev = None
    if surface is not None:
        y_top = np.full_like(line, seabed_y + surface)
        with np.errstate(divide="ignore", invalid="ignore"):
            bx_t, by_t, _ = fa.dc_line_field(line, y_top, conductors, k)
        dev = fa.compass_deviation(Be, hx[:, None, :], hy[:, None, :], bx_t[None, :], by_t[None, :])
        rose_dev = np.nanmax(np.abs(dev), axis=1)
        rose.append({"r": _listed(rose_dev), "label": "largest compass deviation at the sea surface"})
    plot = polar_multi_plot(
        np.deg2rad(headings), rose, "Effect against cable heading", "Angle (°)",
        subtitle=f"cable bearing from true north, clockwise, every {ROSE_STEP_DEG:g}°; the same "
                 "site, Earth field, current and cable; largest along a line across the cable")
    # Drawn as a compass: a bearing b sits at the polar angle 90° - b (north
    # up, clockwise) and the frontend labels the angles as bearings. The
    # linear view keeps the bearings themselves along x.
    bearings = headings.tolist()
    thetas = ((90.0 - headings) % 360.0).tolist()
    plot["theta"] = thetas
    plot["x"] = bearings
    plot["xlabel"] = "Bearing (°)"
    plot["angle_axis"] = "bearing"
    entries = plot.get("polarSeries") or [
        {"theta": thetas, "r": plot["r"], "label": "Largest direction change at the seabed",
         "color": plot["color"]}]
    for entry in entries:
        entry["theta"] = thetas
    reach = max(float(np.nanmax(rose_angle)),
                float(np.nanmax(rose_dev)) if rose_dev is not None else 0.0)
    own = (90.0 - float(p.cable_angle)) % 360.0
    entries.append({"theta": [own, own], "r": [0.0, reach], "label": "This cable's heading",
                    "color": LINE_COLORS["warning"]})
    plot["polarSeries"] = entries
    plots["heading_rose"] = plot

    def extremes(prefix: str, values) -> None:
        worst = int(np.nanargmax(values))
        best = int(np.nanargmin(values))
        out[f"{prefix}_worst_heading_deg"] = float(headings[worst])
        out[f"{prefix}_worst_deg"] = float(values[worst])
        out[f"{prefix}_best_heading_deg"] = float(headings[best])
        out[f"{prefix}_best_deg"] = float(values[best])

    extremes("rose_angle", rose_angle)
    if rose_dev is not None:
        extremes("rose_deviation", rose_dev)
    return out


def line_values(p: DCBipoleParams, xs, ys) -> list[dict]:
    """Cable field and Earth-field perturbation at arbitrary points, exactly.

    For "extract along a line" — the same closed-form field as the maps,
    evaluated at each point. Points inside a conductor come back null. Without
    the background field (``include_earth`` false) only the cable's own field
    columns are returned.
    """
    mu0 = 4 * np.pi * 1e-7
    xs = np.asarray(xs, dtype=float)
    ys = np.asarray(ys, dtype=float)
    ca = np.deg2rad(p.cable_angle)
    cs = np.deg2rad(p.cable_slope)
    x_hat = np.array([-np.sin(ca), np.cos(ca), 0])
    y_hat = np.array([-np.cos(ca) * np.sin(cs), -np.sin(ca) * np.sin(cs), -np.cos(cs)])
    z_hat = np.array([np.cos(ca) * np.cos(cs), np.sin(ca) * np.cos(cs), -np.sin(cs)])
    Be = np.array([p.B_earth_X, p.B_earth_Y, p.B_earth_Z]) * 1e-9
    Bcx, Bcy, Bcz = x_hat @ Be, y_hat @ Be, z_hat @ Be
    B_earth = np.linalg.norm(Be)

    layout = p.layout()
    k = mu0 * p.I_DC / (2 * np.pi)
    bx, by, _ = fa.dc_line_field(xs, ys, [c[:3] for c in layout], k)
    inside = fa.dc_layout_mask(xs, ys, layout)

    def col(key, label, unit, arr):
        values = np.where(inside, np.nan, np.asarray(arr, dtype=float))
        return {"key": key, "label": label, "unit": unit,
                "values": [None if not np.isfinite(v) else float(v) for v in values]}

    cable = [
        col("B", "|B| cable", "µT", np.sqrt(bx ** 2 + by ** 2) * 1e6),
        col("Bx", "Bx cable", "µT", bx * 1e6),
        col("By", "By cable", "µT", by * 1e6),
    ]
    if not p.include_earth:
        # Only the cable's own field: the Earth field is not part of the model.
        return cable
    total = np.sqrt((bx + Bcx) ** 2 + (by + Bcy) ** 2 + Bcz ** 2)
    angle = (180 / np.pi) * np.arccos(np.clip(
        ((bx + Bcx) * Bcx + (by + Bcy) * Bcy + Bcz * Bcz) / (B_earth * total), -1.0, 1.0))
    scalar = fa.scalar_anomaly(bx, by, Bcx, Bcy, Bcz, B_earth) * 1e9
    return [
        *cable,
        col("B_total", "|B| total", "nT", total * 1e9),
        col("log_ratio", "log10(|B_total| / |B_earth|)", "", np.log10(total / B_earth)),
        col("angle", "Earth-field direction change", "°", angle),
        col("dF", "Scalar anomaly ΔF", "nT", scalar),
    ]


@router.post("/wmm-lookup")
def wmm_lookup(req: WMMRequest):
    if not WMM_AVAILABLE:
        return {"status": "error", "message": "pygeomag not installed on server"}
    try:
        if req.date:
            parts = req.date.split("/")
            dt = datetime(int(parts[2]), int(parts[1]), int(parts[0]))
        else:
            dt = datetime.now()
        days = 366 if dt.year % 4 == 0 and (dt.year % 100 != 0 or dt.year % 400 == 0) else 365
        dec_year = dt.year + (dt.timetuple().tm_yday - 1) / days
        mag = GeoMag().calculate(req.lat, req.lon, 0, dec_year)
        return {"status": "success", "Bx": round(mag.x, 2), "By": round(mag.y, 2), "Bz": round(mag.z, 2)}
    except Exception as e:
        return {"status": "error", "message": str(e)}


@router.post("/calculate")
def calculate(p: DCBipoleParams):
    return compute(p)
