"""
Project-level tools: the runs summary, the example project and import checks.

* **Runs summary** `GET /{pid}/runs/summary` lists every run with the light
  columns plus the headline numbers of its `results`, and never sends the
  bulky parts of `results` (route points, batch series) or the plots.
* **Example project** `POST /example` creates the North Sea project with one
  file of each kind, stored as the forms store them, and starts its runs
  through the ordinary run engine; the runs finish without errors.
* **Import** a document with no project in it is refused with a readable
  message instead of becoming an empty project called "Imported".

SAFETY: `tests/__init__.py` points EM_DATA_DIR at a temp directory before any
`api` module is imported, so nothing here touches the development database.
"""

from __future__ import annotations

import json
import time
import uuid

import pytest
from fastapi.testclient import TestClient

from api import example_project, run_engine
from api.bathymetry import world_relief
from api.local_projects import get_db
from main import app

from . import TEST_DATA_DIR  # noqa: F401 — import for the EM_DATA_DIR side effect

BASE = "/api/local-projects"
POLL_TIMEOUT_S = 120.0


@pytest.fixture(scope="module")
def client() -> TestClient:
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def project(client: TestClient) -> dict:
    response = client.post(f"{BASE}/", json={"name": "pytest summary project"})
    assert response.status_code == 201, response.text
    created = response.json()
    yield created
    client.delete(f"{BASE}/{created['id']}")


def _insert_run(project_id: str, analysis: str, results, *, input_kind: str = "file",
                name: str = "stored run", created_at: str | None = None) -> str:
    run_id = uuid.uuid4().hex
    with get_db() as conn:
        conn.execute(
            """INSERT INTO runs (id, project_id, name, input_kind, input_id, input_label,
                                 analysis, options, input_snapshot, status, progress_done,
                                 progress_total, results, plots, plots_encoding,
                                 created_at, finished_at)
               VALUES (?, ?, ?, ?, 'f', 'Cable A', ?, '{"mesh": "fine"}', '{}', 'done', 1, 1,
                       ?, ?, 'json', ?, ?)""",
            (run_id, project_id, name, input_kind, analysis,
             results if isinstance(results, str) or results is None else json.dumps(results),
             json.dumps({"big": {"type": "line", "x": list(range(50))}}),
             created_at or run_engine._now_iso(), run_engine._now_iso()),
        )
        conn.commit()
    return run_id


# ── Runs summary ────────────────────────────────────────────────────

def test_summary_lists_headline_numbers_without_the_bulky_parts(
    client: TestClient, project: dict,
) -> None:
    pid = project["id"]
    hvac = _insert_run(pid, "hvac-cross-section", {
        "max_bfield_uT": 41.5, "max_efield_Vm": 0.002,
        "distance_to_level_uT": {"1.0": 2.5, "10.0": 0.4, "100.0": None},
        "mesh_preset": "fine", "b_norm_definition": "a long explanation",
    }, created_at="2026-01-01T00:00:00+00:00")
    route = _insert_run(pid, "dc-route-profile", {
        "seabed_width_max_m": 12.0, "surface_max_deviation_deg": 0.8,
        "seabed_max_angle_deg": 30.0, "total_distance_km": 650.0,
        "points": [{"lon": 1.0, "lat": 52.0}] * 500,
        "explorer": {"layout": [[0, 0, 1, 0.06]]},
    }, created_at="2026-01-02T00:00:00+00:00")
    batch = _insert_run(pid, "batch-sweep", {
        "total": 9, "done": 9, "failed": 0, "peak_b_max": 80.0, "peak_b_min": 10.0,
        "series": [{"run_number": i} for i in range(9)],
    }, input_kind="batch", created_at="2026-01-03T00:00:00+00:00")

    response = client.get(f"{BASE}/{pid}/runs/summary")
    assert response.status_code == 200, response.text
    rows = response.json()
    assert [r["id"] for r in rows] == [batch, route, hvac]  # newest first

    by_id = {r["id"]: r for r in rows}
    assert by_id[hvac]["summary"] == {
        "max_bfield_uT": 41.5, "max_efield_Vm": 0.002,
        "distance_to_level_uT": {"1.0": 2.5, "10.0": 0.4, "100.0": None},
        "mesh_preset": "fine",
    }
    assert by_id[route]["summary"] == {
        "seabed_width_max_m": 12.0, "surface_max_deviation_deg": 0.8,
        "seabed_max_angle_deg": 30.0, "total_distance_km": 650.0,
    }
    assert by_id[batch]["summary"]["total"] == 9
    assert by_id[batch]["summary"]["peak_b_max"] == 80.0
    assert "series" not in by_id[batch]["summary"]

    for row in rows:
        # The light columns the tree uses, and nothing heavy.
        assert row["options"] == {"mesh": "fine"}
        assert row["input_label"] == "Cable A"
        for heavy in ("plots", "results", "input_snapshot"):
            assert heavy not in row


def test_summary_survives_runs_without_results(client: TestClient, project: dict) -> None:
    pid = project["id"]
    empty = _insert_run(pid, "dc-cross-section", None)
    corrupt = _insert_run(pid, "dc-cross-section", "{not json")
    rows = {r["id"]: r for r in client.get(f"{BASE}/{pid}/runs/summary").json()}
    assert rows[empty]["summary"] == {}
    assert rows[corrupt]["summary"] == {}


def test_summary_is_not_read_as_a_run_id(client: TestClient, project: dict) -> None:
    """`/runs/summary` must not fall through to `GET /runs/{run_id}` (a 404)."""
    response = client.get(f"{BASE}/{project['id']}/runs/summary")
    assert response.status_code == 200
    assert response.json() == []


# ── Example project ─────────────────────────────────────────────────

def _wait_for_runs(client: TestClient, pid: str, run_ids: list[str]) -> list[dict]:
    deadline = time.monotonic() + POLL_TIMEOUT_S
    while time.monotonic() < deadline:
        rows = client.get(f"{BASE}/{pid}/runs").json()
        mine = [r for r in rows if r["id"] in run_ids]
        if len(mine) == len(run_ids) and all(r["status"] in run_engine.TERMINAL_STATES for r in mine):
            return mine
        time.sleep(0.25)
    pytest.fail(f"example runs did not finish: {[(r['name'], r['status']) for r in mine]}")


def test_example_project_creates_its_files_and_runs(client: TestClient) -> None:
    response = client.post(f"{BASE}/example")
    assert response.status_code == 201, response.text
    created = response.json()
    pid = created["id"]
    try:
        assert created["name"].startswith("Example project")
        names = {p["id"]: p["name"] for p in client.get(f"{BASE}/").json()}
        assert names[pid] == created["name"]

        files = client.get(f"{BASE}/{pid}/files").json()
        by_name = {f["name"]: f for f in files}
        with_relief = world_relief() is not None
        expected = {
            "HVAC export cable": ("cable", "hvac"),
            "HVAC armoured array cable": ("cable", "hvac"),
            "DC bipole": ("cable", "dc_bipole"),
            "DC monopole with return": ("cable", "dc_bipole"),
            "North Sea route": ("wmm", "line"),
            "North Sea": ("wmm", "grid"),
        }
        if with_relief:
            expected["North Sea seabed"] = ("bathymetry", None)
        assert {n: (by_name[n]["category"], by_name[n]["sub_type"]) for n in by_name} == expected

        def data(name: str) -> dict:
            got = client.get(f"{BASE}/{pid}/files/{by_name[name]['id']}/data")
            assert got.status_code == 200
            return got.json()

        hvac = data("HVAC export cable")
        assert hvac["tag"] == "hvac_export_cable" and hvac["magnetic"] is False
        assert hvac["params"]["p_c"] == "2.75" and hvac["params"]["f"] == "50"
        assert hvac["params"]["s"] == "0.1046" and hvac["params"]["I_AC"] == "1135"
        assert "R_h" not in hvac["params"]
        assert all(isinstance(v, str) for v in hvac["params"].values())
        array = data("HVAC armoured array cable")
        assert array["tag"] == "hvac_armoured_array_cable" and array["magnetic"] is True
        assert array["params"]["sigma"] == "4030000"
        assert (array["params"]["s"], array["params"]["I_AC"]) == ("0.0621", "838")
        assert (array["params"]["mu_r_real"], array["params"]["mu_r_imag"]) == ("600", "-350")

        monopole = data("DC monopole with return")["params"]
        assert monopole["cable_config"] == "monopole_return"
        assert (monopole["lat"], monopole["lng"]) == ("56.4", "5.2")
        assert float(monopole["B_earth_Z"]) > 40000  # looked up at 56.4 N, not the default site
        assert data("DC bipole")["params"]["cable_config"] == "bipole"

        route = data("North Sea route")["params"]
        assert route["mode"] == "line"
        assert route["waypoints"].splitlines()[0] == "1.7500,52.9500"
        assert len(route["waypoints"].splitlines()) == 6
        assert route["n_points"] == "200"

        grid = data("North Sea")["params"]
        assert grid["mode"] == "grid"
        assert (grid["lon0"], grid["lon1"], grid["lat0"], grid["lat1"]) == ("0", "8", "52", "59")

        runs = _wait_for_runs(client, pid, created["runs"])
        analyses = sorted(r["analysis"] for r in runs)
        expected_analyses = ["dc-cross-section", "dc-route-profile", "hvac-cross-section",
                             "hvac-cross-section", "wmm-grid-map"]
        if with_relief:
            expected_analyses.insert(0, "bathymetry-map")
        assert analyses == expected_analyses
        failed = [(r["name"], r["error_message"]) for r in runs if r["status"] != "done"]
        assert not failed

        route_run = next(r for r in runs if r["analysis"] == "dc-route-profile")
        assert route_run["input_id"] == by_name["DC monopole with return"]["id"]
        assert route_run["secondary_input_id"] == by_name["North Sea route"]["id"]
        assert route_run["name"] == "DC monopole with return: Route profile 1"

        summary = {r["analysis"]: r["summary"] for r in
                   client.get(f"{BASE}/{pid}/runs/summary").json()}
        assert summary["dc-cross-section"]["max_cable_uT"] > 0
        assert summary["dc-route-profile"]["total_distance_km"] > 600
        assert summary["wmm-grid-map"]["f_max"] > summary["wmm-grid-map"]["f_min"]
    finally:
        client.delete(f"{BASE}/{pid}")


def test_a_second_example_gets_a_new_name(client: TestClient) -> None:
    with get_db() as conn:
        taken = {r["name"] for r in conn.execute("SELECT name FROM projects").fetchall()}
    first = client.post(f"{BASE}/example").json()
    second = client.post(f"{BASE}/example").json()
    try:
        assert first["name"] != second["name"]
        assert second["name"] not in taken
        assert second["name"].startswith("Example project ")
    finally:
        for created in (first, second):
            _wait_for_runs(client, created["id"], created["runs"])
            client.delete(f"{BASE}/{created['id']}")


def test_form_strings_match_the_forms() -> None:
    assert example_project.form_string(2398.15e-7) == "0.000239815"
    assert example_project.form_string(4.03e6) == "4030000"
    assert example_project.form_string(50) == "50"
    assert example_project.form_string(-1) == "-1"
    assert example_project.form_string("") == ""
    assert example_project.slug_tag("DC monopole with return") == "dc_monopole_with_return"
    assert example_project.slug_tag("  North Sea #2 ") == "north_sea_2"


def test_route_samples_lie_on_the_route() -> None:
    samples = example_project.interpolate_route(example_project.ROUTE_WAYPOINTS, 200)
    assert 150 < len(samples) <= 200
    lons = [p[0] for p in samples]
    lats = [p[1] for p in samples]
    assert min(lons) > 1.75 and max(lons) < 6.6
    assert lats == sorted(lats)  # the route runs steadily north


# ── Import checks ───────────────────────────────────────────────────

def test_import_refuses_a_document_without_a_project(client: TestClient) -> None:
    before = len(client.get(f"{BASE}/").json())
    response = client.post(f"{BASE}/import", json={"version": 2, "files": []})
    assert response.status_code == 400, response.text
    assert "not an ElectroFISH project export" in response.json()["detail"]
    assert len(client.get(f"{BASE}/").json()) == before


def test_a_version_1_import_reports_nothing_skipped(client: TestClient) -> None:
    response = client.post(f"{BASE}/import", json={"version": 1, "project": {"name": "Old"}})
    assert response.status_code == 201, response.text
    body = response.json()
    try:
        assert body["skipped"] == []
    finally:
        client.delete(f"{BASE}/{body['id']}")
