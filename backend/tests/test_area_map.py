"""
The DC cable area map: every grid point is a route-profile sample.

Each node's values must be the route profile's own formulas
(``cable_3d.section_values``) with that node's Earth field and the cable's
heading, the worst-heading sweep must never report less than any one heading,
land and shallow water must be left out, and the run engine must accept a
cable file with a WMM grid file as its second input.
"""

import math

import numpy as np
import pytest
from pygeomag import GeoMag

from api import run_engine
from api.cable_3d import _dec_year, auto_half_width, section_values
from api.dc_area_map import AreaMapRequest, compute, grid_axes
from calculations import field_analysis as fa
from calculations.relief import ArrayRelief, GridSpec

BOUNDS = {"lon0": 2.0, "lon1": 3.0, "lat0": 55.0, "lat1": 56.0}
DATE = "01/06/2026"


def _request(**over) -> AreaMapRequest:
    base = {
        **BOUNDS,
        "resolution": 0.5,
        "date": DATE,
        "cable_config": "monopole",
        "I_DC": 1200,
        "buried": True,
        "burial_depth": 1.5,
        "heading_mode": "fixed",
        "cable_angle": 40.0,
        "bathymetry": "none",
        "water_depth": 60.0,
        "min_water_depth": 0.0,
    }
    base.update(over)
    return AreaMapRequest(**base)


def _node_grid(result: dict, key: str) -> np.ndarray:
    z = np.array(result["plots"][key]["z"], dtype=float)
    return z


def test_a_node_is_a_route_profile_sample():
    req = _request()
    result = compute(req)
    assert result["status"] == "success"

    lons, lats = grid_axes(**BOUNDS, resolution=req.resolution)
    j, i = 1, 2  # lat index, lon index
    lon, lat = float(lons[i]), float(lats[j])
    m = GeoMag().calculate(lat, lon, 0, _dec_year(DATE))
    earth = (m.x, m.y, m.z)

    layout = fa.dc_layout("monopole", req.r_DC, None, 0, "opposite", None, None)
    # The half-widths the map used are in its results.
    w = result["results"]["seabed_half_width_m"]
    xs = np.linspace(-w, w, req.corridor_samples)
    seabed = section_values(layout, req.I_DC, req.cable_angle, 0.0, earth, xs,
                            np.full(xs.size, req.burial_depth))
    expected_angle = np.nanmax(seabed["angle"])
    assert _node_grid(result, "area_seabed_angle")[j, i] == pytest.approx(expected_angle, rel=1e-4)

    ws = result["results"]["surface_half_width_m"]
    xt = np.linspace(-ws, ws, req.corridor_samples)
    surface = section_values(layout, req.I_DC, req.cable_angle, 0.0, earth, xt,
                             np.full(xt.size, req.burial_depth + req.water_depth))
    assert _node_grid(result, "area_surface_deviation")[j, i] == pytest.approx(
        np.nanmax(np.abs(surface["deviation"])), rel=1e-4)
    assert _node_grid(result, "area_surface_field")[j, i] == pytest.approx(
        np.nanmax(surface["cable_nT"]), rel=1e-4)
    # The scalar anomaly is |B_total| - |B_earth|, from the same total field.
    e_norm = math.sqrt(sum(c * c for c in earth))
    total = e_norm * 10 ** surface["strength"]
    assert _node_grid(result, "area_surface_anomaly")[j, i] == pytest.approx(
        np.nanmax(np.abs(total - e_norm)), rel=1e-4)


def test_the_worst_heading_is_never_less_than_any_one_heading():
    worst = compute(_request(heading_mode="worst", heading_step=30.0))
    for angle in (0.0, 60.0, 150.0, 270.0):  # headings the 30° sweep evaluates
        fixed = compute(_request(cable_angle=angle))
        for key in ("area_seabed_angle", "area_surface_deviation", "area_seabed_width"):
            assert np.all(_node_grid(worst, key) >= _node_grid(fixed, key) - 1e-9), (key, angle)
    assert "area_surface_deviation_heading" in worst["plots"]
    headings = _node_grid(worst, "area_surface_deviation_heading")
    assert np.all((headings >= 0) & (headings < 360))


def test_land_and_shallow_water_are_left_out():
    spec = GridSpec(lon0=1.5, lat0=54.5, dlon=0.25, dlat=0.25, nx=9, ny=9)
    lon, lat = np.meshgrid(1.5 + 0.25 * np.arange(9), 54.5 + 0.25 * np.arange(9))
    # Land west of 2.4 E, 5 m of water up to 2.6 E, 80 m beyond.
    z = np.where(lon < 2.4, 20.0, np.where(lon < 2.6, -5.0, -80.0))
    relief = ArrayRelief(spec, z, {"name": "Test relief"})
    result = compute(_request(bathymetry="global", min_water_depth=10.0, resolution=0.25), relief)
    lons, _ = grid_axes(**BOUNDS, resolution=0.25)
    width = _node_grid(result, "area_seabed_width")
    dev = _node_grid(result, "area_surface_deviation")
    land = lons < 2.4
    shallow = (lons >= 2.4) & (lons < 2.6)
    deep = lons >= 2.6
    assert np.all(np.isnan(width[:, land]))
    assert np.all(np.isfinite(width[:, shallow]))
    assert np.all(np.isnan(dev[:, land | shallow]))
    assert np.all(np.isfinite(dev[:, deep]))
    assert result["results"]["water_depth_max_m"] == pytest.approx(80.0)


def test_without_a_water_depth_only_the_seabed_is_mapped():
    result = compute(_request(water_depth=None))
    assert "area_surface_deviation" not in result["plots"]
    assert "area_seabed_width" in result["plots"]


def test_too_many_points_and_bad_bounds_are_refused():
    big = compute(_request(lon0=-20, lon1=20, lat0=40, lat1=70, resolution=0.1))
    assert big["status"] == "error" and "limit" in big["message"]
    with pytest.raises(ValueError):
        _request(lon1=1.0)


def test_the_corridor_reach_matches_the_route_profile():
    req = _request(water_depth=None)
    result = compute(req)
    layout = fa.dc_layout("monopole", req.r_DC, None, 0, "opposite", None, None)
    conductors = [c[:3] for c in layout]
    k = 4 * np.pi * 1e-7 * req.I_DC / (2 * np.pi)
    m = GeoMag().calculate(55.5, 2.5, 0, _dec_year(DATE))
    threshold = 0.01 * math.sqrt(m.x**2 + m.y**2 + m.z**2) * 1e-9
    expected = auto_half_width(conductors, k, req.burial_depth, threshold,
                               fa.dc_outer_extent(conductors, req.r_DC))
    assert result["results"]["seabed_half_width_m"] == pytest.approx(expected)


def test_the_run_engine_takes_a_cable_and_a_wmm_grid():
    snapshot = {"params": {
        "cable_config": "bipole", "r_DC": "0.06", "I_DC": "1000", "cable_angle": "15",
        "buried": "true", "burial_depth": "1", "wmm_date": DATE,
    }}
    secondary = {"params": {"mode": "grid", "lon0": "2", "lon1": "3", "lat0": "55", "lat1": "56"}}
    endpoint, result = run_engine.build_single(
        "dc-area-map", snapshot, secondary,
        {"resolution": 0.5, "heading_mode": "worst", "heading_step": 45,
         "bathymetry": "none", "water_depth": 40},
    )
    assert endpoint == run_engine.ENDPOINT_DC_AREA_MAP
    assert result["status"] == "success"
    assert result["results"]["headings_evaluated"] == 8
    with pytest.raises(run_engine.RunError):
        run_engine.build_single("dc-area-map", snapshot, None, {})


def test_a_blank_date_is_recorded_as_the_day_the_run_used():
    snapshot = {"params": {
        "cable_config": "bipole", "r_DC": "0.06", "I_DC": "1000", "cable_angle": "15",
        "buried": "false", "wmm_date": "",
    }}
    secondary = {"params": {"mode": "grid", "lon0": "2", "lon1": "2.5", "lat0": "55", "lat1": "55.5"}}
    resolved: dict = {}
    run_engine.build_single(
        "dc-area-map", snapshot, secondary,
        {"resolution": 0.5, "heading_mode": "fixed", "bathymetry": "none", "water_depth": 40,
         "date": ""},
        resolved,
    )
    day, month, year = (int(part) for part in resolved["date"].split("/"))
    assert 2025 <= year <= 2100 and 1 <= month <= 12 and 1 <= day <= 31
