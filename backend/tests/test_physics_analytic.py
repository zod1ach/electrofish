"""
Analytic sanity checks on the physics.

Golden fixtures (test_physics_golden.py) prove the numbers have not *changed*.
They cannot prove the numbers were ever *right*: if the port had a sign error
on day one, the fixtures would freeze the sign error. These tests are the other
half — each one checks a property that follows from physics rather than from a
stored snapshot, so a refactor that is self-consistently wrong still fails.

Every check here is closed form and cheap; the whole file runs in ~1 s.
"""

from __future__ import annotations

import math

import numpy as np
import pytest

from api.dc_bipole import DCBipoleParams
from api.dc_bipole import compute as compute_dc_bipole
from api.hvac_nonmagnetic import HvacNonmagParams
from calculations.armour import armour_reduction_factor_n, sheath_reduction_factor

# ── Helpers ─────────────────────────────────────────────────────────────

def _z(plot: dict) -> np.ndarray:
    """A map's z as a float array, with nulls as NaN."""
    return np.asarray(
        [[np.nan if v is None else float(v) for v in row] for row in plot["z"]],
        dtype=float,
    )


def _falloff_exponent(radii: np.ndarray, values: np.ndarray) -> float:
    """
    Slope of log|B| against log r — the power-law exponent.

    A field going as r^n plots as a straight line of gradient n on log-log
    axes, so a least-squares fit recovers n directly.
    """
    good = np.isfinite(values) & (values > 0) & np.isfinite(radii) & (radii > 0)
    assert good.sum() >= 20, f"only {int(good.sum())} usable samples for the fit"
    slope, _ = np.polyfit(np.log(radii[good]), np.log(values[good]), 1)
    return float(slope)


def _radial_sample_along_x(plot: dict, r_lo: float, r_hi: float) -> tuple[np.ndarray, np.ndarray]:
    """Values along the +x axis between two radii.

    The maps are on a polar mesh centred on the conductor group; its
    theta = 0 spoke *is* the +x axis, so this reads mesh nodes, not an
    interpolation.
    """
    mesh = plot["polar_mesh"]
    assert mesh["center"] == [0.0, 0.0], "expected a mesh centred on the origin"
    assert mesh["theta"][0] == 0.0, "expected a theta = 0 spoke"
    radii = np.asarray(mesh["r"], dtype=float)
    keep = (radii >= r_lo) & (radii <= r_hi)
    return radii[keep], _z(plot)[0][keep]


# A window reaching far past the 0.12 m pole spacing.
_FAR_FIELD = {
    "mesh": "standard",
    "x_min": -12.0,
    "x_max": 12.0,
    "y_min": -12.0,
    "y_max": 12.0,
}


@pytest.fixture(scope="module")
def dc_far_field() -> dict:
    """A DC bipole and a DC monopole over a wide window, shared by the
    far-field tests. The monopole is its own cable configuration, computed
    by a separate run."""
    return {
        "bipole": compute_dc_bipole(DCBipoleParams(**_FAR_FIELD)),
        "monopole": compute_dc_bipole(DCBipoleParams(cable_config="monopole", **_FAR_FIELD)),
    }


# ── DC bipole far field ~ 1/r² ──────────────────────────────────────────

def test_dc_bipole_far_field_falls_off_as_inverse_square(dc_far_field: dict) -> None:
    """
    Two antiparallel line currents look like a 2-D dipole from far away.

    Each conductor alone gives B ∝ 1/r; the pair's fields cancel to leading
    order, leaving the 1/r² dipole term. Sampling from r = 1 m to r = 10 m is
    8× to 83× the 0.12 m pole spacing, comfortably in that regime.
    """
    params = DCBipoleParams(**_FAR_FIELD)
    pole_spacing = 2 * params.r_DC
    r_lo, r_hi = 1.0, 10.0
    assert r_lo > 8 * pole_spacing, "sample must start well outside the pole spacing"

    radii, values = _radial_sample_along_x(dc_far_field["bipole"]["plots"]["cable_field"], r_lo, r_hi)
    slope = _falloff_exponent(radii, values)
    assert -2.1 < slope < -1.9, f"bipole far field exponent {slope:.4f}, expected ≈ -2"


def test_dc_monopole_falls_off_as_inverse_r(dc_far_field: dict) -> None:
    """
    A single conductor is Ampère's law: B = µ₀I / (2πr), exactly 1/r.

    The monopole plot has no cancelling partner, so the exponent should come
    out at -1 to within fit noise at every radius, not just far away.
    """
    radii, values = _radial_sample_along_x(dc_far_field["monopole"]["plots"]["cable_field"], 1.0, 10.0)
    slope = _falloff_exponent(radii, values)
    assert -1.1 < slope < -0.9, f"monopole exponent {slope:.4f}, expected ≈ -1"


def test_dc_monopole_matches_amperes_law(dc_far_field: dict) -> None:
    """The monopole amplitude, not just its shape: B·r must equal µ₀I/2π."""
    params = DCBipoleParams(**_FAR_FIELD)
    mu0 = 4 * math.pi * 1e-7
    expected = mu0 * params.I_DC / (2 * math.pi) * 1e6  # µT·m
    radii, values = _radial_sample_along_x(dc_far_field["monopole"]["plots"]["cable_field"], 1.0, 10.0)
    good = np.isfinite(values)
    products = radii[good] * values[good]
    assert np.allclose(products, expected, rtol=1e-9), (
        f"B·r = {products.min():.6f}..{products.max():.6f} µT·m, expected {expected:.6f}"
    )


# ── Balanced HVAC: zero-sequence term ───────────────────────────────────

def test_balanced_hvac_zero_sequence_is_zero() -> None:
    """
    I₁ + I₂ + I₃ ≈ 0 for the default balanced three-phase currents.

    This matters because `Bphi_three_helices` divides that sum by r: a
    non-zero residual would inject a spurious 1/r term into every |B| map. The
    construction below is copied from `hvac_nonmagnetic.compute` verbatim so
    the test tracks the endpoint rather than an idealised restatement of it.
    """
    p = HvacNonmagParams()
    sheath_red = sheath_reduction_factor(p.R_s, p.d_s, p.s, p.f)
    I1 = sheath_red * p.I_AC
    I2 = sheath_red * p.I_AC * np.exp(2j * np.pi / 3)
    I3 = sheath_red * p.I_AC * np.exp(4j * np.pi / 3)

    residual = abs(I1 + I2 + I3)
    assert residual < 1e-9 * abs(I1), (
        f"zero-sequence residual {residual:.3e} A is not negligible against |I1| = {abs(I1):.3f} A"
    )


def test_balanced_hvac_phase_currents_have_equal_magnitude() -> None:
    """Balanced means equal magnitudes 120° apart — the other half of 'balanced'."""
    p = HvacNonmagParams()
    sheath_red = sheath_reduction_factor(p.R_s, p.d_s, p.s, p.f)
    currents = [
        sheath_red * p.I_AC,
        sheath_red * p.I_AC * np.exp(2j * np.pi / 3),
        sheath_red * p.I_AC * np.exp(4j * np.pi / 3),
    ]
    magnitudes = [abs(c) for c in currents]
    assert all(m == pytest.approx(magnitudes[0], rel=1e-12) for m in magnitudes)
    angle12 = np.angle(currents[1] / currents[0])
    angle23 = np.angle(currents[2] / currents[1])
    assert angle12 == pytest.approx(2 * np.pi / 3, rel=1e-12)
    assert angle23 == pytest.approx(2 * np.pi / 3, rel=1e-12)


# ── Reduction factors are finite at the defaults ────────────────────────

def test_sheath_reduction_factor_is_finite_and_bounded() -> None:
    """
    A reduction factor is a fraction of the unscreened current: 0 < |k| ≤ 1.

    As in MATLAB_Updated, the factor is the complex R_s / (R_s + jX_s); its
    magnitude is the earlier real factor sqrt(1 - 1/(1 + (R_s/X_s)^2)).
    """
    p = HvacNonmagParams()
    value = sheath_reduction_factor(p.R_s, p.d_s, p.s, p.f)
    assert math.isfinite(value.real) and math.isfinite(value.imag), (
        f"sheath reduction factor is not finite: {value!r}"
    )
    assert 0.0 < abs(value) <= 1.0, f"sheath reduction factor {value} outside (0, 1]"
    X_s = 2 * 2 * math.pi * p.f * 1e-7 * math.log(2 * p.s / p.d_s)
    assert abs(value) == pytest.approx(math.sqrt(1 - 1 / (1 + (p.R_s / X_s) ** 2)), rel=1e-12)


def test_armour_reduction_factor_n_is_finite_for_every_harmonic() -> None:
    """
    The armour factor is evaluated per harmonic n inside the field sums.

    A NaN or inf at any n would poison the whole series, and because the sums
    are added term by term the failure would show as an all-NaN map rather
    than an obvious error — worth an explicit check at the defaults.
    """
    from api.hvac_magnetic import HvacMagParams

    p = HvacMagParams()
    mu0 = 4 * math.pi * 1e-7
    Omega = 2 * math.pi / p.p_c
    mu_r = p.mu_r_real + 1j * p.mu_r_imag

    for n in range(1, p.N_calc + 1):
        value = armour_reduction_factor_n(
            p.N, p.d_f, p.d_A, p.p_A, p.p_c, p.armour_thickness(), p.lay_factor,
            p.f, mu_r, p.sigma, mu0, n, Omega,
        )
        assert np.isfinite(value.real) and np.isfinite(value.imag), (
            f"armour_reduction_factor_n returned {value!r} at harmonic n = {n}"
        )
        assert abs(value) < 10.0, (
            f"armour_reduction_factor_n magnitude {abs(value):.3f} at n = {n} — "
            "a screening factor should attenuate, not amplify by an order of magnitude"
        )


# The lay_factor sign: both armour functions in MATLAB_Updated use '+', as
# the port does.
# See test_matlab_updated_parity.test_lay_factor_sign_is_plus_in_both_updated_sources.


# ── pygeomag / WMM sanity ───────────────────────────────────────────────

def test_pygeomag_wmm_is_internally_consistent() -> None:
    """
    WMM output must satisfy its own definitions at (0°N, 0°E, 0 km, 2025.0).

    NOTE ON THE REFERENCE VALUE: ideally this would compare against the
    published NOAA WMM2025 test value at this point. This suite runs offline
    and no copy of the NOAA/BGS WMM2025 test-value table is vendored in the
    repo, so a "published value" could only be written down from memory —
    which is exactly the kind of made-up constant a test must not contain. Instead this asserts the identities that define the components
    (F² = X² + Y² + Z², H² = X² + Y², tan D = Y/X, tan I = Z/H), which catch a
    broken or truncated coefficient file, plus a wide plausibility band on F.

    TO UPGRADE THIS TEST: fetch WMM2025 test values from
    https://www.ncei.noaa.gov/products/world-magnetic-model (the "Test Values"
    PDF/TXT), commit the row for 2025.0 / 0 km / 0°N / 0°E next to this test
    with its retrieval date, and assert F within 2%.
    """
    from pygeomag import GeoMag

    result = GeoMag().calculate(glat=0.0, glon=0.0, alt=0.0, time=2025.0)

    x, y, z, f, h = result.x, result.y, result.z, result.f, result.h
    for name, value in (("x", x), ("y", y), ("z", z), ("f", f), ("h", h)):
        assert math.isfinite(value), f"WMM component {name} is not finite: {value!r}"

    assert f == pytest.approx(math.sqrt(x * x + y * y + z * z), rel=1e-9), (
        "F must equal sqrt(X² + Y² + Z²)"
    )
    assert h == pytest.approx(math.sqrt(x * x + y * y), rel=1e-9), (
        "H must equal sqrt(X² + Y²)"
    )
    assert math.degrees(math.atan2(y, x)) == pytest.approx(result.d, rel=1e-9), (
        "declination D must equal atan2(Y, X)"
    )
    assert math.degrees(math.atan2(z, h)) == pytest.approx(result.i, rel=1e-9), (
        "inclination I must equal atan2(Z, H)"
    )

    # Plausibility only: the geomagnetic field's total intensity spans roughly
    # 22,000–67,000 nT over the whole globe, and the equatorial Atlantic sits
    # near the low end. A band this wide still catches a zeroed or garbage
    # coefficient set, which is what could realistically break here.
    assert 20_000.0 < f < 45_000.0, f"total intensity {f:.1f} nT is implausible at (0, 0)"


def test_pygeomag_lookup_endpoint_shape() -> None:
    """The DC bipole Earth-field lookup returns the three components it promises."""
    from api.dc_bipole import WMMRequest, wmm_lookup

    payload = wmm_lookup(WMMRequest(lat=0.0, lon=0.0, date="01/06/2025"))
    assert payload["status"] == "success", payload
    for key in ("Bx", "By", "Bz"):
        assert isinstance(payload[key], float), f"{key} is {payload[key]!r}"
        assert math.isfinite(payload[key])
