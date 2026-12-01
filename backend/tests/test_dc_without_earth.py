"""
A DC cable without the background geomagnetic field (`include_earth`).

Switched off, the cross-section computes the cable's own field alone: its map,
its profiles, the reach of each |B| level and the seabed widths at them, and
`max_cable_uT`. Those outputs must equal the same outputs of a run with the
field switched on to the last digit (the Earth field never enters them), and
nothing that compares the cable's field with the Earth's may be returned, not
even as a placeholder. A file without the key behaves exactly as before.
Analyses that need the Earth's field refuse a cable without it, and so does a
location batch.

SAFETY: `tests/__init__.py` redirects EM_DATA_DIR at a temp directory before
`api.local_projects` resolves its DB path, so nothing here can reach the real
development database.
"""

from __future__ import annotations

import json
import uuid

import pytest
from fastapi.testclient import TestClient

from api import param_defs, run_engine
from api.dc_bipole import DCBipoleParams, compute, line_values
from api.local_projects import get_db
from main import app

from . import TEST_DATA_DIR  # noqa: F401 — import for the EM_DATA_DIR side effect

BASE = "/api/local-projects"

#: Plots and results that depend only on the cable's own field.
CABLE_PLOTS = {"cable_field", "radial_profile", "seabed_profile", "field_above"}
CABLE_RESULTS = {
    "max_cable_uT", "min_cable_uT", "r_max_m", "distance_to_level_uT", "mesh_preset",
    "mesh_nodes", "cable_config", "pole_spacing_m", "circuit_separation_m",
    "burial_depth_m", "max_cable_seabed_uT", "worst_distance_to_level_uT",
    "worst_direction_to_level_uT", "worst_search_m", "seabed_width_uT",
    "seabed_exposure", "water_column", "water_depth_m",
}

#: Outputs that compare the cable's field with the Earth's.
EARTH_PLOTS = {
    "perturbation", "angle_perturbation", "anomaly_nT", "scalar_anomaly",
    "scalar_anomaly_gradient", "seabed_angle_profile", "field_above_angle", "heading_rose",
}
EARTH_RESULTS = {
    "earth_field_nT", "max_anomaly_nT", "max_angle_deg", "max_angle_seabed_deg",
    "field_declination_deg", "field_inclination_deg", "field_cable_horizontal_angle_deg",
    "field_cable_acute_angle_deg", "field_cable_angle_3d_deg", "field_parallel_nT",
    "field_perpendicular_nT", "field_vertical_nT", "cable_heading_deg",
    "max_scalar_anomaly_nT", "min_scalar_anomaly_nT", "worst_distance_to_level_nT",
    "worst_direction_to_level_nT", "angle_threshold_deg", "seabed_angle_width_m",
    "seabed_width_nT", "rose_angle_worst_heading_deg", "rose_deviation_worst_deg",
}


def _params(**over) -> DCBipoleParams:
    base = {"mesh": "standard", "buried": True, "burial_depth": 1.2, "water_depth": 20.0,
            "cable_angle": 40.0, "cable_slope": 3.0}
    base.update(over)
    return DCBipoleParams(**base)


@pytest.fixture(scope="module")
def both() -> tuple[dict, dict]:
    return compute(_params()), compute(_params(include_earth=False))


def test_off_returns_only_the_cable_field_outputs(both) -> None:
    on, off = both
    assert off["status"] == "success"
    assert set(off["plots"]) == CABLE_PLOTS
    assert set(off["results"]) == CABLE_RESULTS | {"earth_field_included"}
    assert off["results"]["earth_field_included"] is False
    assert not EARTH_PLOTS & set(off["plots"])
    assert not EARTH_RESULTS & set(off["results"])
    # On, every one of them is there and the flag is not.
    assert EARTH_PLOTS <= set(on["plots"])
    assert "earth_field_included" not in on["results"]


def test_the_cable_field_outputs_equal_the_on_run_exactly(both) -> None:
    on, off = both
    for key in CABLE_PLOTS:
        assert off["plots"][key] == on["plots"][key], key
    for key in CABLE_RESULTS - {"seabed_exposure", "water_column"}:
        assert off["results"][key] == on["results"][key], key
    # The exposure tables keep only their |B| group, identical to the on run's.
    for block in ("seabed_exposure", "water_column"):
        off_block, on_block = off["results"][block], on["results"][block]
        assert [g["key"] for g in off_block["groups"]] == ["B"]
        assert off_block["groups"][0] == on_block["groups"][0]
        assert {k: v for k, v in off_block.items() if k != "groups"} == {
            k: v for k, v in on_block.items() if k != "groups"}


def test_off_ignores_the_earth_field_and_the_cable_direction() -> None:
    a = compute(_params(include_earth=False))
    b = compute(_params(include_earth=False, B_earth_X=0.0, B_earth_Y=0.0, B_earth_Z=0.0,
                        cable_angle=200.0, cable_slope=-10.0))
    assert a == b


def test_a_file_without_the_key_includes_the_earth_field() -> None:
    assert param_defs.include_earth({}) is True
    assert param_defs.include_earth({"include_earth": ""}) is True
    assert param_defs.include_earth({"include_earth": "true"}) is True
    assert param_defs.include_earth({"include_earth": "false"}) is False
    assert param_defs.include_earth({"include_earth": False}) is False
    assert DCBipoleParams().include_earth is True

    params = {"cable_config": "bipole", "r_DC": "0.06", "I_DC": "1000", "cable_angle": "15",
              "B_earth_X": "9578", "B_earth_Y": "2588", "B_earth_Z": "53601"}
    options = {"mesh": "standard"}
    _, old = run_engine.build_single("dc-cross-section", {"params": params}, None, options)
    _, on = run_engine.build_single(
        "dc-cross-section", {"params": {**params, "include_earth": "true"}}, None, options)
    assert old == on
    assert "perturbation" in old["plots"] and "earth_field_included" not in old["results"]


def test_off_needs_no_earth_field_or_direction_in_the_file() -> None:
    params = {"cable_config": "monopole", "r_DC": "0.06", "I_DC": "1000",
              "include_earth": "false", "cable_angle": "", "B_earth_X": "not a number"}
    _, result = run_engine.build_single(
        "dc-cross-section", {"params": params}, None, {"mesh": "standard"})
    assert result["status"] == "success"
    assert result["results"]["earth_field_included"] is False
    assert not EARTH_PLOTS & set(result["plots"])


def test_line_values_off_are_the_cable_columns_only() -> None:
    xs, ys = [0.3, 0.5, 1.0], [0.0, 0.4, -0.2]
    on = line_values(_params(), xs, ys)
    off = line_values(_params(include_earth=False), xs, ys)
    assert [c["key"] for c in off] == ["B", "Bx", "By"]
    assert off == on[:3]


@pytest.mark.parametrize("analysis, secondary", [
    ("dc-route-profile", {"params": {"mode": "line", "coordinates": "2,55\n2.1,55.1"}}),
    ("dc-area-map", {"params": {"mode": "grid", "lon0": "2", "lon1": "3",
                                "lat0": "55", "lat1": "56"}}),
])
def test_analyses_that_need_the_earth_field_refuse_a_cable_without_it(analysis, secondary):
    snapshot = {"params": {"cable_config": "bipole", "r_DC": "0.06", "I_DC": "1000",
                           "cable_angle": "15", "include_earth": "false"}}
    with pytest.raises(run_engine.RunError) as caught:
        run_engine.build_single(analysis, snapshot, secondary, {})
    assert str(caught.value) == param_defs.EARTH_FIELD_REQUIRED
    assert "background geomagnetic field" in str(caught.value)


# ── Through the API ─────────────────────────────────────────────────


@pytest.fixture(scope="module")
def client() -> TestClient:
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def project(client: TestClient) -> dict:
    response = client.post(f"{BASE}/", json={"name": "pytest no earth field"})
    assert response.status_code == 201, response.text
    created = response.json()
    yield created
    client.delete(f"{BASE}/{created['id']}")


def _insert_run(project_id: str, params: dict) -> str:
    run_id = uuid.uuid4().hex
    snapshot = {"kind": "file", "category": "cable", "name": "pytest cable",
                "tag": "pytest_cable", "params": params}
    now = run_engine._now_iso()
    with get_db() as conn:
        conn.execute(
            """INSERT INTO runs (id, project_id, name, input_kind, input_id,
                                 input_label, analysis, options, input_snapshot,
                                 status, progress_done, progress_total, results,
                                 plots, plots_encoding, endpoint, duration_ms,
                                 created_at, started_at, finished_at)
               VALUES (?, ?, 'pytest run', 'file', 'f', 'l', 'dc-cross-section', ?, ?,
                       'done', 1, 1, '{}', '{}', 'json', '', 100, ?, ?, ?)""",
            (run_id, project_id, json.dumps({"mesh": "standard"}), json.dumps(snapshot),
             now, now, now),
        )
        conn.commit()
    return run_id


def _dc_file_params(include: str) -> dict:
    return {"cable_config": "bipole", "r_DC": "0.06", "I_DC": "1000", "cable_angle": "15",
            "cable_slope": "0", "B_earth_X": "9578", "B_earth_Y": "2588",
            "B_earth_Z": "53601", "include_earth": include}


def test_the_line_and_points_endpoints_off(client: TestClient, project: dict) -> None:
    off_id = _insert_run(project["id"], _dc_file_params("false"))
    on_id = _insert_run(project["id"], _dc_file_params("true"))
    line_body = {"x0": 0.3, "y0": 0.0, "x1": 1.0, "y1": 0.5, "samples": 5}
    off_line = client.post(f"{BASE}/{project['id']}/runs/{off_id}/line", json=line_body)
    on_line = client.post(f"{BASE}/{project['id']}/runs/{on_id}/line", json=line_body)
    assert off_line.status_code == 200, off_line.text
    off_columns = off_line.json()["columns"]
    assert [c["key"] for c in off_columns] == ["B", "Bx", "By"]
    assert off_columns == on_line.json()["columns"][:3]

    points = client.post(f"{BASE}/{project['id']}/runs/{off_id}/points",
                         json={"points": [[0.06, 0.0], [0.0, 1.0]]})
    assert points.status_code == 200, points.text
    body = points.json()
    assert [c["key"] for c in body["columns"]] == ["B", "Bx", "By"]
    assert body["inside"] == [True, False]


def test_a_location_batch_needs_the_earth_field(client: TestClient, project: dict) -> None:
    created = client.post(f"{BASE}/{project['id']}/files",
                          json={"category": "cable", "sub_type": "dc_bipole"})
    assert created.status_code in (200, 201), created.text
    file_id = created.json()["id"]
    saved = client.put(f"{BASE}/{project['id']}/files/{file_id}/data", json={
        "name": "No earth", "tag": "no_earth",
        "params": {**_dc_file_params("false"), "wmm_date": "01/06/2026"},
    })
    assert saved.status_code == 200, saved.text
    response = client.post(f"{BASE}/{project['id']}/batches", json={
        "parent_file_id": file_id, "name": "Route", "tag": "route_batch",
        "cable_model_type": "dc_bipole", "batch_mode": "location",
        "sweep_parameters": [],
        "location_config": {"waypoints": [{"lat": 55, "lng": 2}, {"lat": 55.1, "lng": 2.1}],
                            "total_points": 3},
    })
    assert response.status_code == 400, response.text
    assert "background geomagnetic field" in response.json()["detail"]
