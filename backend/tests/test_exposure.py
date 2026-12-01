"""
Exposure around, along and above a cable.

The cross-sections report how far each field level reaches in any direction
(over one lay length for an AC cable), how wide a stretch of seabed is at or
above it, how high above the seabed it is still met, the scalar anomaly ΔF a
magnetometer reads, and (DC) the effect against the cable's heading. None of
it is new physics: every number is the existing field functions at more
points, or algebra on them. These tests hold each one against a direct
evaluation.
"""

from __future__ import annotations

import math

import numpy as np
import pytest

from api import dc_bipole, hvac_common, hvac_magnetic, hvac_nonmagnetic, run_engine
from api.cable_3d import section_values
from api.dc_bipole import DCBipoleParams
from api.hvac_magnetic import HvacMagParams
from api.hvac_nonmagnetic import HvacNonmagParams
from calculations import field_analysis as fa

# ── The generic helpers ─────────────────────────────────────────────────


def test_ring_max_finds_a_peak_between_spokes() -> None:
    """The best spoke is refined: a peak between two spokes is found, at its angle."""
    peak_at = 0.371  # rad, not on a 5° spoke

    def values(r, phi):
        return r * (2.0 + np.cos(3 * (phi - peak_at)))

    radii = np.array([0.5, 1.0, 2.0])
    peak, phi = fa.ring_max(values, radii, spokes=72)
    assert peak == pytest.approx(3.0 * radii, rel=1e-9)
    assert np.allclose(np.cos(3 * (phi - peak_at)), 1.0, atol=1e-9)


def test_ring_max_settles_equal_maxima_on_the_smallest_angle() -> None:
    """Three equal maxima a third of a turn apart, the later two nudged up by
    rounding: the direction is still the first, so it does not depend on the
    platform's floating point."""

    def values(r, phi):
        base = r * (2.0 + np.cos(3 * phi))
        nudge = np.where(np.abs(np.mod(phi, 2 * np.pi) - 4 * np.pi / 3) < 1e-6, 1e-13, 0.0)
        return base * (1.0 + nudge)

    peak, phi = fa.ring_max(values, np.array([1.0]), spokes=72)
    assert peak[0] == pytest.approx(3.0, rel=1e-12)
    assert phi[0] == pytest.approx(0.0, abs=1e-9)


def test_ring_max_skips_values_inside_a_conductor_and_keeps_spoke_zero() -> None:
    def values(r, phi):
        out = r * (1.0 + 0.0 * phi)
        return np.where(np.abs(phi - np.pi) < 0.5, np.nan, out)

    peak, phi = fa.ring_max(values, np.array([1.0]))
    assert peak[0] == 1.0
    # Every spoke ties: the first, phi = 0, is kept.
    assert phi[0] == 0.0

    empty, where = fa.ring_max(lambda r, p: np.full(np.broadcast(r, p).shape, np.nan), np.array([1.0]))
    assert np.isnan(empty[0]) and np.isnan(where[0])


def test_line_widths_on_a_known_profile() -> None:
    xs = np.linspace(-10.0, 10.0, 2001)
    tent = 10.0 - np.abs(xs)
    rows = fa.line_widths(xs, tent, [4.0, 20.0])
    assert rows[0]["state"] == "crossed"
    assert rows[0]["left_m"] == pytest.approx(-6.0, abs=1e-12)
    assert rows[0]["right_m"] == pytest.approx(6.0, abs=1e-12)
    assert rows[0]["width_m"] == pytest.approx(12.0, abs=1e-12)
    assert rows[1] == {"level": 20.0, "width_m": 0.0, "left_m": None, "right_m": None,
                       "state": "below"}

    # Two humps: the width is the sum, the crossings the outermost.
    humps = np.maximum(5.0 - np.abs(np.abs(xs) - 5.0), 0.0)
    two = fa.line_widths(xs, humps, [3.0])[0]
    assert two["width_m"] == pytest.approx(8.0, abs=1e-9)
    assert (two["left_m"], two["right_m"]) == (pytest.approx(-7.0), pytest.approx(7.0))

    # Still above at one end: that side and the width are unknown.
    ramp = fa.line_widths(xs, xs, [0.0])[0]
    assert ramp["state"] == "beyond"
    assert ramp["width_m"] is None and ramp["right_m"] is None
    assert ramp["left_m"] == pytest.approx(0.0, abs=1e-12)


def test_resampling_a_crossing_tightens_it() -> None:
    xs = np.linspace(0.0, 10.0, 6)  # coarse: 2 m steps
    fn = np.exp
    level = math.exp(3.3)
    linear = fa.line_widths(xs, fn(xs), [level])[0]["left_m"]
    refined = fa.line_widths(xs, fn(xs), [level], fn=fn)[0]["left_m"]
    assert abs(linear - 3.3) > 0.1
    assert refined == pytest.approx(3.3, abs=2e-3)


def test_last_at_or_above_states() -> None:
    heights = np.linspace(0.0, 10.0, 101)
    falling = 100.0 * np.exp(-heights)
    rows = fa.last_at_or_above(heights, falling, [1000.0, 10.0, 1e-9])
    assert rows[0] == {"level": 1000.0, "height_m": None, "state": "below"}
    assert rows[1]["state"] == "crossed"
    assert rows[1]["height_m"] == pytest.approx(math.log(10.0), rel=1e-2)
    refined = fa.last_at_or_above(heights, falling, [10.0], fn=lambda h: 100.0 * np.exp(-h))
    assert refined[0]["height_m"] == pytest.approx(math.log(10.0), rel=1e-5)
    assert rows[2] == {"level": 1e-9, "height_m": None, "state": "above"}


# ── HVAC: one lay length ────────────────────────────────────────────────

def _models():
    return [
        (HvacNonmagParams, hvac_nonmagnetic),
        (HvacMagParams, hvac_magnetic),
    ]


@pytest.mark.parametrize("model,module", _models())
def test_the_lay_length_max_is_the_max_over_z_planes(model, module) -> None:
    """Every term carries n(phi0 - phi + Omega z): the max over one lay length
    at a point is the max round its ring at any one plane."""
    p = model(mesh="standard")
    B_fn, E_fn, B_rphi, E_rphi = module.field_functions(p)
    own = hvac_common.phase_currents(p, p.I_AC)
    z0 = p.p_c / 2
    xs = np.array([0.0, 0.31, -0.8, 1.6])
    d = 0.9
    radii = np.hypot(xs, d)
    z = np.linspace(0.0, p.p_c, 1440, endpoint=False)
    for fn, fn_rphi in ((B_fn, B_rphi), (E_fn, E_rphi)):
        lay, _ = hvac_common.lay_length_max(fn_rphi, radii, z0, own, p.r_AC)
        for x, want_upper in zip(xs, lay, strict=True):
            brute = np.abs(fn(np.full_like(z, x), np.full_like(z, d), z, own)[3]).max()
            # The z sampling can only miss a little of the peak; the ring
            # search finds it.
            assert want_upper >= brute * (1 - 1e-12)
            assert want_upper <= brute * (1 + 1e-4)


@pytest.mark.parametrize("model,module", _models())
def test_seabed_widths_match_a_direct_evaluation(model, module) -> None:
    p = model(mesh="standard", buried=True, burial_depth=0.8, levels_uT="1, 10",
              levels_uVm="5, 50")
    out = module.compute(p)
    B_fn, E_fn, B_rphi, E_rphi = module.field_functions(p)
    own = hvac_common.phase_currents(p, p.I_AC)
    z = np.linspace(0.0, p.p_c, 720, endpoint=False)
    exposure = out["results"]["seabed_exposure"]
    assert exposure["seabed_y_m"] == 0.8 and exposure["surface_laid"] is False
    groups = {g["key"]: g for g in exposure["groups"]}
    assert set(groups) == {"B", "E"}
    assert out["results"]["seabed_width_uVm"] == {
        fa.level_key(row["level"]): row["width_m"] for row in groups["E"]["rows"]}

    dense = np.linspace(-6.0, 6.0, 6001)
    for key, fn, fn_rphi in (("B", B_fn, B_rphi), ("E", E_fn, E_rphi)):
        lay, _ = hvac_common.lay_length_max(fn_rphi, np.hypot(dense, 0.8), p.p_c / 2, own,
                                            p.r_AC, 1e6)
        for row in groups[key]["rows"]:
            assert row["state"] == "crossed"
            # The crossings sit on the level, checked by brute force over z...
            for x in (row["left_m"], row["right_m"]):
                brute = np.abs(fn(np.full_like(z, x), np.full_like(z, 0.8), z, own)[3]).max() * 1e6
                assert brute == pytest.approx(row["level"], rel=1e-4)
            # ...and the width is the length of a dense line at or above it.
            measured = np.count_nonzero(lay >= row["level"]) * (dense[1] - dense[0])
            assert row["width_m"] == pytest.approx(measured, abs=2 * (dense[1] - dense[0]))
            # The pattern turns with z, so the exposure is symmetric.
            assert row["left_m"] == pytest.approx(-row["right_m"], rel=1e-9)
        peak = groups[key]["peak"]
        brute_peak = np.abs(fn(np.zeros_like(z), np.full_like(z, 0.8), z, own)[3]).max() * 1e6
        assert peak == pytest.approx(brute_peak, rel=1e-4)
        assert groups[key]["peak_x_m"] == 0.0


def test_the_seabed_plots_carry_the_envelope_and_the_level_lines() -> None:
    p = HvacNonmagParams(mesh="standard", buried=True, burial_depth=1.0, levels_uT="1, 10",
                         levels_uVm="5")
    plots = hvac_nonmagnetic.compute(p)["plots"]
    b = plots["seabed_profile"]
    envelope = b["series"][-1]
    assert envelope["label"] == "Max over one lay length"
    plane = b["series"][0]
    assert all(e >= v * (1 - 1e-12) for e, v in zip(envelope["y"], plane["y"], strict=True))
    assert b["shapes"] == [{"type": "hline", "y": 1.0, "label": "1 µT"},
                           {"type": "hline", "y": 10.0, "label": "10 µT"}]
    e = plots["seabed_profile_e"]
    assert e["shapes"] == [{"type": "hline", "y": pytest.approx(5e-6), "label": "5 µV/m"}]


@pytest.mark.parametrize("model,module", _models())
@pytest.mark.parametrize("z_pos", [None, 0.3, 1.9])
def test_the_worst_case_reach_is_never_shorter_than_the_one_sided_one(model, module, z_pos) -> None:
    out = module.compute(model(mesh="standard", z_pos=z_pos, levels_uT="0.5, 1, 10, 100"))
    results = out["results"]
    one_sided = results["distance_to_level_uT"]
    worst = results["worst_distance_to_level_uT"]
    assert sorted(worst) == sorted(one_sided)
    for level, distance in one_sided.items():
        if distance is None:
            assert worst[level] is None or worst[level] >= results["r_max_m"]
        else:
            assert worst[level] >= distance
        direction = results["worst_direction_to_level_uT"][level]
        assert direction is None or 0.0 <= direction < 360.0
    # At a plane where phi = 0 is not the worst direction, it reaches further.
    if z_pos == 0.3:
        assert any(worst[k] > one_sided[k] * 1.001 for k in one_sided)


def test_the_worst_case_reach_sits_on_the_level_in_its_direction() -> None:
    p = HvacNonmagParams(mesh="standard", z_pos=0.3, levels_uT="10")
    results = hvac_nonmagnetic.compute(p)["results"]
    reach = results["worst_distance_to_level_uT"]["10.0"]
    phi = math.radians(results["worst_direction_to_level_uT"]["10.0"])
    B_fn, *_ = hvac_nonmagnetic.field_functions(p)
    own = hvac_common.phase_currents(p, p.I_AC)
    at = np.array([reach])
    value = np.abs(B_fn(at * math.cos(phi), at * math.sin(phi), np.array([0.3]), own)[3])[0] * 1e6
    assert value == pytest.approx(10.0, rel=2e-3)


@pytest.mark.parametrize("buried", [False, True])
def test_the_field_above_the_cable_matches_a_direct_evaluation(buried: bool) -> None:
    p = HvacNonmagParams(mesh="standard", buried=buried, burial_depth=0.7, water_depth=4.0,
                         levels_uT="1, 10", levels_uVm="5")
    out = hvac_nonmagnetic.compute(p)
    B_fn, E_fn, *_ = hvac_nonmagnetic.field_functions(p)
    own = hvac_common.phase_currents(p, p.I_AC)
    column = out["results"]["water_column"]
    seabed = 0.7 if buried else -p.r_AC
    assert column["seabed_y_m"] == seabed
    assert column["height_m"] == 4.0 and column["to_surface"] is True
    assert out["results"]["water_depth_m"] == 4.0
    z = np.linspace(0.0, p.p_c, 720, endpoint=False)

    def brute(fn, h):
        y = seabed + h
        return np.abs(fn(np.zeros_like(z), np.full_like(z, y), z, own)[3]).max() * 1e6

    groups = {g["key"]: g for g in column["groups"]}
    for key, fn in (("B", B_fn), ("E", E_fn)):
        group = groups[key]
        assert group["at_1m"] == pytest.approx(brute(fn, 1.0), rel=1e-4)
        assert group["at_surface"] == pytest.approx(brute(fn, 4.0), rel=1e-4)
        for row in group["rows"]:
            assert row["state"] == "crossed"
            assert brute(fn, row["height_m"]) == pytest.approx(row["level"], rel=1e-4)
    plot = out["plots"]["field_above"]
    assert plot["xlabel"] == "Height above the seabed (m)"
    assert plot["series"][0]["x"][0] == 0.0 and plot["series"][0]["x"][-1] == 4.0
    assert {s["y"] for s in plot["shapes"]} == {1.0, 10.0}
    if not buried:
        # Straight up from the cable's base the line runs through the cable.
        assert plot["series"][0]["y"][1] is None


def test_without_a_water_depth_the_column_runs_to_r_max() -> None:
    out = hvac_nonmagnetic.compute(HvacNonmagParams(mesh="standard", r_max=4.0))
    column = out["results"]["water_column"]
    assert column["to_surface"] is False
    assert column["height_m"] == pytest.approx(4.0 + HvacNonmagParams().r_AC)
    assert all(g["at_surface"] is None for g in column["groups"])
    assert "water_depth_m" not in out["results"]


def test_a_water_depth_that_leaves_the_cable_dry_is_refused() -> None:
    out = hvac_nonmagnetic.compute(HvacNonmagParams(mesh="standard", water_depth=0.2))
    assert out["status"] == "error"
    assert "Water depth" in out["message"]
    dc = dc_bipole.compute(DCBipoleParams(mesh="standard", water_depth=0.1))
    assert dc["status"] == "error"


# ── DC ──────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("config", ["bipole", "monopole", "monopole_return"])
def test_dc_worst_case_reach_is_never_shorter_than_the_one_sided_one(config: str) -> None:
    results = dc_bipole.compute(DCBipoleParams(mesh="standard", cable_config=config))["results"]
    for level, distance in results["distance_to_level_uT"].items():
        worst = results["worst_distance_to_level_uT"][level]
        if distance is None:
            assert worst is None or worst >= results["r_max_m"]
        else:
            assert worst >= distance


def test_a_monopole_reaches_every_level_at_its_line_current_radius() -> None:
    p = DCBipoleParams(mesh="standard", cable_config="monopole", levels_uT="1, 10, 100")
    results = dc_bipole.compute(p)["results"]
    k_uT = 4e-7 * math.pi * p.I_DC / (2 * math.pi) * 1e6
    # Its field is the same in every direction, so the radial profile's own
    # figure (read linearly between its samples) stands for the worst case.
    for level, reach in results["worst_distance_to_level_uT"].items():
        assert reach == pytest.approx(k_uT / float(level), rel=2e-3)
        profile = results["distance_to_level_uT"][level]
        assert profile is None or reach >= profile


@pytest.mark.parametrize("config", ["bipole", "monopole_return"])
def test_dc_seabed_widths_match_a_direct_evaluation(config: str) -> None:
    p = DCBipoleParams(mesh="standard", cable_config=config, buried=True, burial_depth=0.9,
                       levels_uT="1, 10", angle_threshold=2.0, anomaly_levels_nT="50, 500")
    out = dc_bipole.compute(p)
    layout = p.layout()
    conductors = [c[:3] for c in layout]
    k = 4e-7 * math.pi * p.I_DC / (2 * math.pi)
    earth = np.array([p.B_earth_X, p.B_earth_Y, p.B_earth_Z])

    dense = np.linspace(-80.0, 80.0, 160001)
    ys = np.full_like(dense, 0.9)
    bx, by, _ = fa.dc_line_field(dense, ys, conductors, k)
    exact = section_values(layout, p.I_DC, p.cable_angle, p.cable_slope, earth, dense, ys)
    quantity = {
        "B": np.hypot(bx, by) * 1e6,
        "angle": exact["angle"],
        "anomaly": np.abs(fa.scalar_anomaly(*_cable_frame_field(p, bx, by))) * 1e9,
    }
    groups = {g["key"]: g for g in out["results"]["seabed_exposure"]["groups"]}
    assert groups["angle"]["rows"][0]["level"] == 2.0
    step = dense[1] - dense[0]
    for key, values in quantity.items():
        assert groups[key]["peak"] == pytest.approx(values.max(), rel=1e-3)
        for row in groups[key]["rows"]:
            assert row["state"] == "crossed"
            measured = np.count_nonzero(values >= row["level"]) * step
            # |ΔF| passes through zero near the cable, where a dip below the
            # level a few millimetres wide can fall between the search's samples.
            assert row["width_m"] == pytest.approx(measured, rel=1e-3, abs=3 * step)
            for x in (row["left_m"], row["right_m"]):
                bxx, byy, _ = fa.dc_line_field(np.array([x]), np.array([0.9]), conductors, k)
                if key == "B":
                    got = np.hypot(bxx, byy)[0] * 1e6
                elif key == "angle":
                    got = section_values(layout, p.I_DC, p.cable_angle, p.cable_slope, earth,
                                         np.array([x]), np.array([0.9]))["angle"][0]
                else:
                    got = abs(fa.scalar_anomaly(*_cable_frame_field(p, bxx, byy))[0]) * 1e9
                assert got == pytest.approx(row["level"], rel=1e-5)
    # The flat level -> width maps a batch charts.
    results = out["results"]
    assert results["seabed_width_uT"] == {
        fa.level_key(row["level"]): row["width_m"] for row in groups["B"]["rows"]}
    assert results["seabed_width_nT"] == {
        fa.level_key(row["level"]): row["width_m"] for row in groups["anomaly"]["rows"]}
    assert results["seabed_angle_width_m"] == groups["angle"]["rows"][0]["width_m"]
    plots = out["plots"]
    assert plots["seabed_profile"]["shapes"][0] == {"type": "hline", "y": 1.0, "label": "1 µT"}
    assert plots["seabed_angle_profile"]["shapes"] == [{"type": "hline", "y": 2.0, "label": "2°"}]


def _cable_frame_field(p: DCBipoleParams, bx, by):
    """(bx, by, e_x, e_y, e_z, |e|) with the Earth's field in the cable frame, in T."""
    x_hat, y_hat, z_hat = fa.cable_frame(p.cable_angle, p.cable_slope)
    earth = np.array([p.B_earth_X, p.B_earth_Y, p.B_earth_Z]) * 1e-9
    return bx, by, x_hat @ earth, y_hat @ earth, z_hat @ earth, float(np.linalg.norm(earth))


@pytest.mark.parametrize("buried", [False, True])
def test_dc_field_above_the_cable_matches_the_route_formulas(buried: bool) -> None:
    """The column is the route profile's section_values at the same points."""
    p = DCBipoleParams(mesh="standard", cable_config="monopole_return", buried=buried,
                       burial_depth=1.2, water_depth=25.0, cable_angle=40.0, cable_slope=3.0,
                       levels_uT="1, 10")
    out = dc_bipole.compute(p)
    column = out["results"]["water_column"]
    layout = p.layout()
    seabed = 1.2 if buried else min(cy - r for _x, cy, _s, r in layout)
    assert column["seabed_y_m"] == pytest.approx(seabed)
    earth = np.array([p.B_earth_X, p.B_earth_Y, p.B_earth_Z])
    heights = np.asarray(out["plots"]["field_above"]["series"][0]["x"])
    exact = section_values(layout, p.I_DC, p.cable_angle, p.cable_slope, earth,
                           np.zeros_like(heights), seabed + heights)
    ok = np.isfinite(exact["cable_nT"])

    def series(plot, i=0):
        return np.array([np.nan if v is None else v for v in out["plots"][plot]["series"][i]["y"]])

    assert np.allclose(series("field_above")[ok], exact["cable_nT"][ok] / 1e3, rtol=1e-9, atol=0)
    assert np.allclose(series("field_above_angle", 0)[ok], exact["angle"][ok], rtol=1e-9, atol=1e-9)
    assert np.allclose(series("field_above_angle", 1)[ok], exact["deviation"][ok], rtol=1e-9, atol=1e-9)
    groups = {g["key"]: g for g in column["groups"]}
    at_surface = section_values(layout, p.I_DC, p.cable_angle, p.cable_slope, earth,
                                np.array([0.0]), np.array([seabed + 25.0]))
    assert groups["deviation"]["at_surface"] == pytest.approx(at_surface["deviation"][0], rel=1e-9)
    assert groups["angle"]["at_surface"] == pytest.approx(at_surface["angle"][0], rel=1e-9)
    assert groups["B"]["at_surface"] == pytest.approx(at_surface["cable_nT"][0] / 1e3, rel=1e-9)


def test_the_compass_deviation_helper_is_the_route_formula() -> None:
    earth = np.array([18000.0, -3000.0, 45000.0])
    layout = fa.dc_layout("monopole", 0.05)
    xs = np.array([-3.0, 0.0, 0.5, 4.0])
    ys = np.array([2.0, 5.0, 1.0, 0.3])
    for heading, slope in ((0.0, 0.0), (75.0, -4.0), (231.0, 10.0)):
        exact = section_values(layout, 1500.0, heading, slope, earth, xs, ys)
        k = 4e-7 * math.pi * 1500.0 / (2 * math.pi)
        bx, by, _ = fa.dc_line_field(xs, ys, [c[:3] for c in layout], k)
        x_hat, y_hat, z_hat = fa.cable_frame(heading, slope)
        b = earth * 1e-9
        got = fa.compass_deviation(b, x_hat, y_hat, bx, by)
        assert np.allclose(got, exact["deviation"], rtol=1e-9, atol=1e-12)
        angle = fa.direction_change(bx, by, x_hat @ b, y_hat @ b, z_hat @ b, np.linalg.norm(b))
        assert np.allclose(angle, exact["angle"], rtol=1e-9, atol=1e-9)


# ── The scalar anomaly ──────────────────────────────────────────────────

def test_scalar_anomaly_is_the_difference_of_the_magnitudes() -> None:
    rng = np.random.default_rng(7)
    bx, by = rng.normal(0, 5e-6, 50), rng.normal(0, 5e-6, 50)
    e = (12e-6, -4e-6, 47e-6)
    e_norm = math.sqrt(sum(v * v for v in e))
    direct = np.sqrt((bx + e[0]) ** 2 + (by + e[1]) ** 2 + e[2] ** 2) - e_norm
    assert np.allclose(fa.scalar_anomaly(bx, by, *e, e_norm), direct, rtol=1e-9, atol=1e-21)


def test_monopole_scalar_anomaly_signs_and_symmetry() -> None:
    """A monopole's field circles it; ΔF follows its component along the Earth's field."""
    # The Earth's field straight along the cable: the cable's field is at right
    # angles to it everywhere, so ΔF = sqrt(|e|² + |b|²) − |e| > 0 and depends
    # on the distance from the conductor only.
    p = DCBipoleParams(mesh="standard", cable_config="monopole", cable_angle=0.0, cable_slope=0.0,
                       B_earth_X=50000.0, B_earth_Y=0.0, B_earth_Z=0.0)
    plot = dc_bipole.compute(p)["plots"]["scalar_anomaly"]
    z = np.array([[np.nan if v is None else v for v in row] for row in plot["z"]])
    ring = z[:, int(np.searchsorted(plot["polar_mesh"]["r"], 0.5))]
    assert np.isfinite(ring).all() and (ring > 0).all()
    assert np.allclose(ring, ring[0], rtol=1e-9)
    assert plot["zmid"] == 0.0 and plot["colorscale"] == "RdBu_r"
    assert plot["zmin"] == -plot["zmax"]

    # The Earth's field across the cable (north, which is +x for a cable
    # heading west): 20 m over the cable its field points along -x, against
    # the Earth's, so ΔF is minus the cable's field there and plus it 20 m
    # below — exactly, the two fields being in line.
    p = DCBipoleParams(mesh="standard", cable_config="monopole", cable_angle=270.0,
                       cable_slope=0.0, B_earth_X=30000.0, B_earth_Y=0.0, B_earth_Z=0.0)
    columns = {c["key"]: c["values"] for c in dc_bipole.line_values(
        p, np.array([0.0, 0.0, 0.0]), np.array([20.0, -20.0, 40.0]))}
    above, below, further = columns["dF"]
    b = 4e-7 * math.pi * p.I_DC / (2 * math.pi * 20.0) * 1e9  # nT at 20 m
    assert above == pytest.approx(-b, rel=1e-9)
    assert below == pytest.approx(b, rel=1e-9)
    assert further == pytest.approx(-b / 2, rel=1e-9)


def test_the_anomaly_gradient_matches_finite_differences() -> None:
    layout = fa.dc_layout("bipole", 0.06, 0.3)
    conductors = [c[:3] for c in layout]
    k = 2e-4
    e = (9e-6, 2e-6, -50e-6)
    e_norm = math.sqrt(sum(v * v for v in e))
    xs = np.array([0.7, -1.3, 0.05, 2.5])
    ys = np.array([0.4, 1.1, -0.9, -2.0])
    h = 1e-6

    def dF(x, y):
        bx, by, _ = fa.dc_line_field(x, y, conductors, k)
        return fa.scalar_anomaly(bx, by, *e, e_norm)

    gx = (dF(xs + h, ys) - dF(xs - h, ys)) / (2 * h)
    gy = (dF(xs, ys + h) - dF(xs, ys - h)) / (2 * h)
    bx, by, _ = fa.dc_line_field(xs, ys, conductors, k)
    gxx, gxy = fa.dc_line_field_gradient(xs, ys, conductors, k)
    got = fa.scalar_anomaly_gradient(bx, by, gxx, gxy, *e)
    assert np.allclose(got, np.hypot(gx, gy), rtol=1e-6)

    # dBx/dx and dBx/dy themselves.
    bxp, _, _ = fa.dc_line_field(xs + h, ys, conductors, k)
    bxm, _, _ = fa.dc_line_field(xs - h, ys, conductors, k)
    assert np.allclose(gxx, (bxp - bxm) / (2 * h), rtol=1e-6)
    bxp, _, _ = fa.dc_line_field(xs, ys + h, conductors, k)
    bxm, _, _ = fa.dc_line_field(xs, ys - h, conductors, k)
    assert np.allclose(gxy, (bxp - bxm) / (2 * h), rtol=1e-6)


def test_the_anomaly_extremes_include_the_conductor_surfaces() -> None:
    results = {
        mesh: dc_bipole.compute(DCBipoleParams(mesh=mesh))["results"]
        for mesh in ("standard", "fine")
    }
    assert results["standard"]["max_scalar_anomaly_nT"] == pytest.approx(
        results["fine"]["max_scalar_anomaly_nT"], rel=1e-9)
    assert results["standard"]["min_scalar_anomaly_nT"] < 0 < results["standard"]["max_scalar_anomaly_nT"]


def test_the_line_export_carries_the_scalar_anomaly() -> None:
    p = DCBipoleParams(cable_angle=33.0, cable_slope=2.0)
    xs = np.array([0.05, 0.0, 0.5, 2.0])
    ys = np.array([0.01, 1.0, -0.4, 3.0])
    columns = {c["key"]: c for c in dc_bipole.line_values(p, xs, ys)}
    assert columns["dF"]["unit"] == "nT"
    total = np.array([np.nan if v is None else v for v in columns["B_total"]["values"]])
    earth = math.sqrt(p.B_earth_X**2 + p.B_earth_Y**2 + p.B_earth_Z**2)
    values = columns["dF"]["values"]
    assert values[0] is None  # inside the +x conductor
    for got, t in zip(values[1:], total[1:], strict=True):
        assert got == pytest.approx(t - earth, rel=1e-6, abs=1e-9)


# ── The heading rose ────────────────────────────────────────────────────

def test_the_heading_rose_has_every_bearing_and_marks_the_cable() -> None:
    p = DCBipoleParams(mesh="standard", buried=True, burial_depth=1.0, water_depth=40.0,
                       cable_angle=30.0)
    out = dc_bipole.compute(p)
    rose = out["plots"]["heading_rose"]
    assert rose["type"] == "polar"
    series = rose["polarSeries"]
    assert [len(s["theta"]) for s in series] == [72, 72, 2]
    # Drawn as a compass: bearing b at the polar angle 90° - b, north up.
    assert rose["angle_axis"] == "bearing"
    assert rose["x"] == [5.0 * i for i in range(72)]
    assert series[0]["theta"] == [(90.0 - 5.0 * i) % 360.0 for i in range(72)]
    assert series[2]["theta"] == [60.0, 60.0] and series[2]["label"] == "This cable's heading"
    results = out["results"]
    groups = {g["key"]: g for g in results["seabed_exposure"]["groups"]}
    # The rose at the cable's own bearing is the seabed's largest direction change.
    assert series[0]["r"][6] == pytest.approx(groups["angle"]["peak"], rel=1e-9)
    assert results["rose_angle_worst_deg"] == pytest.approx(max(series[0]["r"]))
    assert results["rose_angle_best_deg"] == pytest.approx(min(series[0]["r"]))
    assert results["rose_deviation_worst_deg"] == pytest.approx(max(series[1]["r"]))

    # A weak field at the surface turns a compass most when the cable lies
    # along the horizontal field (its own field is then across it).
    declination = math.degrees(math.atan2(p.B_earth_Y, p.B_earth_X))
    worst = results["rose_deviation_worst_heading_deg"]
    off = min(abs((worst - declination + 90.0) % 180.0 - 90.0), 90.0)
    assert off <= 5.0
    assert results["rose_deviation_worst_deg"] < 1.0


def test_without_a_water_depth_the_rose_has_no_deviation() -> None:
    out = dc_bipole.compute(DCBipoleParams(mesh="standard"))
    series = out["plots"]["heading_rose"]["polarSeries"]
    assert len(series) == 2
    assert "rose_deviation_worst_deg" not in out["results"]
    assert {g["key"] for g in out["results"]["water_column"]["groups"]} == {"B", "angle", "anomaly"}


# ── Options through the run engine ──────────────────────────────────────

_DC_FILE = {
    "cable_config": "bipole", "r_DC": "0.06", "cable_angle": "15", "cable_slope": "0",
    "I_DC": "1000", "B_earth_X": "9578", "B_earth_Y": "2588", "B_earth_Z": "53601",
}


def test_the_new_options_reach_the_models() -> None:
    kind, model = run_engine.build_cross_section_model(
        "dc-cross-section", {"params": _DC_FILE},
        {"water_depth": "30", "angle_threshold": 2.5, "anomaly_levels_nT": "1, 5"})
    assert kind == "dc"
    assert (model.water_depth, model.angle_threshold, model.anomaly_levels_nT) == (30.0, 2.5, "1, 5")

    _kind, blank = run_engine.build_cross_section_model(
        "dc-cross-section", {"params": _DC_FILE}, {"water_depth": "", "anomaly_levels_nT": ""})
    assert blank.water_depth is None and blank.anomaly_levels_nT is None

    with pytest.raises(run_engine.RunError, match="Water [Dd]epth"):
        run_engine.build_cross_section_model("dc-cross-section", {"params": _DC_FILE},
                                             {"water_depth": "-3"})
    with pytest.raises(run_engine.RunError, match="Direction-change threshold"):
        run_engine.build_cross_section_model("dc-cross-section", {"params": _DC_FILE},
                                             {"angle_threshold": 200})
