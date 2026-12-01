"""
Values at points: `POST /runs/{id}/points`.

The endpoint evaluates a stored HVAC or DC cross-section run's own model at
points the user lists, through the same path as the exact line export, so a
point and the end of a line through it must agree to the last digit. A point
inside a conductor comes back null in every column and flagged in `inside`.

SAFETY: `tests/__init__.py` redirects EM_DATA_DIR at a temp directory before
`api.local_projects` resolves its DB path, so nothing here can reach the real
development database.
"""

from __future__ import annotations

import json
import math
import uuid

import pytest
from fastapi.testclient import TestClient

from api import run_engine
from api.dc_bipole import DCBipoleParams
from api.hvac_nonmagnetic import HvacNonmagParams
from api.local_projects import get_db
from main import app

from . import TEST_DATA_DIR  # noqa: F401 — import for the EM_DATA_DIR side effect

BASE = "/api/local-projects"


@pytest.fixture(scope="module")
def client() -> TestClient:
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def project(client: TestClient) -> dict:
    response = client.post(f"{BASE}/", json={"name": "pytest points project"})
    assert response.status_code == 201, response.text
    created = response.json()
    yield created
    client.delete(f"{BASE}/{created['id']}")


def _hvac_params() -> dict:
    defaults = HvacNonmagParams()
    keys = ("p_c", "r_AC", "d_s", "R_s", "f", "I_AC", "s")
    return {key: str(getattr(defaults, key)) for key in keys}


def _dc_params() -> dict:
    defaults = DCBipoleParams()
    keys = ("r_DC", "cable_angle", "cable_slope", "I_DC",
            "B_earth_X", "B_earth_Y", "B_earth_Z")
    return {key: str(getattr(defaults, key)) for key in keys}


def _insert_run(project_id: str, *, analysis: str, params: dict,
                input_kind: str = "file") -> str:
    """A finished run written straight to the table: the endpoint reads only
    its analysis, kind, options and snapshot, never its stored plots."""
    run_id = uuid.uuid4().hex
    snapshot = {
        "kind": "file", "category": "cable", "name": "pytest cable",
        "tag": "pytest_cable", "magnetic": False, "params": params,
    }
    now = run_engine._now_iso()
    with get_db() as conn:
        conn.execute(
            """INSERT INTO runs (id, project_id, name, input_kind, input_id,
                                 input_label, analysis, options, input_snapshot,
                                 status, progress_done, progress_total, results,
                                 plots, plots_encoding, endpoint, duration_ms,
                                 created_at, started_at, finished_at)
               VALUES (?, ?, 'pytest points run', ?, 'f', 'l', ?, ?, ?,
                       'done', 1, 1, '{}', '{}', 'json', '', 100, ?, ?, ?)""",
            (run_id, project_id, input_kind, analysis,
             json.dumps({"mesh": "standard"}), json.dumps(snapshot), now, now, now),
        )
        conn.commit()
    return run_id


def _points(client: TestClient, project_id: str, run_id: str, points):
    return client.post(f"{BASE}/{project_id}/runs/{run_id}/points", json={"points": points})


def test_hvac_points_match_the_exact_line_export(client: TestClient, project: dict) -> None:
    run_id = _insert_run(project["id"], analysis="hvac-cross-section", params=_hvac_params())
    response = _points(client, project["id"], run_id, [[0.5, 0.0], [1.0, 0.25]])
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["count"] == 2
    assert body["x_m"] == [0.5, 1.0] and body["y_m"] == [0.0, 0.25]
    assert body["inside"] == [False, False]
    columns = {c["key"]: c for c in body["columns"]}
    assert {"B", "B_peak", "Bx", "By", "Bz", "E"} <= set(columns)
    assert all(math.isfinite(v) and v > 0 for v in columns["B"]["values"])
    assert columns["B"]["unit"] == "µT" and columns["E"]["unit"] == "V/m"

    line = client.post(
        f"{BASE}/{project['id']}/runs/{run_id}/line",
        json={"x0": 0.5, "y0": 0.0, "x1": 1.0, "y1": 0.25, "samples": 2},
    ).json()
    for column in line["columns"]:
        assert columns[column["key"]]["values"] == column["values"]


def test_a_point_inside_the_cable_is_null_and_flagged(client: TestClient, project: dict) -> None:
    run_id = _insert_run(project["id"], analysis="hvac-cross-section", params=_hvac_params())
    body = _points(client, project["id"], run_id, [[0.0, 0.0], [0.5, 0.0]]).json()
    assert body["inside"] == [True, False]
    for column in body["columns"]:
        assert column["values"][0] is None
        assert column["values"][1] is not None


def test_dc_points_flag_a_conductor_and_report_every_quantity(
    client: TestClient, project: dict
) -> None:
    params = _dc_params()
    run_id = _insert_run(project["id"], analysis="dc-cross-section", params=params)
    r_dc = float(params["r_DC"])
    # The default bipole is two touching conductors centred at x = ±r_DC.
    body = _points(client, project["id"], run_id, [[r_dc, 0.0], [0.0, 1.0]]).json()
    assert body["inside"] == [True, False]
    columns = {c["key"]: c for c in body["columns"]}
    assert {"B", "Bx", "By", "B_total", "log_ratio", "angle"} <= set(columns)
    assert all(column["values"][0] is None for column in body["columns"])
    assert 0.0 <= columns["angle"]["values"][1] <= 180.0


def test_more_points_than_the_limit_are_refused(client: TestClient, project: dict) -> None:
    run_id = _insert_run(project["id"], analysis="hvac-cross-section", params=_hvac_params())
    too_many = [[0.5, 0.001 * i] for i in range(run_engine.POINTS_MAX + 1)]
    response = _points(client, project["id"], run_id, too_many)
    assert response.status_code == 400
    assert str(run_engine.POINTS_MAX) in response.json()["detail"]
    # The limit itself is allowed.
    at_limit = too_many[: run_engine.POINTS_MAX]
    assert _points(client, project["id"], run_id, at_limit).status_code == 200


@pytest.mark.parametrize("points", [[], [["x", 0.0]], {"x": 1}])
def test_a_body_that_is_not_a_list_of_numbers_is_refused(
    client: TestClient, project: dict, points
) -> None:
    run_id = _insert_run(project["id"], analysis="hvac-cross-section", params=_hvac_params())
    assert _points(client, project["id"], run_id, points).status_code == 422


@pytest.mark.parametrize("points", [[[1.0, 2.0, 3.0]], [[1.0]]])
def test_a_point_that_is_not_a_pair_is_refused(client: TestClient, project: dict, points) -> None:
    run_id = _insert_run(project["id"], analysis="hvac-cross-section", params=_hvac_params())
    response = _points(client, project["id"], run_id, points)
    assert response.status_code == 400
    assert "pair" in response.json()["detail"]


@pytest.mark.parametrize("token", ["NaN", "Infinity"])
def test_a_non_finite_point_is_refused_in_words(client: TestClient, project: dict, token: str) -> None:
    # Python's JSON reader accepts these tokens; the answer must still be JSON.
    run_id = _insert_run(project["id"], analysis="hvac-cross-section", params=_hvac_params())
    response = client.post(
        f"{BASE}/{project['id']}/runs/{run_id}/points",
        content=f'{{"points": [[0.5, 0.0], [{token}, 0.0]]}}',
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 400
    assert response.json()["detail"] == "Point 2 must be finite numbers"


def test_a_run_that_is_not_a_cross_section_is_refused(client: TestClient, project: dict) -> None:
    run_id = _insert_run(project["id"], analysis="wmm-grid-map", params={"lat0": "50"})
    response = _points(client, project["id"], run_id, [[0.5, 0.0]])
    assert response.status_code == 400
    assert "cross-section" in response.json()["detail"]


def test_a_batch_run_is_refused(client: TestClient, project: dict) -> None:
    run_id = _insert_run(
        project["id"], analysis="batch-sweep", params=_dc_params(), input_kind="batch",
    )
    response = _points(client, project["id"], run_id, [[0.5, 0.0]])
    assert response.status_code == 400
    assert "single-file" in response.json()["detail"]


def test_a_missing_run_is_a_404(client: TestClient, project: dict) -> None:
    assert _points(client, project["id"], uuid.uuid4().hex, [[0.5, 0.0]]).status_code == 404


def test_the_engine_refuses_points_outside_its_contract() -> None:
    snapshot = {"params": _hvac_params()}
    with pytest.raises(run_engine.RunError):
        run_engine.point_values("hvac-cross-section", snapshot, {}, [])
    with pytest.raises(run_engine.RunError):
        run_engine.point_values("hvac-cross-section", snapshot, {}, [(0.5, math.inf)])
    with pytest.raises(run_engine.RunError):
        run_engine.point_values("dc-route-profile", snapshot, {}, [(0.5, 0.0)])
