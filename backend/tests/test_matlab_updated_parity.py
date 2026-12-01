"""
Parity with ``MATLAB_Updated/``.

Every production field function is evaluated at the same random field points
as the independent line-by-line transliteration in ``matlab_updated_ref.py``
and must agree to 1e-9 relative. The reference shares no code with
``calculations/``, so a mistake in the port cannot be mirrored in it.

The points cover a full lay length in z and every bearing, from just outside
the cable to 2.5 m, for the default cable of ``main_code_field_plots.m`` (with
the lay length in metres — see docs/models.md on the 2750 typo) and for a
deliberately different geometry, current and 60 Hz.
"""

from __future__ import annotations

import numpy as np
import pytest

from calculations import armour as A
from calculations import fields as F

from . import matlab_updated_ref as ref

REL = 1e-9

DEFAULT = dict(
    p_c=2.75, R_h=0.060391, r_AC=0.1225, d_s=0.0958, R_s=2398.15e-7, f=50.0,
    I_AC=1134.8, N_calc=10, s=0.0892,
    N=110, d_f=0.0056, d_A=0.2056, p_A=3.084, lay_factor=-1.0,
    mu_r=100 - 50j, sigma=4.03e6,
)
OTHER = dict(
    DEFAULT, p_c=3.4596, R_h=(np.sqrt(3) / 3) * 0.0892, r_AC=0.1065331553,
    I_AC=655.0, f=60.0, N=96, d_f=0.005, d_A=0.19, p_A=2.6, lay_factor=1.0,
    mu_r=300 - 120j,
)
CASES = {"main_code defaults": DEFAULT, "other cable, 60 Hz, counterlay": OTHER}


def _points(c, n=60, seed=7):
    rng = np.random.default_rng(seed)
    ang = rng.uniform(0, 2 * np.pi, n)
    rad = rng.uniform(c["r_AC"] * 1.001, 2.5, n)
    z = rng.uniform(0, c["p_c"], n)
    return rad * np.cos(ang), rad * np.sin(ang), z


def _currents(c, sheath):
    return [sheath * c["I_AC"] * np.exp(1j * k) for k in (0, 2 * np.pi / 3, 4 * np.pi / 3)]


def _assert_close(actual, expected, what):
    actual = np.asarray(actual)
    expected = np.asarray(expected)
    scale = np.maximum(np.abs(expected), 1e-300)
    worst = float(np.max(np.abs(actual - expected) / scale))
    assert worst < REL, f"{what}: worst relative difference {worst:.3e}"


PHI0 = (0.0, 2 * np.pi / 3, 4 * np.pi / 3)


@pytest.mark.parametrize("name", list(CASES))
def test_sheath_factor_is_complex_and_matches(name):
    c = CASES[name]
    got = A.sheath_reduction_factor(c["R_s"], c["d_s"], c["s"], c["f"])
    want = ref.sheath_reduction_factor(c["R_s"], c["d_s"], c["s"], c["f"])
    assert isinstance(got, complex)
    assert got == pytest.approx(want, rel=1e-14)


@pytest.mark.parametrize("name", list(CASES))
def test_equivalent_thickness_matches(name):
    c = CASES[name]
    got = A.equivalent_armour_thickness(c["N"], c["d_f"], c["d_A"], c["p_A"])
    assert got == pytest.approx(ref.equivalent_thickness(c["N"], c["d_f"], c["d_A"], c["p_A"]), rel=1e-14)


def test_equivalent_thickness_default_is_489_mm():
    t = A.equivalent_armour_thickness(110, 0.0056, 0.2056, 3.084)
    assert t == pytest.approx(4.8915e-3, rel=1e-4)


@pytest.mark.parametrize("name", list(CASES))
@pytest.mark.parametrize("n", range(1, 11))
def test_armour_reduction_factor_matches(name, n):
    c = CASES[name]
    Omega = 2 * np.pi / c["p_c"]
    t = ref.equivalent_thickness(c["N"], c["d_f"], c["d_A"], c["p_A"])
    args = (c["N"], c["d_f"], c["d_A"], c["p_A"], c["p_c"], t, c["lay_factor"], c["f"], c["mu_r"], c["sigma"])
    got = A.armour_reduction_factor_n(*args, F.mu0, n, Omega)
    want = ref.armour_reduction_factor_n(*args, ref.MU0, n, Omega)
    assert got == pytest.approx(want, rel=REL)


@pytest.mark.parametrize("name", list(CASES))
def test_nonmagnetic_B_matches(name):
    c = CASES[name]
    Omega = 2 * np.pi / c["p_c"]
    I = _currents(c, ref.sheath_reduction_factor(c["R_s"], c["d_s"], c["s"], c["f"]))
    x, y, z = _points(c)
    got = F.B_three_helices(x, y, z, c["R_h"], Omega, *PHI0, *I, c["N_calc"])
    want = ref.B_three_helices(x, y, z, c["R_h"], Omega, *PHI0, *I, c["N_calc"])
    for k, label in enumerate(("Br", "Bphi", "Bz", "|B|")):
        _assert_close(got[k], want[k], f"non-magnetic {label}")


@pytest.mark.parametrize("name", list(CASES))
def test_nonmagnetic_E_matches_including_scalar_potential(name):
    c = CASES[name]
    Omega = 2 * np.pi / c["p_c"]
    I = _currents(c, ref.sheath_reduction_factor(c["R_s"], c["d_s"], c["s"], c["f"]))
    x, y, z = _points(c)
    got = F.E_three_helices_nonmag(x, y, z, c["R_h"], Omega, *PHI0, *I, c["N_calc"], c["f"], c["r_AC"])
    want = ref.E_three_helices_nonmag(x, y, z, c["R_h"], Omega, *PHI0, *I, c["N_calc"], c["f"], c["r_AC"])
    for k, label in enumerate(("Er", "Ephi", "Ez", "|E|")):
        _assert_close(got[k], want[k], f"non-magnetic {label}")


def _armour_args(c):
    t = ref.equivalent_thickness(c["N"], c["d_f"], c["d_A"], c["p_A"])
    return (c["N"], c["d_f"], c["d_A"], c["p_A"], c["p_c"], t, c["lay_factor"], c["f"], c["mu_r"], c["sigma"])


@pytest.mark.parametrize("name", list(CASES))
def test_armoured_B_matches(name):
    c = CASES[name]
    Omega = 2 * np.pi / c["p_c"]
    I = _currents(c, ref.sheath_reduction_factor(c["R_s"], c["d_s"], c["s"], c["f"]))
    x, y, z = _points(c)
    got = F.B_three_helices_armour(x, y, z, c["R_h"], Omega, *PHI0, *I, c["N_calc"], *_armour_args(c))
    want = ref.B_three_helices_armour(x, y, z, c["R_h"], Omega, *PHI0, *I, c["N_calc"], *_armour_args(c))
    for k, label in enumerate(("Br", "Bphi", "Bz", "|B|")):
        _assert_close(got[k], want[k], f"armoured {label}")


@pytest.mark.parametrize("name", list(CASES))
def test_armoured_E_matches(name):
    c = CASES[name]
    Omega = 2 * np.pi / c["p_c"]
    I = _currents(c, ref.sheath_reduction_factor(c["R_s"], c["d_s"], c["s"], c["f"]))
    x, y, z = _points(c)
    got = F.E_three_helices_armour(x, y, z, c["R_h"], Omega, *PHI0, *I, c["N_calc"], *_armour_args(c), c["r_AC"])
    want = ref.E_three_helices_armour(x, y, z, c["R_h"], Omega, *PHI0, *I, c["N_calc"], *_armour_args(c), c["r_AC"])
    for k, label in enumerate(("Er", "Ephi", "Ez", "|E|")):
        _assert_close(got[k], want[k], f"armoured {label}")


def test_lay_factor_sign_is_plus_in_both_updated_sources():
    """
    An earlier MATLAB set had two armour functions that disagreed on the sign
    of the lay_factor term. In MATLAB_Updated,
    armour_reduction_factor_n.m and sheath_armour_reduction_factor.m both
    write ``beta_a = atan(pi*d_A/p_A) + lay_factor*atan(pi*d_A/p_c)``.

    Pin the port to '+': flipping lay_factor must change the factor exactly
    as swapping the sign inside beta_a would.
    """
    from pathlib import Path

    root = Path(__file__).resolve().parents[2] / "MATLAB_Updated"
    if root.is_dir():
        for name in ("armour_reduction_factor_n.m", "sheath_armour_reduction_factor.m"):
            text = (root / name).read_text(encoding="utf-8", errors="replace")
            assert "atan(pi*d_A/p_A) + lay_factor*atan(pi*d_A/p_c)" in text, name

    c = DEFAULT
    Omega = 2 * np.pi / c["p_c"]
    args = list(_armour_args(c))
    unilay = A.armour_reduction_factor_n(*args, F.mu0, 1, Omega)
    args[6] = 1.0
    counterlay = A.armour_reduction_factor_n(*args, F.mu0, 1, Omega)
    assert unilay != pytest.approx(counterlay, rel=1e-6)
    assert unilay == pytest.approx(ref.armour_reduction_factor_n(*_armour_args(c), ref.MU0, 1, Omega), rel=REL)


# ── DC cables (main_code_field_plots.m, "DC cables" section) ─────────────────

# The four locations of main_code_field_plots.m lines 82-112 (nT, degrees).
LOCATIONS = {
    "Northern Norway": (9578, 2588, 53601, 15.119, 0.0),
    "Southern SNS": (19456, 530, 45119, 1.559, 0.0),
    "SE Australia": (20313, 5089, -56555, 14.064, 0.0),
    "Vietnam": (41417, -393, 3011, -0.544, 0.0),
}


def _polar_nodes(plot):
    """(X, Y) of every node of a polar-mesh map, shaped like its z[i_theta][i_r]."""
    mesh = plot["polar_mesh"]
    cx, cy = mesh["center"]
    r = np.asarray(mesh["r"], dtype=float)[None, :]
    th = np.deg2rad(np.asarray(mesh["theta"], dtype=float))[:, None]
    return cx + r * np.cos(th), cy + r * np.sin(th)


@pytest.mark.parametrize("config", ["bipole", "monopole"])
@pytest.mark.parametrize("place", list(LOCATIONS))
def test_dc_surfaces_match_main_code(config, place):
    from api.dc_bipole import DCBipoleParams
    from api.dc_bipole import compute as compute_dc

    bx, by, bz, angle, slope = LOCATIONS[place]
    p = DCBipoleParams(cable_config=config, B_earth_X=bx, B_earth_Y=by, B_earth_Z=bz,
                       cable_angle=angle, cable_slope=slope, I_DC=1000, mesh="standard",
                       x_min=-2, x_max=2, y_min=-2, y_max=2)
    out = compute_dc(p)

    # Every node of the graded polar mesh, not a 41 x 41 sample.
    X, Y = _polar_nodes(out["plots"]["cable_field"])
    if config == "bipole":
        B_x, B_y = ref.dc_bipole_B(X, Y, 1000, p.r_DC)
        inside = (np.hypot(X + p.r_DC, Y) < p.r_DC) | (np.hypot(X - p.r_DC, Y) < p.r_DC)
    else:
        B_x, B_y = ref.dc_monopole_B(X, Y, 1000)
        inside = np.hypot(X, Y) < p.r_DC
    Bce = ref.earth_in_cable_frame(bx * 1e-9, by * 1e-9, bz * 1e-9, np.deg2rad(angle), np.deg2rad(slope))
    log_ratio, angle_deg = ref.dc_perturbation(B_x, B_y, Bce)

    def grid(key):
        z = np.array([[np.nan if v is None else v for v in row] for row in out["plots"][key]["z"]], dtype=float)
        return z

    keep = ~inside & np.isfinite(grid("cable_field"))
    assert keep.sum() > 10_000, "expected the whole window's mesh nodes"
    _assert_close(grid("cable_field")[keep], (np.sqrt(B_x**2 + B_y**2) * 1e6)[keep], f"{config} |B| at {place}")
    _assert_close(grid("perturbation")[keep], log_ratio[keep], f"{config} log ratio at {place}")
    got_angle = grid("angle_perturbation")[keep]
    want_angle = np.real(angle_deg)[keep]
    assert np.max(np.abs(got_angle - want_angle)) < 1e-7, f"{config} angle at {place}"


def test_dc_earth_frame_matches_main_code():
    from calculations import field_analysis as fa

    for bx, by, bz, angle, slope in LOCATIONS.values():
        cx, cy, cz = ref.earth_in_cable_frame(bx, by, bz, np.deg2rad(angle), np.deg2rad(slope))
        g = fa.field_cable_geometry(bx, by, bz, angle, slope)
        assert g["perpendicular_horizontal_nT"] == pytest.approx(cx, rel=1e-12, abs=1e-9)
        assert g["vertical_nT"] == pytest.approx(-cy, rel=1e-12, abs=1e-9)
        assert g["parallel_nT"] == pytest.approx(cz, rel=1e-12, abs=1e-9)
