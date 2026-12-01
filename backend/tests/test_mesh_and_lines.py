"""
The graded polar mesh (calculations/mesh.py), the drawn AC cores, and exact
values along a line.

The golden fixtures freeze the maps' numbers; these tests freeze the
*properties* the mesh exists for: rings finest at the cable surface,
the polar evaluation identical to the Cartesian one, the cores drawn where
the field puts them, and a line profile that is the solver itself rather than
an interpolation of the map.
"""

from __future__ import annotations

import math

import numpy as np
import pytest

from api import dc_bipole, hvac_common, hvac_nonmagnetic, run_engine
from api.dc_bipole import DCBipoleParams
from api.hvac_nonmagnetic import HvacNonmagParams
from calculations import field_analysis as fa
from calculations import mesh as mesh_mod

BASE = "/api/local-projects"


# ── Mesh grading ────────────────────────────────────────────────────────

@pytest.mark.parametrize("preset", list(mesh_mod.MESH_PRESETS))
def test_ac_rings_are_finest_at_the_cable_surface(preset: str) -> None:
    p = mesh_mod.MESH_PRESETS[preset]
    m = mesh_mod.ac_mesh(0.1225, (-1.0, 1.0, -1.0, 1.0), preset)
    steps = np.diff(m.r)
    assert m.r[0] == 0.1225, "the first ring is the cable surface itself"
    assert m.r[-1] == pytest.approx(math.sqrt(2.0)), "the last ring reaches the window corner"
    assert steps[0] == pytest.approx(p["h0"], rel=1e-9)
    # Grows away from the surface, never faster than the preset allows, and
    # is capped far out. (The last step is clipped to land on the corner.)
    assert np.all(steps[1:-1] >= steps[:-2] - 1e-15)
    assert np.all(steps[1:-1] / steps[:-2] <= p["growth"] + 1e-9)
    assert steps.max() <= m.r[-1] * p["h_max_fraction"] + 1e-12
    assert m.n_theta == p["n_theta"]


def test_presets_get_finer_in_order() -> None:
    window = (-1.0, 1.0, -1.0, 1.0)
    sizes = [mesh_mod.ac_mesh(0.1225, window, k).nodes for k in ("standard", "fine", "ultra")]
    assert sizes[0] < sizes[1] < sizes[2]
    first = [np.diff(mesh_mod.ac_mesh(0.1225, window, k).r)[0] for k in ("standard", "fine", "ultra")]
    assert first[0] > first[1] > first[2]


def test_dc_rings_are_finest_at_every_conductor_surface() -> None:
    layout = fa.dc_layout("monopole_return", 0.06, None, return_radius=0.03)
    m = mesh_mod.dc_mesh(layout, (-1.0, 1.0, -1.0, 1.0), "standard")
    steps = np.diff(m.r)
    cx = m.cx
    for x0, _y0, _sign, radius in layout:
        for surface in (abs(x0 - cx) - radius, abs(x0 - cx) + radius):
            if surface <= 0:
                continue
            i = int(np.argmin(np.abs(m.r - surface)))
            local = steps[max(i - 1, 0):i + 1].min()
            assert local <= mesh_mod.DC_MESH_PRESETS["standard"]["h0"] * 1.5, (
                f"ring step {local:.2e} m at the conductor surface r = {surface:.4f} m"
            )


def test_an_unknown_preset_is_a_readable_error() -> None:
    with pytest.raises(ValueError, match="Mesh must be one of"):
        HvacNonmagParams(mesh="coarse")


# ── Polar evaluation is the Cartesian evaluation ────────────────────────

def test_polar_evaluation_equals_pointwise_evaluation() -> None:
    p = HvacNonmagParams(mesh="standard")
    B_fn, E_fn, B_rphi, E_rphi = hvac_nonmagnetic.field_functions(p)
    own = hvac_common.phase_currents(p, p.I_AC)
    m = mesh_mod.ac_mesh(p.r_AC, (-1.0, 1.0, -1.0, 1.0), "standard")
    rr, ph = m.rphi()
    X, Y = m.xy()
    z = p.p_c / 2
    # A sparse subset of nodes is enough to pin the broadcasting.
    sel = (slice(None, None, 37), slice(None, None, 11))
    for polar, cart in ((B_rphi, B_fn), (E_rphi, E_fn)):
        full = polar(rr, ph, z, own)[3][sel]
        point = cart(X[sel], Y[sel], np.full_like(X[sel], z), own)[3]
        assert np.allclose(full, point, rtol=1e-12, atol=0.0)


# ── The cores are where the field puts them ─────────────────────────────

@pytest.mark.parametrize("z", [0.0, 0.3, 1.375, 2.0])
def test_drawn_cores_sit_on_the_field_peaks(z: float) -> None:
    """|B| on a ring just outside the helix peaks next to each drawn core."""
    p = HvacNonmagParams(mesh="standard", z_pos=z)
    B_fn, *_ = hvac_nonmagnetic.field_functions(p)
    own = hvac_common.phase_currents(p, p.I_AC)
    omega = 2 * math.pi / p.p_c
    cores = fa.ac_core_shapes(p.R_h, p.r_AC, p.s, omega, z)
    phi = np.linspace(0, 2 * math.pi, 3600, endpoint=False)
    r = p.R_h + 0.6 * (p.r_AC - p.R_h)
    b = B_fn(r * np.cos(phi), r * np.sin(phi), np.full_like(phi, z), own)[3]
    peaks = [
        i for i in range(phi.size)
        if b[i] > b[i - 1] and b[i] >= b[(i + 1) % phi.size]
    ]
    peaks = sorted(peaks, key=lambda i: -b[i])[:3]
    peak_angles = sorted(math.degrees(phi[i]) for i in peaks)
    core_angles = sorted(math.degrees(math.atan2(c["cy"], c["cx"])) % 360 for c in cores)
    for got, want in zip(peak_angles, core_angles, strict=True):
        diff = (got - want + 180) % 360 - 180
        assert abs(diff) < 3.0, f"z={z}: peak at {got:.1f}°, core drawn at {want:.1f}°"
    assert [c["label"] for c in cores] == ["L1", "L2", "L3"]


def test_the_surface_map_draws_the_cores_for_its_plane() -> None:
    z = 0.3
    p = HvacNonmagParams(mesh="standard", z_pos=z)
    shapes = hvac_nonmagnetic.compute(p)["plots"]["magnetic_surface"]["shapes"]
    cores = [s for s in shapes if s["type"] == "core"]
    angle = math.degrees(math.atan2(cores[0]["cy"], cores[0]["cx"])) % 360
    assert angle == pytest.approx(math.degrees(2 * math.pi / p.p_c * z) % 360, abs=1e-9)


# ── Exact values along a line ───────────────────────────────────────────

def test_hvac_line_values_are_the_map_values_at_mesh_nodes() -> None:
    """Along the theta = 0 spoke the line evaluator and the map agree exactly."""
    p = HvacNonmagParams(mesh="standard")
    plot = hvac_nonmagnetic.compute(p)["plots"]["magnetic_surface"]
    radii = np.asarray(plot["polar_mesh"]["r"])
    keep = radii <= 1.0  # inside the window along +x
    B_fn, E_fn, *_ = hvac_nonmagnetic.field_functions(p)
    columns = hvac_common.line_values(p, B_fn, E_fn, radii[keep], np.zeros(keep.sum()))
    got = {c["key"]: c for c in columns}["B"]
    assert got["unit"] == "µT"
    for value, want in zip(got["values"], np.asarray(plot["z"][0])[keep], strict=True):
        assert value == pytest.approx(want, rel=1e-12)


def test_dc_line_values_are_null_inside_conductors() -> None:
    p = DCBipoleParams(mesh="standard")
    xs = np.array([-0.06, 0.0005, 0.06, 0.5])
    columns = {c["key"]: c["values"] for c in dc_bipole.line_values(p, xs, np.zeros(4))}
    assert columns["B"][0] is None and columns["B"][2] is None
    assert columns["B"][3] > 0
    mu0_i = 4e-7 * math.pi * p.I_DC / (2 * math.pi) * 1e6
    want = mu0_i * abs(1 / (0.5 + 0.06) - 1 / (0.5 - 0.06))
    assert columns["B"][3] == pytest.approx(want, rel=1e-12)


def test_engine_line_values_rejects_bad_requests() -> None:
    snapshot = {"params": {}}
    with pytest.raises(run_engine.RunError, match="HVAC and DC"):
        run_engine.line_values("wmm-grid-map", snapshot, {}, 0, 0, 1, 0, 10)
    with pytest.raises(run_engine.RunError, match="zero length"):
        run_engine.line_values("dc-cross-section", snapshot, {}, 0.3, 0.3, 0.3, 0.3, 10)
    with pytest.raises(run_engine.RunError, match="Samples"):
        run_engine.line_values("dc-cross-section", snapshot, {}, 0, 0, 1, 0, 1)


# ── Peaks do not depend on the mesh ─────────────────────────────────────

@pytest.mark.parametrize("config", ["bipole", "monopole", "monopole_return"])
def test_dc_peak_is_on_a_conductor_surface_whatever_the_mesh(config: str) -> None:
    peaks = {
        m: dc_bipole.compute(DCBipoleParams(cable_config=config, mesh=m))["results"]["max_cable_uT"]
        for m in ("standard", "fine")
    }
    assert peaks["standard"] == pytest.approx(peaks["fine"], rel=1e-9)
    p = DCBipoleParams(cable_config=config)
    single = 4e-7 * math.pi * p.I_DC / (2 * math.pi * p.r_DC) * 1e6
    if config == "monopole":
        assert peaks["fine"] == pytest.approx(single, rel=1e-6)
    elif config == "bipole":
        # Touching cables, opposite currents: the fields add where they meet.
        assert peaks["fine"] == pytest.approx(2 * single, rel=1e-6)


# ── The window edge renders cleanly ─────────────────────────────────────

def test_maps_keep_one_node_of_margin_beyond_the_window() -> None:
    window = (-0.6, 0.6, -0.6, 1.4)
    m = mesh_mod.ac_mesh(0.1225, window, "standard")
    inside = mesh_mod.inside_window(m, window)
    drop = mesh_mod.beyond_window(m, window)
    assert not (inside & drop).any(), "a node inside the window must never be dropped"
    # Every kept node outside the window touches the window: a neighbour one
    # spoke or one ring away is inside it.
    margin = ~inside & ~drop
    near = (np.roll(inside, 1, 0) | np.roll(inside, -1, 0))
    near[:, 1:] |= inside[:, :-1] | near[:, :-1]
    near[:, :-1] |= inside[:, 1:] | near[:, 1:]
    assert margin.any() and not (margin & ~near).any()
    assert drop.any(), "nodes far beyond the window are still dropped"


def test_reported_extremes_ignore_the_margin() -> None:
    p = HvacNonmagParams(mesh="standard", x_min=-0.6, x_max=0.6, y_min=-0.6, y_max=0.6)
    out = hvac_nonmagnetic.compute(p)
    surface = out["plots"]["magnetic_surface"]
    m = mesh_mod.PolarMesh(0.0, 0.0, np.asarray(surface["polar_mesh"]["r"]),
                           np.deg2rad(np.asarray(surface["polar_mesh"]["theta"])), "standard")
    inside = mesh_mod.inside_window(m, (-0.6, 0.6, -0.6, 0.6))
    z = np.asarray([[np.nan if v is None else v for v in row] for row in surface["z"]], dtype=float)
    # The map's own minimum includes margin nodes further out; the result does not.
    assert out["results"]["min_bfield_uT"] == pytest.approx(np.nanmin(np.where(inside, z, np.nan)), rel=1e-4)
    assert np.nanmin(z) < out["results"]["min_bfield_uT"]


# ── The map reaches every conductor surface (no saw-tooth ring) ─────────

def _sample_polar(plot: dict, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """The frontend's sampler (lib/polar-mesh.ts samplePolar): bilinear in r, θ."""
    mesh = plot["polar_mesh"]
    cx, cy = mesh["center"]
    r = np.asarray(mesh["r"], dtype=float)
    nth = len(mesh["theta"])
    z = np.asarray([[np.nan if v is None else v for v in row] for row in plot["z"]], dtype=float)
    rr = np.hypot(x - cx, y - cy)
    i = np.clip(np.searchsorted(r, rr, side="right") - 1, 0, len(r) - 2)
    f = (np.degrees(np.arctan2(y - cy, x - cx)) % 360.0) / (360.0 / nth)
    j = np.floor(f).astype(int) % nth
    j1 = (j + 1) % nth
    tt = f - np.floor(f)
    tr = (rr - r[i]) / (r[i + 1] - r[i])
    inner = z[j, i] + (z[j, i + 1] - z[j, i]) * tr
    outer = z[j1, i] + (z[j1, i + 1] - z[j1, i]) * tr
    return inner + (outer - inner) * tt


@pytest.mark.parametrize("config", ["bipole", "monopole", "monopole_return"])
@pytest.mark.parametrize("preset", ["standard", "fine"])
def test_dc_maps_reach_every_conductor_surface(config: str, preset: str) -> None:
    p = DCBipoleParams(cable_config=config, mesh=preset)
    out = dc_bipole.compute(p)
    layout = p.layout()
    phi = np.linspace(0, 2 * np.pi, 2000, endpoint=False)
    for key in ("cable_field", "perturbation", "angle_perturbation"):
        plot = out["plots"][key]
        for x0, y0, _sign, radius in layout:
            x = x0 + radius * 1.002 * np.cos(phi)
            y = y0 + radius * 1.002 * np.sin(phi)
            # Skip points inside a neighbouring (touching) conductor.
            free = ~fa.dc_layout_mask(x, y, layout)
            values = _sample_polar(plot, x[free], y[free])
            assert np.isfinite(values).all(), (
                f"{config}/{preset}/{key}: {int((~np.isfinite(values)).sum())} empty points "
                f"just outside the conductor at ({x0}, {y0})"
            )
    # The colour range is still the true field outside the conductors.
    assert out["plots"]["cable_field"]["zmax"] == pytest.approx(
        np.nanmax(np.where(
            mesh_mod.inside_window(_mesh_of(out["plots"]["cable_field"]), (p.x_min, p.x_max, p.y_min, p.y_max))
            & ~fa.dc_layout_mask(*_mesh_of(out["plots"]["cable_field"]).xy(), layout),
            np.asarray([[np.nan if v is None else v for v in row] for row in out["plots"]["cable_field"]["z"]], dtype=float),
            np.nan,
        )), rel=1e-12)


def _mesh_of(plot: dict) -> mesh_mod.PolarMesh:
    m = plot["polar_mesh"]
    return mesh_mod.PolarMesh(m["center"][0], m["center"][1], np.asarray(m["r"], dtype=float),
                              np.deg2rad(np.asarray(m["theta"], dtype=float)), "")


def test_hvac_maps_reach_the_cable_surface() -> None:
    p = HvacNonmagParams(mesh="standard")
    out = hvac_nonmagnetic.compute(p)
    phi = np.linspace(0, 2 * np.pi, 3000, endpoint=False)
    for key in ("magnetic_surface", "electric_surface"):
        values = _sample_polar(out["plots"][key], p.r_AC * 1.0005 * np.cos(phi), p.r_AC * 1.0005 * np.sin(phi))
        assert np.isfinite(values).all(), key
