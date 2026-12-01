"""
Route profile extras: installation along the route, a sensor level, the
scalar anomaly ΔF and the summary by distance.

Each one is the route profile's own maths at another height or over another
set of samples, so the checks compare against ``section_values`` at the same
points, or against sums over the stored samples.
"""

import math

import numpy as np
import pytest

from api import run_engine
from api.cable_3d import Cable3DRequest, compute, parse_cover_segments, section_values
from calculations import field_analysis as fa
from calculations.relief import ArrayRelief, GridSpec

NORTH = [[2.0, 55.0], [2.0, 55.2]]  # due north, about 22 km


def _flat(depth, name="Test sea"):
    spec = GridSpec(lon0=1.0, lat0=54.0, dlon=0.05, dlat=0.05, nx=81, ny=81)
    return ArrayRelief(spec, np.full((81, 81), -float(depth)), {"name": name})


def _run(relief=None, **kwargs):
    kwargs.setdefault("route_coords", NORTH)
    kwargs.setdefault("step_size", 250)
    kwargs.setdefault("date", "08/10/2026")
    out = compute(Cable3DRequest(**kwargs), relief)
    assert out["status"] == "success", out.get("message")
    return out


def _column(plot, i):
    return np.array([np.nan if row[i] is None else row[i] for row in plot["z"]], dtype=float)


def _frame(point):
    return (point["bearing_deg"], point["slope_deg"],
            (point["earth_n_nT"], point["earth_e_nT"], point["earth_d_nT"]))


# ── Installation stretches ─────────────────────────────────────────────────

def test_installation_text_is_parsed_in_any_spelling():
    rows = parse_cover_segments(
        "# km from, km to, kind, depth\n5, 8, rock berm, 1.2\n0,2,Buried,1.5\n2\t3\tsurface-laid\n"
    )
    assert rows == [
        {"from_km": 0.0, "to_km": 2.0, "kind": "buried", "depth_m": 1.5},
        {"from_km": 2.0, "to_km": 3.0, "kind": "surface", "depth_m": 0.0},
        {"from_km": 5.0, "to_km": 8.0, "kind": "berm", "depth_m": 1.2},
    ]
    kinds = [r["kind"] for r in parse_cover_segments("0,2,buried,1.5\n2,3,surface\n5,8,rock,1")]
    assert kinds == ["buried", "surface", "berm"]
    for bad in ("2, 1, buried, 1", "0, 1, trench-ish, 1", "0, 1, buried", "0, 1, buried, -1"):
        with pytest.raises(ValueError):
            parse_cover_segments(bad)
    assert parse_cover_segments("  \n# nothing\n") is None


def test_each_stretch_measures_the_seabed_at_its_own_cover():
    segments = "0, 6, buried, 2.5\n6, 12, surface\n12, 18, berm, 1.0"
    out = _run(cover_segments=segments, buried=True, burial_depth=1.0, cable_config="monopole")
    layout = fa.dc_layout("monopole", 0.06)
    bottom = min(cy - r for _cx, cy, _s, r in layout)
    xs = np.array(out["plots"]["corridor_seabed_angle"]["y"], dtype=float)
    expected_level = {"buried": 2.5, "surface": bottom, "berm": bottom + 1.0}
    seen = set()
    for point in out["points"]:
        km = point["distance_m"] / 1000.0
        kind = "buried" if km <= 6 else "surface" if km <= 12 else "berm" if km <= 18 else "default"
        if kind == "default" or abs(km - 6) < 0.3 or abs(km - 12) < 0.3 or abs(km - 18) < 0.3:
            continue
        assert point["cover_kind"] == kind
        assert point["seabed_level_m"] == pytest.approx(expected_level[kind])
        seen.add(kind)
    assert seen == {"buried", "surface", "berm"}

    # A column of the seabed map is section_values at that sample's level.
    x_km = np.array(out["plots"]["corridor_seabed_angle"]["x"], dtype=float)
    points = out["points"]
    for target in (3.0, 9.0, 15.0):
        i = int(np.argmin(np.abs(x_km - target)))
        point = min(points, key=lambda p: abs(p["distance_m"] / 1000.0 - x_km[i]))
        if abs(point["distance_m"] / 1000.0 - x_km[i]) > 1e-6:
            continue
        values = section_values(layout, 1000.0, *_frame(point), xs,
                                np.full(xs.size, point["seabed_level_m"]))
        assert np.allclose(values["angle"], _column(out["plots"]["corridor_seabed_angle"], i),
                           rtol=1e-6, atol=1e-9, equal_nan=True)
    # Right above the cable, burial keeps the seabed further from it than lying
    # on the seabed does (a few metres barely change the width ~80 m out).
    largest = {p["cover_kind"]: p["seabed_max_angle_deg"] for p in points}
    assert largest["buried"] < largest["berm"] < largest["surface"]
    # Past the last stretch the file's own burial applies.
    tail_km = out["results"]["total_distance_km"] - 18.0
    assert out["results"]["buried_km"] == pytest.approx(6.0 + tail_km, abs=0.3)
    assert out["results"]["surface_laid_km"] == pytest.approx(6.0, abs=0.3)
    assert out["results"]["berm_km"] == pytest.approx(6.0, abs=0.3)
    assert "route_cover" in out["plots"]
    assert out["results"]["explorer"]["variable_cover"] is True


def test_a_berm_or_burial_that_leaves_the_cable_exposed_is_refused():
    for segments in ("0, 5, buried, 0.03", "0, 5, berm, 0.05"):
        out = compute(Cable3DRequest(route_coords=NORTH, step_size=500, date="08/10/2026",
                                     cover_segments=segments))
        assert out["status"] == "error"
        assert "0-5 km" in out["message"]


def test_without_stretches_nothing_changes():
    plain = _run(buried=True, burial_depth=1.5)
    empty = _run(buried=True, burial_depth=1.5, cover_segments="# none yet\n")
    assert plain["plots"]["corridor_seabed_angle"]["z"] == empty["plots"]["corridor_seabed_angle"]["z"]
    assert "route_cover" not in empty["plots"]
    assert empty["results"]["explorer"]["variable_cover"] is False


# ── The scalar anomaly ─────────────────────────────────────────────────────

def test_the_anomaly_is_the_change_in_total_field_intensity():
    out = _run(_flat(40), buried=True, burial_depth=1.0, cable_config="monopole")
    xs = np.array(out["plots"]["corridor_surface_anomaly"]["y"], dtype=float)
    point = out["points"][len(out["points"]) // 2]
    values = section_values(fa.dc_layout("monopole", 0.06), 1000.0, *_frame(point), xs,
                            np.full(xs.size, point["surface_height_m"]))
    earth = math.sqrt(point["earth_n_nT"] ** 2 + point["earth_e_nT"] ** 2 + point["earth_d_nT"] ** 2)
    total = earth * 10 ** values["strength"]
    assert np.allclose(values["anomaly"], total - earth, rtol=1e-9, atol=1e-6)
    assert point["surface_max_anomaly_nT"] == pytest.approx(np.nanmax(np.abs(values["anomaly"])), rel=1e-4)
    # Far from the cable the anomaly is close to the cable field's component along the Earth's.
    assert "route_anomaly" in out["plots"]
    assert out["results"]["seabed_max_anomaly_nT"] > out["results"]["surface_max_anomaly_nT"]


# ── A sensor level ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("reference, offset, expected_above_seabed", [
    ("seabed", 5.0, 5.0),
    ("surface", 10.0, 30.0),
])
def test_a_sensor_level_is_measured_like_the_sea_surface(reference, offset, expected_above_seabed):
    out = _run(_flat(40), buried=True, burial_depth=1.0, sensor_height=offset,
               sensor_reference=reference)
    point = out["points"][3]
    assert point["sensor_height_m"] == pytest.approx(1.0 + expected_above_seabed)
    xs = np.array(out["plots"]["corridor_sensor_deviation"]["y"], dtype=float)
    values = section_values(fa.dc_layout("bipole", 0.06), 1000.0, *_frame(point), xs,
                            np.full(xs.size, point["sensor_height_m"]))
    assert point["sensor_max_deviation_deg"] == pytest.approx(
        np.nanmax(np.abs(values["deviation"])), rel=1e-4)
    for key in ("corridor_sensor_angle", "corridor_sensor_field", "corridor_sensor_anomaly",
                "route_sensor_field"):
        assert key in out["plots"]
    explorer = out["results"]["explorer"]
    assert explorer["has_sensor"] is True and explorer["sensor_reference"] == reference
    # A sensor nearer the cable sees more than the surface does.
    if reference == "seabed":
        assert out["results"]["sensor_max_deviation_deg"] > out["results"]["surface_max_deviation_deg"]


def test_a_sensor_above_the_water_has_no_results():
    out = _run(_flat(20), sensor_height=50.0)
    assert "corridor_sensor_deviation" not in out["plots"]
    assert "not inside the water" in out["results"]["sensor_note"]


# ── The summary by distance ────────────────────────────────────────────────

def test_the_summary_adds_up_to_the_route():
    out = _run(_flat(40), buried=True, burial_depth=1.0, summary_bin_km=5)
    results = out["results"]
    rows = results["km_summary"]
    total_km = results["total_distance_km"]
    assert len(rows) == math.ceil(total_km / 5)
    assert rows[0]["from_km"] == 0 and rows[-1]["to_km"] == pytest.approx(total_km, rel=1e-6)
    assert sum(r["area_m2"] for r in rows) == pytest.approx(results["disturbed_area_m2"], rel=1e-4)
    assert sum(r["disturbed_m"] for r in rows) / 1000 == pytest.approx(
        results["disturbed_length_km"], rel=1e-4)
    assert max(r["width_max_m"] for r in rows) == pytest.approx(results["seabed_width_max_m"], rel=1e-5)
    assert 0 <= results["disturbed_share_pct"] <= 100
    assert all(r["installation"] == "buried" for r in rows)
    assert rows[0]["water_depth_min_m"] == pytest.approx(40.0, rel=1e-6)


def test_a_long_route_gets_longer_stretches():
    from api import cable_3d
    old = cable_3d.MAX_SUMMARY_ROWS
    cable_3d.MAX_SUMMARY_ROWS = 4
    try:
        out = _run(summary_bin_km=1)
    finally:
        cable_3d.MAX_SUMMARY_ROWS = old
    assert out["results"]["summary_bin_km"] > 1
    assert len(out["results"]["km_summary"]) <= 4


# ── Through the run engine ─────────────────────────────────────────────────

def test_the_engine_passes_installation_and_sensor_options():
    snapshot = {"params": {"cable_config": "bipole", "r_DC": "0.06", "I_DC": "1000",
                           "cable_angle": "0", "buried": "true", "burial_depth": "1",
                           "wmm_date": "08/10/2026"}}
    secondary = {"params": {"waypoints": "2.0,55.0\n2.0,55.2"}}
    _, result = run_engine.build_single(
        "dc-route-profile", snapshot, secondary,
        {"step_size": 500, "bathymetry": "none", "water_depth": "30",
         "cover_segments": "0, 10, surface", "sensor_height": "3", "sensor_reference": "seabed"},
    )
    assert result["status"] == "success"
    assert result["results"]["surface_laid_km"] == pytest.approx(10.0, abs=0.6)
    assert result["results"]["sensor_level"] == "3 m above the seabed"
    stored = run_engine.route_points("dc-route-profile", result)
    assert {"cover_kind", "seabed_level_m", "sensor_max_deviation_deg"} <= set(stored[0])
