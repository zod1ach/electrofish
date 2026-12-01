"""The DC route profile: samples, bathymetry, corridors and reference values.

Every route sample is a DC cross-section with that sample's Earth field,
heading and slope, so the strongest checks here compare a sample against
``dc_bipole.line_values`` with the same inputs.
"""

import math

import numpy as np
import pytest
from fastapi.testclient import TestClient

from api import bathymetry, run_engine
from api.cable_3d import (
    MAX_SAMPLES,
    Cable3DRequest,
    auto_half_width,
    compute,
    field_reach,
    nice_ceil,
)
from api.dc_bipole import DCBipoleParams
from api.dc_bipole import line_values as dc_line_values
from calculations import field_analysis as fa
from calculations.relief import ArrayRelief, GridSpec, write_tiled

MU0 = 4 * np.pi * 1e-7
NORTH = [[2.0, 55.0], [2.0, 55.2]]  # due north, about 22 km


def _sea(elevation_of, lon0=1.0, lat0=54.0, n=81, step=0.05, name="Test sea"):
    """A regional relief grid whose elevation is ``elevation_of(lon, lat)``."""
    spec = GridSpec(lon0=lon0, lat0=lat0, dlon=step, dlat=step, nx=n, ny=n)
    lon = lon0 + step * np.arange(n)
    lat = lat0 + step * np.arange(n)
    grid_lon, grid_lat = np.meshgrid(lon, lat)
    return ArrayRelief(spec, elevation_of(grid_lon, grid_lat), {"name": name})


def _flat(depth):
    return _sea(lambda lon, lat: np.full(lon.shape, -float(depth)))


def _run(relief=None, **kwargs):
    kwargs.setdefault("route_coords", NORTH)
    kwargs.setdefault("step_size", 1000)
    kwargs.setdefault("date", "08/10/2026")
    out = compute(Cable3DRequest(**kwargs), relief)
    assert out["status"] == "success", out.get("message")
    return out


def _column(plot, i):
    """Column ``i`` of a corridor map (rows are the offsets across the cable)."""
    return np.array([np.nan if row[i] is None else row[i] for row in plot["z"]], dtype=float)


# ── The cable's own peak ────────────────────────────────────────────────────

@pytest.mark.parametrize("config, extra", [
    ("bipole", {}),
    ("monopole", {}),
    ("monopole_return", {"return_radius": 0.03, "return_spacing": 0.3}),
])
def test_the_peak_is_on_the_conductor_surface(config, extra):
    out = _run(cable_config=config, **extra)
    layout = fa.dc_layout(config, 0.06, None, 0.0, "opposite",
                          extra.get("return_radius"), extra.get("return_spacing"))
    k = MU0 * 1000 / (2 * np.pi)
    assert out["results"]["max_cable_uT"] == pytest.approx(fa.dc_surface_peak(layout, k) * 1e6)


def test_a_touching_bipole_peaks_where_the_two_cables_meet():
    """Both currents add at the contact point, 0.06 m from each axis: 2 µ0 I / (2π 0.06).
    The old route grid started inside the conductors and reported 31,746 µT."""
    out = _run(cable_config="bipole")
    assert out["results"]["max_cable_uT"] == pytest.approx(2 * 2e-7 * 1000 / 0.06 * 1e6)


def test_the_reference_ring_skips_points_inside_a_conductor():
    """A 5 cm ring cuts both 6 cm conductors of a touching bipole; only the
    points outside them may count."""
    out = _run(cable_config="bipole", eval_distance=0.05)
    layout = fa.dc_layout("bipole", 0.06)
    phi = np.linspace(0.0, 2 * np.pi, 360, endpoint=False)
    x, y = 0.05 * np.cos(phi), 0.05 * np.sin(phi)
    outside = ~fa.dc_layout_mask(x, y, layout)
    assert 0 < outside.sum() < 360
    k = MU0 * 1000 / (2 * np.pi)
    bx, by, _ = fa.dc_line_field(x[outside], y[outside], [c[:3] for c in layout], k)
    assert out["results"]["cable_field_at_eval_uT"] == pytest.approx(np.hypot(bx, by).max() * 1e6)


# ── A route sample is a cross-section ───────────────────────────────────────

def _cross_section_at(point, config="bipole", buried=True, burial_depth=1.0, **extra):
    return DCBipoleParams(
        cable_config=config, r_DC=0.06, I_DC=1000,
        cable_angle=point["bearing_deg"], cable_slope=point["slope_deg"],
        B_earth_X=point["earth_n_nT"], B_earth_Y=point["earth_e_nT"],
        B_earth_Z=point["earth_d_nT"], buried=buried, burial_depth=burial_depth, **extra,
    )


@pytest.mark.parametrize("config", ["bipole", "monopole"])
def test_a_route_sample_matches_a_cross_section_with_its_inputs(config):
    # A seabed that deepens towards the north-east, so heading and slope both matter.
    relief = _sea(lambda lon, lat: -40.0 - 900.0 * (lat - 55.0) - 300.0 * (lon - 2.0))
    route = [[2.0, 55.0], [2.1, 55.1], [2.3, 55.15]]
    out = _run(relief, route_coords=route, cable_config=config, buried=True, burial_depth=1.0)
    points = out["points"]
    seabed_y = out["results"]["seabed_level_m"]
    offsets = np.array(out["plots"]["corridor_seabed_angle"]["y"], dtype=float)
    for i in (0, len(points) // 2, len(points) - 1):
        point = points[i]
        assert abs(point["slope_deg"]) > 0.1, "the test needs a sloping cable"
        columns = {c["key"]: np.array([np.nan if v is None else v for v in c["values"]])
                   for c in dc_line_values(_cross_section_at(point, config), offsets,
                                           np.full(offsets.size, seabed_y))}
        assert np.allclose(_column(out["plots"]["corridor_seabed_angle"], i),
                           columns["angle"], rtol=1e-9, atol=1e-9, equal_nan=True)
        assert np.allclose(_column(out["plots"]["corridor_seabed_strength"], i),
                           columns["log_ratio"], rtol=1e-9, atol=1e-12, equal_nan=True)


# ── Bathymetry ──────────────────────────────────────────────────────────────

def test_the_slope_follows_the_seabed_and_is_positive_where_it_rises():
    rise_per_degree = 50.0  # metres of elevation per degree of latitude, northwards
    relief = _sea(lambda lon, lat: -60.0 + rise_per_degree * (lat - 55.0))
    out = _run(relief, step_size=500)
    metres_per_degree = math.radians(1.0) * 6371008.8
    expected = math.degrees(math.atan(rise_per_degree / metres_per_degree))
    slopes = np.array([p["slope_deg"] for p in out["points"]])
    assert np.allclose(slopes, expected, rtol=1e-3)
    assert expected > 0
    fixed = _run(relief, step_size=500, slope_mode="fixed", cable_slope=2.5)
    assert {round(p["slope_deg"], 9) for p in fixed["points"]} == {2.5}


def test_water_depth_and_the_sea_surface_come_from_the_bathymetry():
    out = _run(_flat(40.0), cable_config="monopole", buried=True, burial_depth=1.0)
    for point in out["points"]:
        assert point["water_depth_m"] == pytest.approx(40.0)
        assert point["surface_height_m"] == pytest.approx(41.0)
        # The field of one line current straight above it, 41 m away.
        assert point["surface_cable_field_nT"] == pytest.approx(2e-7 * 1000 / 41.0 * 1e9)
    assert out["results"]["water_depth_max_m"] == pytest.approx(40.0)
    assert out["results"]["bathymetry"] == "Test sea"


def test_compass_deviation_is_the_turn_of_the_horizontal_field():
    """Straight above a monopole the cable adds k/h across the cable, horizontally."""
    h = 31.0
    out = _run(_flat(30.0), cable_config="monopole", buried=True, burial_depth=1.0)
    plot = out["plots"]["corridor_surface_deviation"]
    centre = [round(v, 9) for v in plot["y"]].index(0.0)
    k = 2e-7 * 1000
    for i, point in enumerate(out["points"]):
        heading = math.radians(point["bearing_deg"])
        north, east = point["earth_n_nT"] * 1e-9, point["earth_e_nT"] * 1e-9
        turned_north = north + k / h * math.sin(heading)
        turned_east = east - k / h * math.cos(heading)
        expected = math.degrees(math.atan2(turned_east, turned_north) - math.atan2(east, north))
        assert plot["z"][centre][i] == pytest.approx(expected, abs=1e-9)


def test_with_no_current_nothing_is_disturbed():
    out = _run(_flat(30.0), cable_config="monopole", I_DC=0.0)
    for key in ("corridor_seabed_angle", "corridor_surface_deviation", "corridor_surface_angle"):
        values = np.array([v for row in out["plots"][key]["z"] for v in row if v is not None])
        assert np.allclose(values, 0.0, atol=1e-6), key


def test_samples_on_land_have_no_sea_surface():
    coast = _sea(lambda lon, lat: np.where(lat > 55.1, 20.0, -30.0))
    out = _run(coast, step_size=500)
    on_land = [p for p in out["points"] if p["elevation_m"] >= 0]
    at_sea = [p for p in out["points"] if p["elevation_m"] < -1]
    assert on_land and at_sea
    assert all(math.isnan(p["surface_max_deviation_deg"]) for p in on_land)
    assert all(math.isfinite(p["surface_max_deviation_deg"]) for p in at_sea)
    assert out["results"]["land_km"] > 0


def test_a_fixed_water_depth_gives_the_sea_surface_without_bathymetry():
    out = _run(None, water_depth=25.0)
    assert "corridor_surface_deviation" in out["plots"]
    seabed_y = out["results"]["seabed_level_m"]
    assert out["points"][0]["surface_height_m"] == pytest.approx(seabed_y + 25.0)
    assert out["results"]["bathymetry"] == "Fixed water depth 25 m"


def test_without_any_depth_there_is_no_sea_surface():
    out = _run(None)
    assert not [k for k in out["plots"] if k.startswith("corridor_surface")]
    assert "surface_max_deviation_deg" not in out["results"]
    assert out["results"]["explorer"]["has_depth"] is False
    assert "water_depth_m" not in out["points"][0]


# ── Corridors ───────────────────────────────────────────────────────────────

def test_a_higher_threshold_measures_a_narrower_disturbed_seabed():
    wide = _run(cable_config="monopole", angle_threshold=1.0)["results"]["seabed_width_max_m"]
    narrow = _run(cable_config="monopole", angle_threshold=5.0)["results"]["seabed_width_max_m"]
    assert 0 < narrow < wide


def test_nice_ceil_rounds_up_to_a_round_length():
    assert nice_ceil(8.6) == 10.0
    assert nice_ceil(1.0) == 1.0
    assert nice_ceil(0.12) == pytest.approx(0.15)
    assert nice_ceil(480.0) == 500.0
    assert nice_ceil(0.0) == 1.0


def test_the_automatic_corridor_contains_the_field_down_to_the_threshold():
    layout = fa.dc_layout("monopole", 0.06)
    conductors = [c[:3] for c in layout]
    k = MU0 * 1000 / (2 * np.pi)
    threshold = 5e-7
    width = auto_half_width(conductors, k, 1.0, threshold, 0.06)
    reach = field_reach(conductors, k, 1.0, threshold)
    # One line current: |B| = k / sqrt(x^2 + 1) falls to the threshold at x = sqrt((k/t)^2 - 1).
    assert reach == pytest.approx(math.sqrt((k / threshold) ** 2 - 1.0), rel=0.01)
    assert width >= reach
    bx, by, _ = fa.dc_line_field(np.array([width]), np.array([1.0]), conductors, k)
    assert np.hypot(bx, by)[0] <= threshold


def test_corridor_maps_are_capped_in_columns():
    out = _run(step_size=100, corridor_columns=50)
    assert len(out["plots"]["corridor_seabed_angle"]["x"]) == 50
    assert out["results"]["total_points"] > 50


# ── Refusals ────────────────────────────────────────────────────────────────

def test_too_many_samples_is_refused_with_the_step_needed():
    route = [[0.0, 50.0], [0.0, 52.7]]  # about 300 km
    out = compute(Cable3DRequest(route_coords=route, step_size=10))
    assert out["status"] == "error"
    assert str(MAX_SAMPLES) in out["message"]
    assert "Use a step of at least 16 m" in out["message"]


def test_a_burial_depth_must_put_the_cable_under_the_seabed():
    out = compute(Cable3DRequest(route_coords=NORTH, buried=True, burial_depth=0.05))
    assert out["status"] == "error"
    assert "above the seabed" in out["message"]


# ── What the client gets ────────────────────────────────────────────────────

def test_the_explorer_block_describes_what_the_client_needs():
    out = _run(_flat(30.0), cable_config="monopole_return", return_radius=0.03, return_spacing=0.3,
               buried=True, burial_depth=1.5)
    explorer = out["results"]["explorer"]
    expected = fa.dc_layout("monopole_return", 0.06, None, 0.0, "opposite", 0.03, 0.3)
    assert explorer["layout"] == [list(map(float, c)) for c in expected]
    assert explorer["seabed_y_m"] == 1.5
    assert explorer["has_depth"] is True
    assert explorer["corridors"] == [k for k in out["plots"] if k.startswith("corridor_")]
    assert explorer["relief"]["name"] == "Test sea"


# ── Through the run engine ──────────────────────────────────────────────────

_DC_FILE = {
    "cable_config": "monopole", "r_DC": "0.06", "cable_angle": "15", "cable_slope": "0",
    "I_DC": "1000", "buried": "true", "burial_depth": "1",
    "B_earth_X": "17000", "B_earth_Y": "700", "B_earth_Z": "47000",
}
_ROUTE = {"params": {"coordinates": "2.0,55.0\n2.0,55.1\n2.1,55.2", "n_points": "20"}}


def test_the_engine_passes_burial_and_a_fixed_depth_through():
    endpoint, result = run_engine.build_single(
        "dc-route-profile", {"params": _DC_FILE}, _ROUTE,
        {"step_size": "1000", "bathymetry": "none", "water_depth": "25", "date": "08/10/2026"},
    )
    assert endpoint == run_engine.ENDPOINT_CABLE_3D
    assert result["results"]["seabed_level_m"] == 1.0
    assert result["points"][0]["surface_height_m"] == pytest.approx(26.0)
    summary = run_engine._summarise(result, "dc-route-profile")
    stored = summary["points"][0]
    for key in ("bearing_deg", "earth_n_nT", "water_depth_m", "surface_max_deviation_deg",
                "seabed_max_angle_deg"):
        assert key in stored, key
    assert summary["explorer"]["has_depth"] is True


def test_the_engine_says_so_when_no_bathymetry_is_installed(monkeypatch):
    monkeypatch.setattr(run_engine, "resolve_relief", lambda choice: None)
    _endpoint, result = run_engine.build_single(
        "dc-route-profile", {"params": _DC_FILE}, _ROUTE, {"step_size": "1000"},
    )
    assert "Not installed" in result["results"]["bathymetry"]
    assert not [k for k in result["plots"] if k.startswith("corridor_surface")]


def test_an_unknown_bathymetry_source_is_refused():
    with pytest.raises(run_engine.RunError, match="Unknown bathymetry source"):
        run_engine.build_single(
            "dc-route-profile", {"params": _DC_FILE}, _ROUTE,
            {"step_size": "1000", "bathymetry": "moon"},
        )


# ── The bathymetry endpoints and file lookup ────────────────────────────────

@pytest.fixture
def tiny_world(tmp_path, monkeypatch):
    """A 1-degree global relief file: the seabed deepens 10 m per degree east."""
    spec = GridSpec(lon0=-179.5, lat0=-89.5, dlon=1.0, dlat=1.0, nx=360, ny=180, wrap=True)
    cols = np.arange(360)
    z = np.tile(-(100 + 10 * cols), (180, 1)).astype(np.int16)
    path = tmp_path / "tiny.emr"
    write_tiled(path, spec, lambda r0, r1: z[r0:r1], {"name": "Tiny world"}, tile=64)
    monkeypatch.setenv("EM_RELIEF_FILE", str(path))
    bathymetry.reset_cache()
    yield path
    bathymetry.reset_cache()


def test_an_explicit_relief_file_wins(tiny_world):
    assert bathymetry.relief_path() == tiny_world
    assert bathymetry.world_relief().name == "Tiny world"


def test_the_bathymetry_endpoints(tiny_world):
    import main

    client = TestClient(main.app)
    info = client.get("/api/bathymetry/info").json()
    assert info["available"] is True and info["name"] == "Tiny world"
    profile = client.post("/api/bathymetry/profile",
                          json={"coords": [[0.5, 10.0], [2.5, 10.0]], "samples": 3}).json()
    # Column of lon 0.5 is 180 -> -1900 m; lon 2.5 is column 182 -> -1920 m.
    assert profile["elevation_m"][0] == pytest.approx(-1900.0)
    assert profile["elevation_m"][-1] == pytest.approx(-1920.0)
    patch = client.post("/api/bathymetry/patch", json={
        "lon_min": 0.5, "lon_max": 3.5, "lat_min": 9.5, "lat_max": 11.5, "max_nodes": 64}).json()
    assert len(patch["lons"]) == 4 and len(patch["lats"]) == 3
    assert patch["z"][0][0] == -1900 and patch["max_m"] == -1900.0
    bad = client.post("/api/bathymetry/patch", json={
        "lon_min": 3.0, "lon_max": 1.0, "lat_min": 9.5, "lat_max": 11.5})
    assert bad.status_code == 422


def test_without_a_relief_file_the_endpoints_say_so(monkeypatch, tmp_path):
    import main

    monkeypatch.setattr(bathymetry, "relief_path", lambda: None)
    bathymetry.reset_cache()
    client = TestClient(main.app)
    assert client.get("/api/bathymetry/info").json() == {"available": False}
    assert client.post("/api/bathymetry/profile",
                       json={"coords": [[0, 0], [1, 1]]}).status_code == 503
    bathymetry.reset_cache()


# ── The explorer's cross-sections ───────────────────────────────────────────

def test_section_values_reproduce_the_corridors():
    """The explorer draws a cross-section at any point with these formulas, so
    they must give exactly the corridor values at the corridor lines."""
    from api.cable_3d import section_values

    relief = _sea(lambda lon, lat: -35.0 - 400.0 * (lat - 55.0))
    out = _run(relief, cable_config="monopole_return", return_radius=0.03, return_spacing=0.3,
               buried=True, burial_depth=1.2)
    explorer = out["results"]["explorer"]
    seabed = np.array(out["plots"]["corridor_seabed_angle"]["y"], dtype=float)
    surface = np.array(out["plots"]["corridor_surface_deviation"]["y"], dtype=float)
    for i in (0, len(out["points"]) - 1):
        point = out["points"][i]
        frame = (explorer["layout"], explorer["current_A"], point["bearing_deg"], point["slope_deg"],
                 [point["earth_n_nT"], point["earth_e_nT"], point["earth_d_nT"]])
        at_seabed = section_values(*frame, seabed, np.full(seabed.size, explorer["seabed_y_m"]))
        assert np.allclose(at_seabed["angle"], _column(out["plots"]["corridor_seabed_angle"], i),
                           rtol=1e-9, atol=1e-6, equal_nan=True)
        assert np.allclose(at_seabed["strength"], _column(out["plots"]["corridor_seabed_strength"], i),
                           rtol=1e-9, atol=1e-12, equal_nan=True)
        at_surface = section_values(*frame, surface, np.full(surface.size, point["surface_height_m"]))
        # Direction changes come from acos, which near 0 turns rounding of order
        # 1e-16 in |B_earth| into ~1e-8 rad, so angles compare to 1e-6 degrees.
        for key, plot, atol in (("deviation", "corridor_surface_deviation", 1e-9),
                                ("angle", "corridor_surface_angle", 1e-6),
                                ("cable_nT", "corridor_surface_field", 1e-9)):
            assert np.allclose(at_surface[key], _column(out["plots"][plot], i),
                               rtol=1e-9, atol=atol, equal_nan=True), key


def test_the_route_field_fixture_matches_the_backend():
    """frontend/src/lib/__tests__/fixtures/route-field-parity.json pins the
    TypeScript copy of these formulas; regenerate it with
    tools/make_route_field_fixture.py after a deliberate change."""
    import importlib.util
    import json
    from pathlib import Path

    tool = Path(__file__).resolve().parent.parent / "tools" / "make_route_field_fixture.py"
    spec = importlib.util.spec_from_file_location("make_route_field_fixture", tool)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    committed = json.loads(module.FIXTURE.read_text(encoding="utf-8"))
    fresh = json.loads(json.dumps(module.build()))
    assert len(committed["cases"]) == len(fresh["cases"])
    for old, new in zip(committed["cases"], fresh["cases"], strict=True):
        for key in ("angle", "strength", "deviation", "cable_nT"):
            a = np.array([np.nan if v is None else v for v in old[key]], dtype=float)
            b = np.array([np.nan if v is None else v for v in new[key]], dtype=float)
            assert np.allclose(a, b, rtol=1e-12, atol=1e-12, equal_nan=True), (old["layout_name"], key)
    assert len(committed["meshes"]) == len(fresh["meshes"])
    for old, new in zip(committed["meshes"], fresh["meshes"], strict=True):
        name = old["layout_name"]
        assert old["n_theta"] == new["n_theta"], name
        assert np.allclose(old["r"], new["r"], rtol=1e-12, atol=0), name
        assert old["hidden_per_spoke"] == new["hidden_per_spoke"], name


def test_corridor_colours_are_not_flattened_by_the_peak_at_the_cable():
    """A surface-laid monopole's seabed line touches the cable, where the field
    turns by ~100°; the colour range must still leave the corridor readable."""
    from api.cable_3d import colour_top

    out = _run(cable_config="monopole")
    plot = out["plots"]["corridor_seabed_angle"]
    values = np.array([v for row in plot["z"] for v in row if v is not None])
    assert plot["zmax"] < values.max()
    assert plot["zmax"] == pytest.approx(np.percentile(values, 98.0))
    assert colour_top([np.nan, -4.0, 2.0], 100.0) == 4.0
    assert colour_top([np.nan]) == 1.0


# ── The Bathymetry map analysis ─────────────────────────────────────────────

def test_a_bathymetry_area_runs_as_a_map(tiny_world):
    snapshot = {"params": {"lon0": "0.5", "lon1": "5.5", "lat0": "9.5", "lat1": "12.5"}}
    endpoint, result = run_engine.build_single("bathymetry-map", snapshot, None, {"max_nodes": "64"})
    assert endpoint == run_engine.ENDPOINT_BATHYMETRY
    plot = result["plots"]["elevation"]
    assert plot["type"] == "heatmap" and plot["xlabel"] == "Longitude (°)"
    # Relief colours, with sea level pinned to the middle of the palette.
    assert plot["colorscale"] == "relief" and plot["zmid"] == 0.0
    results = result["results"]
    # Columns of lon 0.5..5.5 are 180..185: -1900 m to -1950 m, all sea.
    assert results["elevation_max_m"] == pytest.approx(-1900.0)
    assert results["elevation_min_m"] == pytest.approx(-1950.0)
    assert results["sea_fraction_pct"] == 100.0
    assert results["bathymetry"] == "Tiny world"


def test_a_bathymetry_area_needs_ordered_bounds_and_the_model(tiny_world, monkeypatch):
    with pytest.raises(run_engine.RunError, match="greater than its min"):
        run_engine.build_single(
            "bathymetry-map", {"params": {"lon0": "3", "lon1": "1", "lat0": "0", "lat1": "1"}}, None, {})
    monkeypatch.setattr(run_engine, "world_relief", lambda: None)
    with pytest.raises(run_engine.RunError, match="No bathymetry is installed"):
        run_engine.build_single(
            "bathymetry-map", {"params": {"lon0": "1", "lon1": "3", "lat0": "0", "lat1": "1"}}, None, {})
