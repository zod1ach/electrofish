"""
Golden fixtures for the three cross-section calculators.

WHAT THIS GUARDS
    `backend/calculations/fields.py` and `armour.py` are a direct port of a
    MATLAB code base. Nobody can eyeball a Bessel-series refactor and tell
    whether it changed the answer, so the answers are frozen here instead:
    every headline scalar, every plot's key set and type, and a deterministic
    stride-7 sample of each grid, all at rel tol 1e-9.

    Any optimisation (hoisting harmonic terms, vectorising, caching) must leave
    these numbers bit-for-bit identical. If a test here fails, the refactor
    changed the physics.

HOW TO REGENERATE — only for an *intended* physics change
    cd backend
    .venv/Scripts/python.exe -m tests.regen_fixtures
        or
    .venv/Scripts/python.exe -m pytest tests/test_physics_golden.py --regen

    Then review the JSON diff and say in the commit message why the numbers
    moved. Regenerating to make a red test go green defeats the whole point.

FIXTURE PROVENANCE
    Each file carries {"frozen": ..., "note": ...}. The fixtures were
    re-baselined deliberately twice on 2026-10-06: first when the port moved to
    the group's updated MATLAB set (new armour model, the scalar potential in
    the non-magnetic E field, the MATLAB plot set, DC configurations), then
    when the maps moved from Cartesian grids to the graded polar mesh. The
    second move did not touch the field functions, and
    ``test_the_exact_evaluator_reproduces_the_cartesian_era_maps`` keeps the
    proof: the last Cartesian map samples, re-evaluated point by point.
    Agreement with the MATLAB itself is pinned separately and line by line by
    test_matlab_updated_parity.py.
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from .golden_cases import CASES, REL_TOL, Case, plot_shape, snapshot, z_samples
from .regen_fixtures import FIXTURES_DIR, write_fixture

# ── Comparison helpers ──────────────────────────────────────────────────

def _close(actual, expected, path: str) -> None:
    """Assert two frozen values match, with rel tol 1e-9 for floats.

    Recurses through dicts and lists: ``distance_to_level_uT`` is a mapping
    of level to metres whose values need
    the same tolerance as any other float, and whose nulls (a level the field
    never falls below inside the sampled range) must stay null.
    """
    if expected is None or actual is None:
        assert actual == expected, f"{path}: {actual!r} != {expected!r} (null mismatch)"
        return
    if isinstance(expected, dict):
        assert isinstance(actual, dict), f"{path}: expected a mapping, got {actual!r}"
        assert sorted(actual) == sorted(expected), (
            f"{path}: keys changed: added {sorted(set(actual) - set(expected))}, "
            f"removed {sorted(set(expected) - set(actual))}"
        )
        for sub_key in sorted(expected):
            _close(actual[sub_key], expected[sub_key], f"{path}.{sub_key}")
        return
    if isinstance(expected, list):
        _close_list(actual, expected, path)
        return
    if isinstance(expected, bool) or isinstance(actual, bool):
        assert actual == expected, f"{path}: {actual!r} != {expected!r}"
        return
    if isinstance(expected, (int, float)) and isinstance(actual, (int, float)):
        if math.isnan(float(expected)):
            assert math.isnan(float(actual)), f"{path}: expected NaN, got {actual!r}"
            return
        # An ellipticity is the small difference of two nearly equal field
        # values divided by their size, so the last digits of the fields set
        # its leading ones. It is held to an absolute tolerance instead.
        abs_tol = 1e-9 if path.endswith("ellipticity") else 0.0
        assert actual == pytest.approx(expected, rel=REL_TOL, abs=abs_tol), (
            f"{path}: {actual!r} != {expected!r} (rel tol {REL_TOL})"
        )
        return
    assert actual == expected, f"{path}: {actual!r} != {expected!r}"


def _close_list(actual, expected, path: str) -> None:
    assert isinstance(actual, list), f"{path}: expected a list, got {type(actual).__name__}"
    assert len(actual) == len(expected), (
        f"{path}: length {len(actual)} != frozen length {len(expected)}"
    )
    for index, (a, e) in enumerate(zip(actual, expected, strict=False)):
        _close(a, e, f"{path}[{index}]")


def _load(case: Case) -> dict:
    path: Path = FIXTURES_DIR / case.fixture_file
    assert path.is_file(), (
        f"Missing golden fixture {path}. Generate it with "
        f"`python -m tests.regen_fixtures {case.name}`."
    )
    return json.loads(path.read_text(encoding="utf-8"))


# ── Session-scoped results (each case computed once) ────────────────────

_COMPUTED: dict[str, dict] = {}


def _snapshot_for(case: Case) -> dict:
    if case.name not in _COMPUTED:
        _COMPUTED[case.name] = snapshot(case)
    return _COMPUTED[case.name]


CASE_IDS = [case.name for case in CASES]


@pytest.fixture(scope="session", autouse=True)
def _maybe_regen(regen: bool) -> None:
    """With --regen, rewrite every fixture before the comparisons run."""
    if not regen:
        return
    _COMPUTED.clear()
    for case in CASES:
        write_fixture(case)


# ── Tests ───────────────────────────────────────────────────────────────

@pytest.mark.parametrize("case", CASES, ids=CASE_IDS)
def test_fixture_provenance(case: Case) -> None:
    """Every fixture is tagged with the port-frozen provenance block."""
    frozen = _load(case)
    assert frozen.get("provenance") == case.provenance
    assert frozen.get("case") == case.name
    assert frozen.get("params") == case.params


@pytest.mark.parametrize("case", CASES, ids=CASE_IDS)
def test_results_scalars(case: Case) -> None:
    """Every headline scalar matches the frozen value at rel tol 1e-9."""
    frozen = _load(case)
    actual = _snapshot_for(case)

    assert actual["status"] == frozen["status"]
    expected_results = frozen["results"]
    assert set(actual["results"]) == set(expected_results), (
        "results keys changed: "
        f"added {sorted(set(actual['results']) - set(expected_results))}, "
        f"removed {sorted(set(expected_results) - set(actual['results']))}"
    )
    for key in sorted(expected_results):
        value = actual["results"][key]
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            assert math.isfinite(value), f"results.{key} is not finite: {value!r}"
        _close(value, expected_results[key], f"{case.name}.results.{key}")


@pytest.mark.parametrize("case", CASES, ids=CASE_IDS)
def test_plot_keys_and_types(case: Case) -> None:
    """The plot contract — which plots exist, of which type, with which keys."""
    frozen = _load(case)["plot_shape"]
    actual = _snapshot_for(case)["plot_shape"]

    assert sorted(actual) == sorted(frozen), (
        f"plot keys changed: added {sorted(set(actual) - set(frozen))}, "
        f"removed {sorted(set(frozen) - set(actual))}"
    )
    for key in sorted(frozen):
        assert actual[key]["type"] == frozen[key]["type"], (
            f"{case.name}.plots.{key}.type changed: "
            f"{actual[key]['type']!r} != {frozen[key]['type']!r}"
        )
        assert actual[key]["keys"] == frozen[key]["keys"], (
            f"{case.name}.plots.{key} fields changed: "
            f"added {sorted(set(actual[key]['keys']) - set(frozen[key]['keys']))}, "
            f"removed {sorted(set(frozen[key]['keys']) - set(actual[key]['keys']))}"
        )


@pytest.mark.parametrize("case", CASES, ids=CASE_IDS)
def test_grid_samples(case: Case) -> None:
    """A stride-7 sample of every grid and series, at rel tol 1e-9."""
    frozen = _load(case)["z_samples"]
    actual = _snapshot_for(case)["z_samples"]

    assert sorted(actual) == sorted(frozen)
    compared = 0
    for key in sorted(frozen):
        expected_entry = frozen[key]
        actual_entry = actual[key]
        assert actual_entry["stride"] == expected_entry["stride"]
        if "shape" in expected_entry:
            assert actual_entry.get("shape") == expected_entry["shape"], (
                f"{case.name}.plots.{key} grid shape changed: "
                f"{actual_entry.get('shape')} != {expected_entry['shape']}"
            )
        for field in ("z", "x", "y", "theta", "r", "contour_levels"):
            if field not in expected_entry:
                assert field not in actual_entry, (
                    f"{case.name}.plots.{key}.{field} appeared but is not frozen"
                )
                continue
            _close_list(
                actual_entry.get(field),
                expected_entry[field],
                f"{case.name}.plots.{key}.{field}",
            )
            compared += len(expected_entry[field])
        for field in ("zmin", "zmax"):
            if field in expected_entry:
                _close(
                    actual_entry.get(field),
                    expected_entry[field],
                    f"{case.name}.plots.{key}.{field}",
                )
    assert compared > 100, f"{case.name}: only {compared} values compared — sampling broke"


def test_grid_sample_actually_samples_the_grid() -> None:
    """Guard the guard: the stride sampler must not silently return nothing."""
    plots = {
        "grid": {"type": "heatmap", "z": [[float(r * 10 + c) for c in range(15)] for r in range(15)]},
        "line": {"type": "line", "x": list(range(20)), "y": [float(i) for i in range(20)]},
    }
    samples = z_samples(plots)
    assert samples["grid"]["shape"] == [15, 15]
    # rows 0, 7, 14 x cols 0, 7, 14
    assert samples["grid"]["z"] == [0.0, 7.0, 14.0, 70.0, 77.0, 84.0, 140.0, 147.0, 154.0]
    # x is 0, 7, 14 plus the final 19
    assert samples["line"]["x"] == [0, 7, 14, 19]

    shape = plot_shape(plots)
    assert shape["grid"]["type"] == "heatmap"
    assert shape["line"]["keys"] == ["type", "x", "y"]


def test_nulls_inside_the_cable_stay_null() -> None:
    """Masked nodes must serialise as null, never 0 — a 0 would read as 'no field'.

    On the graded polar mesh the HVAC map starts *at* the cable
    surface, so its masked nodes are the rings beyond the square window; the
    DC mesh is centred between the conductors, so it also has nodes inside
    them, which must be null.
    """
    from .golden_cases import CASES_BY_NAME

    hvac = CASES_BY_NAME["hvac_nonmagnetic_standard"].run()["plots"]["magnetic_surface"]
    assert hvac["polar_mesh"]["r"][0] == pytest.approx(HvacNonmagParams().r_AC, rel=1e-12)
    dc = CASES_BY_NAME["dc_bipole_standard"].run()["plots"]["cable_field"]
    for plot in (hvac, dc):
        flat = [v for row in plot["z"] for v in row]
        assert any(v is None for v in flat), "expected masked nodes"
        assert all(v is None or (isinstance(v, float) and math.isfinite(v)) for v in flat)
    # The DC centre node sits between the poles, inside neither conductor;
    # the first ring that crosses a conductor is null there.
    r_dc = DCBipoleParams().r_DC
    radii = dc["polar_mesh"]["r"]
    inside_ring = next(i for i, r in enumerate(radii) if 0.2 * r_dc < r < 1.8 * r_dc)
    assert dc["z"][0][inside_ring] is None, "a node inside the +x conductor must be null"


# ══════════════════════════════════════════════════════════════════════════
# Contract tests — the behaviour the widened contract promises
#
# The fixtures above freeze *values*. These freeze the *properties* the
# options are supposed to have, which a regen cannot quietly launder away.
# ══════════════════════════════════════════════════════════════════════════

import numpy as np

from api.cable_3d import Cable3DRequest
from api.cable_3d import compute as compute_cable_3d
from api.dc_bipole import DCBipoleParams
from api.dc_bipole import compute as compute_dc_bipole
from api.hvac_nonmagnetic import HvacNonmagParams
from api.hvac_nonmagnetic import compute as compute_hvac_nonmag
from calculations import field_analysis as fa
from calculations import geo


def _flat(plot: dict) -> list:
    """Every numeric leaf of a plot, for an exact array-by-array comparison."""
    out: list = []
    for key in sorted(plot):
        value = plot[key]
        if isinstance(value, list):
            stack = [value]
            while stack:
                item = stack.pop()
                if isinstance(item, list):
                    stack.extend(item)
                else:
                    out.append((key, item))
        else:
            out.append((key, value))
    return out


# ── DC pole spacing and second circuit ──────────────────────────────────

def test_dc_defaults_reproduce_the_hard_wired_two_conductor_layout() -> None:
    """Stating the default geometry explicitly must change nothing, bit for bit.

    `pole_spacing` and `circuit_separation` generalise the MATLAB layout of
    two conductors at (-r_DC, 0) and (+r_DC, 0). Their
    defaults have to land on exactly those two positions and exactly those
    floating-point operations, or every stored DC file silently re-reads
    differently.
    """
    base = compute_dc_bipole(DCBipoleParams(mesh="standard"))
    spelled_out = compute_dc_bipole(DCBipoleParams(
        mesh="standard",
        pole_spacing=2 * DCBipoleParams().r_DC,
        circuit_separation=0,
    ))
    assert base["results"] == spelled_out["results"]
    assert sorted(base["plots"]) == sorted(spelled_out["plots"])
    for key in base["plots"]:
        assert _flat(base["plots"][key]) == _flat(spelled_out["plots"][key]), key


def test_dc_conductor_positions_are_exact_at_the_default_spacing() -> None:
    r_DC = 0.060
    assert fa.dc_conductors(r_DC) == [(-r_DC, 0.0, 1.0), (r_DC, 0.0, -1.0)]


def test_a_second_circuit_adds_two_conductors_and_changes_the_field() -> None:
    single = compute_dc_bipole(DCBipoleParams(mesh="standard", x_min=-20, x_max=20,
                                              y_min=-20, y_max=20))
    doubled = compute_dc_bipole(DCBipoleParams(mesh="standard", x_min=-20, x_max=20,
                                               y_min=-20, y_max=20,
                                               pole_spacing=2.0,
                                               circuit_separation=12.0))
    assert len(single["plots"]["cable_field"]["shapes"]) == 2
    assert len(doubled["plots"]["cable_field"]["shapes"]) == 4
    assert doubled["results"]["circuit_separation_m"] == 12.0
    assert doubled["results"]["pole_spacing_m"] == 2.0
    assert doubled["results"]["max_cable_uT"] != single["results"]["max_cable_uT"]

    # 'same' and 'opposite' must actually differ — a silently ignored option
    # would be worse than no option.
    same = compute_dc_bipole(DCBipoleParams(mesh="standard", x_min=-20, x_max=20,
                                            y_min=-20, y_max=20,
                                            pole_spacing=2.0,
                                            circuit_separation=12.0,
                                            circuit_polarity="same"))
    assert same["results"]["max_cable_uT"] != doubled["results"]["max_cable_uT"]


# ── One z plane, and the envelope over a lay length ─────────────────────

def test_the_surface_and_both_profiles_share_one_z_plane() -> None:
    """Every term carries n*(phi0 - phi + Omega*z) and Omega*p_c/2 = pi, so
    a profile taken at a different z would sit half a lay length from the
    heatmap beside it — putting the phi = 0 radial card on the map's
    negative-x side."""
    from calculations.fields import B_three_helices

    p = HvacNonmagParams(mesh="standard", z_pos=0.37)
    result = compute_hvac_nonmag(p)

    assert result["results"]["z_pos_m"] == 0.37
    for key in ("magnetic_surface", "electric_surface",
                "radial_profile", "azimuthal_profile"):
        assert "z = 0.37 m" in result["plots"][key]["subtitle"], key

    # The plotted radial curve is genuinely evaluated at that z. The profile
    # runs both ways from the cable surface (MATLAB_Updated): x is
    # the signed distance from the surface, with a null across the cable, and
    # the right half (phi = 0) is r = r_AC + x.
    from calculations.armour import sheath_reduction_factor

    omega = 2 * np.pi / p.p_c
    I1 = sheath_reduction_factor(p.R_s, p.d_s, p.s, p.f) * p.I_AC
    # The envelope is the first series; the curve at the plane follows it.
    series = result["plots"]["radial_profile"]["series"][1]
    assert series["detail"] is True
    gap = series["x"].index(None)
    right_x = np.array(series["x"][gap + 1:])
    r = right_x + p.r_AC
    _, _, _, b = B_three_helices(
        r, np.zeros_like(r), np.full_like(r, 0.37), p.R_h, omega,
        0, 2 * np.pi / 3, 4 * np.pi / 3,
        I1, I1 * np.exp(2j * np.pi / 3), I1 * np.exp(4j * np.pi / 3), p.N_calc)
    expected = (np.abs(b) * 1e6).tolist()
    assert series["y"][gap + 1:] == pytest.approx(expected, rel=1e-12)

    # ...and moving the plane moves the curve.
    other = compute_hvac_nonmag(HvacNonmagParams(mesh="standard", z_pos=0.9))
    assert other["plots"]["radial_profile"]["series"][0]["y"][gap + 1:] != pytest.approx(expected, rel=1e-6)


def test_the_default_z_is_the_half_lay_length_and_says_so() -> None:
    result = compute_hvac_nonmag(HvacNonmagParams(mesh="standard"))
    assert result["results"]["z_pos_m"] == HvacNonmagParams().p_c / 2
    # "...; <n_r> × <n_theta> mesh" follows.
    assert result["plots"]["magnetic_surface"]["subtitle"].startswith("z = 1.375 m (p_c/2); ")


def test_the_envelope_never_dips_below_the_single_plane_profile() -> None:
    """The envelope is a max that includes the plotted plane, so it bounds it
    everywhere; and it has to exceed it somewhere, or it is measuring nothing."""
    result = compute_hvac_nonmag(HvacNonmagParams(mesh="standard"))
    envelope, plane = result["plots"]["radial_profile"]["series"]
    assert envelope["label"] == "Largest over one lay length"
    assert "detail" not in envelope and plane["detail"] is True
    # Both sides of the cable, with the same null across it.
    pairs = [
        (p_, e) for p_, e in zip(plane["y"], envelope["y"], strict=True)
        if p_ is not None and e is not None
    ]
    assert len(pairs) == len(plane["y"]) - 1
    assert all(e >= p_ - 1e-12 for p_, e in pairs)
    assert any(e > p_ * 1.001 for p_, e in pairs)
    assert result["results"]["max_bfield_envelope_uT"] == max(e for e in envelope["y"] if e is not None)
    # The envelope is the same on both sides of the cable; the plane is not.
    gap = envelope["y"].index(None)
    left, right = envelope["y"][:gap][::-1], envelope["y"][gap + 1:]
    assert left == pytest.approx(right, rel=1e-12)
    e_envelope, e_plane = result["plots"]["radial_profile_e"]["series"]
    e_gap = e_envelope["y"].index(None)
    assert e_envelope["y"][:e_gap][::-1] == pytest.approx(e_envelope["y"][e_gap + 1:], rel=1e-12)
    assert all(
        e >= p_ - 1e-15
        for p_, e in zip(e_plane["y"], e_envelope["y"], strict=True)
        if p_ is not None and e is not None
    )
    z0 = result["results"]["z_pos_m"]
    assert z0 <= result["results"]["envelope_z_at_max_m"] < z0 + HvacNonmagParams().p_c


def test_the_legacy_flat_xy_keys_still_describe_the_first_series() -> None:
    """A stored-run reader or an export script that only knows `x`/`y` must
    still see the first curve, as if the radial profile were a plain line plot."""
    plot = compute_hvac_nonmag(HvacNonmagParams(mesh="standard"))["plots"]["radial_profile"]
    assert plot["type"] == "multi_line"
    assert plot["x"] == plot["series"][0]["x"]
    assert plot["y"] == plot["series"][0]["y"]


# ── Distance to a field level ───────────────────────────────────────────

def test_levels_are_parsed_leniently_and_capped() -> None:
    assert fa.parse_levels_uT("1, 10,100") == [1.0, 10.0, 100.0]
    assert fa.parse_levels_uT("  10 ;; 1  ") == [1.0, 10.0]
    assert fa.parse_levels_uT("") == []
    assert fa.parse_levels_uT(None) == list(fa.DEFAULT_LEVELS_UT)
    assert fa.parse_levels_uT("1, oops, -4, 0, 1") == [1.0]
    assert len(fa.parse_levels_uT(",".join(str(i) for i in range(1, 40)))) == fa.MAX_LEVELS


def test_distance_to_level_interpolates_the_crossing() -> None:
    # 100 -> 0 across r = 0 -> 1: the level 50 is crossed at r = 0.5.
    r = np.linspace(0.0, 1.0, 101)
    values = 100.0 - 100.0 * r
    got = fa.distance_to_levels(r, values, [50.0])
    assert got["50.0"] == pytest.approx(0.5, rel=1e-12)


def test_distance_to_level_reports_null_past_the_sampled_range() -> None:
    r = np.linspace(1.0, 2.0, 50)
    values = np.full_like(r, 500.0)          # never falls below anything
    assert fa.distance_to_levels(r, values, [10.0]) == {"10.0": None}
    # ...and the cable surface when it is already below at the first sample
    assert fa.distance_to_levels(r, values, [10000.0]) == {"10000.0": 1.0}


def test_distance_to_level_decreases_as_the_level_rises() -> None:
    result = compute_hvac_nonmag(HvacNonmagParams(mesh="standard"))
    got = result["results"]["distance_to_level_uT"]
    assert sorted(got) == ["1.0", "10.0", "100.0"]
    assert got["1.0"] > got["10.0"] > got["100.0"] > 0


def test_the_dc_anomaly_surface_is_the_cable_field_in_nanotesla() -> None:
    """|B_total - B_earth| cancels the uniform ambient field exactly, so the
    anomaly is the cable's own field — quoted in nT, as the literature does."""
    result = compute_dc_bipole(DCBipoleParams(mesh="standard"))
    # The anomaly map is sent as a reference
    # to the cable-field map times 1000 rather than as a second copy of it.
    anomaly = result["plots"]["anomaly_nT"]
    assert "z" not in anomaly
    assert anomaly["z_ref"] == {"plot": "cable_field", "scale": 1e3}
    assert anomaly["polar_mesh"] == result["plots"]["cable_field"]["polar_mesh"]
    assert result["results"]["max_anomaly_nT"] == pytest.approx(
        result["results"]["max_cable_uT"] * 1e3, rel=1e-12)


# ── Polarisation ellipse ────────────────────────────────────────────────

def test_a_circular_phasor_overstates_its_peak_by_root_two() -> None:
    """The 41 % overstatement (a factor of sqrt(2)), as an exact identity."""
    a, b = fa.polarisation_axes(np.array([1 + 0j]), np.array([0 + 1j]))
    assert a[0] == pytest.approx(1.0, rel=1e-12)
    assert b[0] == pytest.approx(1.0, rel=1e-12)
    norm = np.sqrt(1.0 + 1.0)
    assert norm / a[0] == pytest.approx(np.sqrt(2.0), rel=1e-12)


def test_a_linear_phasor_has_no_minor_axis() -> None:
    a, b = fa.polarisation_axes(np.array([3 + 0j]), np.array([4 + 0j]))
    assert a[0] == pytest.approx(5.0, rel=1e-12)
    assert b[0] == pytest.approx(0.0, abs=1e-12)


@pytest.mark.parametrize("mesh", ["standard"])
def test_the_instantaneous_peak_never_exceeds_the_phasor_norm(mesh: str) -> None:
    result = compute_hvac_nonmag(HvacNonmagParams(mesh=mesh))
    results = result["results"]
    assert 0.0 < results["max_b_instantaneous_uT"] <= results["max_bfield_uT"]
    assert 0.0 < results["max_e_instantaneous_Vm"] <= results["max_efield_Vm"]
    assert 0.0 <= results["ellipticity"] <= 1.0
    assert 0.0 <= results["e_ellipticity"] <= 1.0
    assert "max_b_instantaneous_uT" in results["b_norm_definition"]


def test_field_output_defaults_to_leaving_the_payload_alone() -> None:
    plain = compute_hvac_nonmag(HvacNonmagParams(mesh="standard"))
    explicit = compute_hvac_nonmag(HvacNonmagParams(mesh="standard",
                                                    field_output="resultant"))
    assert sorted(plain["plots"]) == sorted(explicit["plots"])
    assert plain["results"] == explicit["results"]

    components = compute_hvac_nonmag(HvacNonmagParams(mesh="standard",
                                                      field_output="components"))
    assert set(components["plots"]) - set(plain["plots"]) == {
        "bx_surface", "by_surface", "bz_surface"}
    assert components["results"] == plain["results"]

    ellipse = compute_hvac_nonmag(HvacNonmagParams(mesh="standard",
                                                   field_output="ellipse"))
    assert set(ellipse["plots"]) - set(plain["plots"]) == {
        "b_major_surface", "b_minor_surface"}

    dc = compute_dc_bipole(DCBipoleParams(mesh="standard", field_output="components"))
    plain_dc = compute_dc_bipole(DCBipoleParams(mesh="standard"))
    assert set(dc["plots"]) - set(plain_dc["plots"]) == {"bx_surface", "by_surface"}


# ── Route geometry ──────────────────────────────────────────────────────

def test_an_east_west_degree_shrinks_with_the_latitude_cosine() -> None:
    """One degree of longitude is ~111 km at the equator and ~70 km at 51 N.
    A flat 111 km/degree with no cosine would make an east-west leg at 51 N
    come out ~59 % long."""
    at_equator = geo.haversine_m(0.0, 0.0, 0.0, 1.0)
    at_51 = geo.haversine_m(51.0, 0.0, 51.0, 1.0)
    assert at_equator == pytest.approx(111_195, rel=2e-3)
    assert at_51 == pytest.approx(at_equator * np.cos(np.radians(51.0)), rel=2e-3)
    assert at_51 / at_equator == pytest.approx(0.629, rel=5e-3)


def test_the_route_length_uses_the_haversine_not_a_flat_factor() -> None:
    route = [[0.0, 51.0], [1.0, 51.0]]
    result = compute_cable_3d(Cable3DRequest(route_coords=route, step_size=10_000))
    assert result["total_distance_km"] == pytest.approx(70.0, abs=0.5)
    assert result["total_distance_km"] < 111.0 * 0.7 + 1


def test_bearing_mode_route_follows_a_bend_and_fixed_does_not() -> None:
    route = [[0.0, 51.0], [0.5, 51.0], [0.5, 51.5]]
    routed = compute_cable_3d(Cable3DRequest(route_coords=route, step_size=5_000))
    fixed = compute_cable_3d(Cable3DRequest(route_coords=route, step_size=5_000,
                                            bearing_mode="fixed"))
    routed_bearings = {round(pt["bearing_deg"]) for pt in routed["points"]}
    assert {90, 0} <= routed_bearings
    assert {round(pt["bearing_deg"], 3) for pt in fixed["points"]} == {15.119}
    # a bearing that actually feeds the Earth-field projection
    assert [pt["seabed_max_angle_deg"] for pt in routed["points"]] != \
           [pt["seabed_max_angle_deg"] for pt in fixed["points"]]


def test_eval_distance_reports_a_reference_ring_not_the_jacket_maximum() -> None:
    """The cable's peak is on its surface — thousands of uT, and not what anyone
    needs to quote — so the reference ring at eval_distance is reported too."""
    route = [[0.0, 51.0], [0.3, 51.2]]
    at_1m = compute_cable_3d(Cable3DRequest(route_coords=route, step_size=20_000))
    assert at_1m["eval_distance_m"] == 1.0
    results = at_1m["results"]
    assert results["cable_field_at_eval_uT"] < results["max_cable_uT"]
    assert at_1m["points"][0]["eval_max_ratio"] > 1.0

    # A bipole is two antiparallel line currents, so beyond a few pole
    # spacings its field falls off as 1/r^2, not the 1/r of a single line:
    # doubling the evaluation distance must quarter the reading. (This is the
    # same inverse-square law test_physics_analytic pins for the far field.)
    at_2m = compute_cable_3d(Cable3DRequest(route_coords=route, step_size=20_000,
                                            eval_distance=2.0))
    ratio = at_2m["results"]["cable_field_at_eval_uT"] / results["cable_field_at_eval_uT"]
    assert ratio == pytest.approx(0.25, rel=0.02)


# ── Continuity with the Cartesian-grid maps ─────────────────────────────

_CARTESIAN_POINTS = FIXTURES_DIR / "cartesian_points_2026-10.json"


#: The HVAC inputs the Cartesian-era samples were computed with: the defaults of
#: the time. Their helix radius (60.391 mm) was an input of its own then; it is
#: derived from the spacing now, so these samples pin it explicitly.
_CARTESIAN_HVAC_INPUTS = {"I_AC": 1000.0, "R_s": 2398.15e-7, "s": 0.0892}
_CARTESIAN_HELIX_RADIUS = 0.060391


def _point_model(name: str, params: dict):
    from api.dc_bipole import DCBipoleParams
    from api.hvac_magnetic import HvacMagParams
    from api.hvac_nonmagnetic import HvacNonmagParams

    if name == "dc_bipole":
        return DCBipoleParams(**params)
    base = HvacMagParams if name == "hvac_magnetic" else HvacNonmagParams

    class CartesianEra(base):
        @property
        def R_h(self) -> float:
            return _CARTESIAN_HELIX_RADIUS

    return CartesianEra(**{**_CARTESIAN_HVAC_INPUTS, **params})


def test_the_exact_evaluator_reproduces_the_cartesian_era_maps() -> None:
    """Every map sample of the last Cartesian-grid fixtures, at its (x, y).

    The samples were frozen from the Cartesian-grid fixtures before the maps
    moved to the graded polar mesh (2026-10-06). The mesh changes where the
    field is sampled, never the field: the exact evaluator behind "values
    along a line" must return what the Cartesian maps showed at those points.
    """
    import numpy as np

    from api import dc_bipole, hvac_common, hvac_magnetic, hvac_nonmagnetic

    frozen = json.loads(_CARTESIAN_POINTS.read_text(encoding="utf-8"))
    compared = 0
    for case in frozen["cases"]:
        p = _point_model(case["model"], case["params"])
        pts = np.asarray([[x, y] for x, y, _ in case["points"]], dtype=float)
        xs, ys = pts[:, 0], pts[:, 1]
        if case["model"] == "dc_bipole":
            columns = dc_bipole.line_values(p, xs, ys)
        else:
            module = hvac_magnetic if case["model"] == "hvac_magnetic" else hvac_nonmagnetic
            B_fn, E_fn, *_ = module.field_functions(p)
            columns = hvac_common.line_values(p, B_fn, E_fn, xs, ys)
        got = {c["key"]: c["values"] for c in columns}[case["column"]]
        for (x, y, want), value in zip(case["points"], got, strict=True):
            _close(value, want, f"{case['source']} at ({x:.4g}, {y:.4g})")
            compared += 1
    assert compared == 898
