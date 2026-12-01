"""
One-at-a-time (sensitivity) batches and the metrics a batch run records.

* **Design** a one-at-a-time batch holds 2N + 1 members: the parent file's
  values, then each chosen parameter at its low and at its high value with the
  rest at base. Every member records all N parameters, so a reader can tell
  which one moved. Percentages and absolute values both work; a location
  batch, a fixed-choice parameter and a percentage of zero are refused before
  anything is written. Cartesian batches are unchanged.
* **Metrics** each batch item stores every finite scalar of its results in
  `run_items.metrics`, the items endpoint returns it, and the run summary
  carries it per member together with the batch design.
* **Migration** an existing `run_items` table gains the column and keeps its
  rows.

Run from `backend/`:

    .venv/Scripts/python.exe -m pytest tests/test_batch_sensitivity.py
"""

from __future__ import annotations

import json
import math
import sqlite3
import time
import uuid

import pytest
from fastapi.testclient import TestClient

from api import migrations, run_engine, runs_init
from api.batch_generation import (
    BatchDesignError,
    format_param,
    resolve_sensitivity_axes,
    sensitivity_member_count,
)
from api.dc_bipole import DCBipoleParams
from api.local_projects import get_db
from main import app

from . import TEST_DATA_DIR  # noqa: F401 — import for the EM_DATA_DIR side effect

BASE = "/api/local-projects"
POLL_TIMEOUT_S = 90.0
TERMINAL_STATES = set(run_engine.TERMINAL_STATES)


# ── Fixtures and helpers ──────────────────────────────────────────────

@pytest.fixture(scope="module")
def client() -> TestClient:
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def project(client: TestClient) -> dict:
    response = client.post(f"{BASE}/", json={"name": f"pytest oat {uuid.uuid4().hex[:8]}"})
    assert response.status_code == 201, response.text
    created = response.json()
    yield created
    client.delete(f"{BASE}/{created['id']}")


def _dc_params(**overrides: str) -> dict[str, str]:
    defaults = DCBipoleParams()
    keys = ("r_DC", "cable_angle", "cable_slope", "I_DC",
            "B_earth_X", "B_earth_Y", "B_earth_Z")
    params = {key: str(getattr(defaults, key)) for key in keys}
    params.update(overrides)
    return params


def _make_dc_file(client: TestClient, project_id: str, params: dict[str, str]) -> str:
    response = client.post(f"{BASE}/{project_id}/files",
                           json={"category": "cable", "sub_type": "dc_bipole"})
    assert response.status_code == 201, response.text
    file_id = response.json()["id"]
    response = client.put(f"{BASE}/{project_id}/files/{file_id}/data", json={"params": params})
    assert response.status_code == 200, response.text
    return file_id


def _oat_body(parent_id: str, parameters: list[dict], **overrides) -> dict:
    body = {
        "name": "Sensitivity",
        "tag": f"oat_{uuid.uuid4().hex[:8]}",
        "parent_file_id": parent_id,
        "cable_model_type": "dc_bipole",
        "batch_mode": "cable",
        "design": "one_at_a_time",
        "sensitivity_parameters": parameters,
    }
    body.update(overrides)
    return body


def _members(client: TestClient, project_id: str, batch_id: str) -> list[dict]:
    response = client.get(f"{BASE}/{project_id}/batches/{batch_id}/runs?per_page=500")
    assert response.status_code == 200, response.text
    return response.json()["runs"]


def _file_count(client: TestClient, project_id: str) -> int:
    return len(client.get(f"{BASE}/{project_id}/files").json())


def _poll(client: TestClient, project_id: str, run_id: str) -> dict:
    deadline = time.monotonic() + POLL_TIMEOUT_S
    last: dict = {}
    while time.monotonic() < deadline:
        last = client.get(f"{BASE}/{project_id}/runs/{run_id}").json()
        if last.get("status") in TERMINAL_STATES:
            return last
        time.sleep(0.05)
    pytest.fail(f"run {run_id} never finished; last state was {last}")


# ── Resolving low / base / high ───────────────────────────────────────

def test_a_percentage_varies_the_parent_value_both_ways() -> None:
    axes = resolve_sensitivity_axes(
        {"I_DC": "1000", "r_DC": "0.035"},
        [{"key": "I_DC", "label": "Current", "unit": "A", "mode": "percent", "percent": 10},
         {"key": "r_DC", "label": "Radius", "unit": "m", "mode": "percent", "percent": 20}],
    )
    assert [(a["key"], a["low"], a["base"], a["high"]) for a in axes] == [
        ("I_DC", 900.0, 1000.0, 1100.0),
        ("r_DC", 0.028, 0.035, 0.042),
    ], "computed values are tidied to 12 significant figures"
    assert axes[0]["percent"] == 10 and axes[0]["unit"] == "A"
    assert sensitivity_member_count(axes) == 5


def test_a_percentage_of_a_negative_base_keeps_low_below_high() -> None:
    (axis,) = resolve_sensitivity_axes(
        {"cable_slope": "-5"}, [{"key": "cable_slope", "mode": "percent", "percent": 10}]
    )
    assert axis["low"] == -5.5 and axis["high"] == -4.5


def test_absolute_values_are_used_as_given() -> None:
    (axis,) = resolve_sensitivity_axes(
        {"I_DC": "1000"},
        [{"key": "I_DC", "mode": "absolute", "low": 500, "high": 2000}],
    )
    assert (axis["low"], axis["base"], axis["high"]) == (500.0, 1000.0, 2000.0)
    assert axis["percent"] is None


@pytest.mark.parametrize("base_params,parameter,fragment", [
    ({"cable_slope": "0"}, {"key": "cable_slope", "mode": "percent", "percent": 10},
     "is 0 in the parent file"),
    ({}, {"key": "I_DC", "mode": "percent", "percent": 10}, "no numeric value"),
    ({"I_DC": "abc"}, {"key": "I_DC", "mode": "percent", "percent": 10}, "no numeric value"),
    ({"I_DC": "1000"}, {"key": "I_DC", "mode": "absolute", "low": 1200, "high": 800},
     "below the high value"),
    ({"I_DC": "1000"}, {"key": "I_DC", "mode": "absolute", "low": 1000, "high": 1200},
     "differ from the base"),
    ({"I_DC": "1000"}, {"key": "I_DC", "mode": "absolute", "low": 900}, "both a low and a high"),
])
def test_unusable_bounds_are_refused(base_params, parameter, fragment) -> None:
    with pytest.raises(BatchDesignError, match=fragment):
        resolve_sensitivity_axes(base_params, [parameter])


def test_a_key_the_parent_lacks_falls_back_to_its_default() -> None:
    (axis,) = resolve_sensitivity_axes(
        {}, [{"key": "I_DC", "mode": "percent", "percent": 50}],
        default=lambda key: 1000 if key == "I_DC" else None,
    )
    assert (axis["low"], axis["base"], axis["high"]) == (500.0, 1000.0, 1500.0)


def test_a_parameter_listed_twice_is_refused() -> None:
    with pytest.raises(BatchDesignError, match="twice"):
        resolve_sensitivity_axes(
            {"I_DC": "1000"},
            [{"key": "I_DC", "mode": "percent"}, {"key": "I_DC", "mode": "percent"}],
        )


def test_no_parameters_is_refused() -> None:
    with pytest.raises(BatchDesignError):
        resolve_sensitivity_axes({"I_DC": "1000"}, [])


# ── Generation through the API ───────────────────────────────────────

def test_one_at_a_time_batch_has_two_n_plus_one_members(
    client: TestClient, project: dict
) -> None:
    project_id = project["id"]
    parent = _make_dc_file(client, project_id, _dc_params(I_DC="1000", r_DC="0.05"))
    response = client.post(f"{BASE}/{project_id}/batches", json=_oat_body(parent, [
        {"key": "I_DC", "label": "Current", "unit": "A", "mode": "percent", "percent": 10},
        {"key": "r_DC", "label": "Cable radius", "unit": "m", "mode": "absolute",
         "low": 0.04, "high": 0.07},
    ]))
    assert response.status_code == 201, response.text
    batch = response.json()
    assert batch["total_runs"] == 5
    assert batch["batch_mode"] == "cable", "the design does not touch batch_mode"

    config = json.loads(batch["sweep_config"])
    assert config["design"] == "one_at_a_time"
    assert [(a["key"], a["low"], a["base"], a["high"]) for a in config["sensitivity"]] == [
        ("I_DC", 900.0, 1000.0, 1100.0),
        ("r_DC", 0.04, 0.05, 0.07),
    ]
    assert config["sensitivity"][0]["mode"] == "percent"
    assert config["sensitivity"][1]["mode"] == "absolute"
    assert [p["values"] for p in config["parameters"]] == [
        [900.0, 1000.0, 1100.0], [0.04, 0.05, 0.07],
    ]

    detail = client.get(f"{BASE}/{project_id}/batches/{batch['id']}").json()
    axes = {a["param_key"]: a for a in detail["sweep_axes"]}
    assert set(axes) == {"I_DC", "r_DC"}
    assert (axes["r_DC"]["min_val"], axes["r_DC"]["max_val"]) == (0.04, 0.07)
    assert json.loads(axes["I_DC"]["values_json"]) == [900.0, 1000.0, 1100.0]

    members = _members(client, project_id, batch["id"])
    assert [m["batch_run_number"] for m in members] == [1, 2, 3, 4, 5]
    # Every member records every parameter; exactly one differs from base.
    expected = [
        {"I_DC": 1000.0, "r_DC": 0.05},
        {"I_DC": 900.0, "r_DC": 0.05},
        {"I_DC": 1100.0, "r_DC": 0.05},
        {"I_DC": 1000.0, "r_DC": 0.04},
        {"I_DC": 1000.0, "r_DC": 0.07},
    ]
    assert [m["params"] for m in members] == expected

    data = [json.loads(m["file_data"]) for m in members]
    assert data[0]["params"]["I_DC"] == "1000", "the base member keeps the parent's text"
    assert data[1]["params"]["I_DC"] == "900"
    assert data[4]["params"]["r_DC"] == "0.07"
    assert data[4]["params"]["I_DC"] == "1000"
    assert data[0]["name"] == "Run 001: base values"
    assert data[2]["name"] == "Run 003: I_DC=1100 (high)"
    assert all(d["params"]["cable_angle"] == _dc_params()["cable_angle"] for d in data)


def test_the_members_carry_a_base_taken_from_the_default(
    client: TestClient, project: dict
) -> None:
    project_id = project["id"]
    params = _dc_params()
    del params["I_DC"]
    parent = _make_dc_file(client, project_id, params)
    response = client.post(f"{BASE}/{project_id}/batches", json=_oat_body(
        parent, [{"key": "I_DC", "label": "Current", "mode": "percent", "percent": 10}],
    ))
    assert response.status_code == 201, response.text
    members = _members(client, project_id, response.json()["id"])
    texts = [json.loads(m["file_data"])["params"]["I_DC"] for m in members]
    # The default current, then 10 % below and above it.
    assert [float(t) for t in texts] == pytest.approx([2046, 1841.4, 2250.6])


def test_a_location_batch_cannot_vary_one_at_a_time(client: TestClient, project: dict) -> None:
    project_id = project["id"]
    parent = _make_dc_file(client, project_id, _dc_params(wmm_date="15/06/2026"))
    before = _file_count(client, project_id)
    body = _oat_body(
        parent,
        [{"key": "I_DC", "mode": "percent", "percent": 10}],
        batch_mode="location",
        location_config={
            "waypoints": [{"lat": 54.0, "lng": 3.0}, {"lat": 54.2, "lng": 3.2}],
            "total_points": 3,
        },
    )
    response = client.post(f"{BASE}/{project_id}/batches", json=body)
    assert response.status_code == 400
    assert "location" in response.json()["detail"].lower()
    assert _file_count(client, project_id) == before
    assert client.get(f"{BASE}/{project_id}/batches").json() == []


def test_a_zero_base_with_a_percentage_writes_nothing(client: TestClient, project: dict) -> None:
    project_id = project["id"]
    parent = _make_dc_file(client, project_id, _dc_params(cable_slope="0"))
    before = _file_count(client, project_id)
    response = client.post(f"{BASE}/{project_id}/batches", json=_oat_body(
        parent, [{"key": "cable_slope", "label": "Cable slope", "mode": "percent"}],
    ))
    assert response.status_code == 400
    assert "Cable slope is 0" in response.json()["detail"]
    assert _file_count(client, project_id) == before
    assert client.get(f"{BASE}/{project_id}/batches").json() == []


def test_a_fixed_choice_parameter_cannot_vary_one_at_a_time(
    client: TestClient, project: dict
) -> None:
    response = client.post(f"{BASE}/{project['id']}/batches", json=_oat_body(
        "any-parent", [{"key": "f", "label": "Frequency", "mode": "percent"}],
        cable_model_type="hvac", batch_mode="non_magnetic",
    ))
    assert response.status_code == 400
    assert "50 or 60" in response.json()["detail"]


@pytest.mark.parametrize("parameter", [
    {"key": "I_DC", "mode": "sideways"},
    {"key": "I_DC", "mode": "percent", "percent": 0},
    {"key": "I_DC", "mode": "percent", "percent": 150},
    {"key": "tag", "mode": "percent"},
])
def test_malformed_sensitivity_parameters_are_a_422(
    client: TestClient, project: dict, parameter: dict
) -> None:
    response = client.post(f"{BASE}/{project['id']}/batches",
                           json=_oat_body("any-parent", [parameter]))
    assert response.status_code == 422, response.text


def test_an_unknown_design_is_a_422(client: TestClient, project: dict) -> None:
    response = client.post(f"{BASE}/{project['id']}/batches",
                           json=_oat_body("any-parent", [], design="latin_hypercube"))
    assert response.status_code == 422


def test_every_combination_is_unchanged(client: TestClient, project: dict) -> None:
    project_id = project["id"]
    parent = _make_dc_file(client, project_id, _dc_params())
    sweep = [
        {"key": "I_DC", "label": "Current", "unit": "A", "min": 500, "max": 700,
         "step": 100, "values": [500, 600, 700]},
        {"key": "r_DC", "label": "Radius", "unit": "m", "min": 0.04, "max": 0.05,
         "step": None, "values": [0.04, 0.05]},
    ]
    response = client.post(f"{BASE}/{project_id}/batches", json={
        "name": "Grid", "tag": f"grid_{uuid.uuid4().hex[:8]}", "parent_file_id": parent,
        "cable_model_type": "dc_bipole", "batch_mode": "cable", "sweep_parameters": sweep,
        # Ignored without design = one_at_a_time.
        "sensitivity_parameters": [{"key": "I_DC", "mode": "percent"}],
    })
    assert response.status_code == 201, response.text
    batch = response.json()
    assert batch["total_runs"] == 6
    config = json.loads(batch["sweep_config"])
    assert config == {"parameters": sweep}, "a cartesian sweep_config carries no design"
    members = _members(client, project_id, batch["id"])
    assert len(members) == 6
    assert members[0]["params"] == {"I_DC": 500.0, "r_DC": 0.04}
    assert json.loads(members[0]["file_data"])["name"] == "Run 001: I_DC=500.0, r_DC=0.04"


# ── Metrics ───────────────────────────────────────────────────────────

def test_scalar_metrics_keeps_every_finite_number_and_flattens_one_level() -> None:
    metrics = run_engine.scalar_metrics({
        "max_bfield_uT": 12.5,
        "harmonics": 10,
        "ellipticity": float("nan"),
        "buried": True,
        "cable_config": "bipole",
        "b_norm_definition": "a sentence",
        "points": [1, 2, 3],
        "missing": None,
        "distance_to_level_uT": {"10.0": 0.25, "1.0": 2.5, "0.1": None},
    })
    assert metrics == {
        "max_bfield_uT": 12.5,
        "harmonics": 10.0,
        "distance_to_level_uT.10.0": 0.25,
        "distance_to_level_uT.1.0": 2.5,
    }
    assert run_engine.scalar_metrics({}) == {}
    assert run_engine.scalar_metrics(None) == {}


def test_batch_design_is_read_from_sweep_config() -> None:
    assert run_engine.batch_design('{"parameters": []}') == {}
    assert run_engine.batch_design(None) == {}
    design = run_engine.batch_design(json.dumps({
        "design": "one_at_a_time", "sensitivity": [{"key": "I_DC"}],
    }))
    assert design == {"design": "one_at_a_time", "sensitivity": [{"key": "I_DC"}]}


def test_a_batch_run_records_metrics_per_item(client: TestClient, project: dict) -> None:
    project_id = project["id"]
    parent = _make_dc_file(client, project_id, _dc_params(I_DC="1000"))
    response = client.post(f"{BASE}/{project_id}/batches", json=_oat_body(parent, [
        {"key": "I_DC", "label": "Current", "unit": "A", "mode": "percent", "percent": 10},
    ]))
    assert response.status_code == 201, response.text
    batch_id = response.json()["id"]

    response = client.post(f"{BASE}/{project_id}/runs", json={
        "name": "pytest sensitivity run",
        "input_kind": "batch",
        "input_id": batch_id,
        "input_label": "Sensitivity",
        "analysis": "batch-sweep",
        "options": {"mesh": "standard"},
        "input_snapshot": {},
    })
    assert response.status_code == 201, response.text
    run = _poll(client, project_id, response.json()["id"])
    assert run["status"] == "done", run.get("error_message")

    items = client.get(f"{BASE}/{project_id}/runs/{run['id']}/items").json()
    assert len(items) == 3
    for item in items:
        metrics = item["metrics"]
        assert isinstance(metrics, dict) and metrics
        assert all(isinstance(v, float) and math.isfinite(v) for v in metrics.values())
        assert metrics["max_cable_uT"] == pytest.approx(item["peak_b"])
        assert any(k.startswith("distance_to_level_uT.") for k in metrics)
        assert "cable_config" not in metrics, "text results are not metrics"

    # The DC field is linear in the current: ±10 % on I_DC moves the peak ±10 %.
    by_current = {item["params"]["I_DC"]: item["metrics"]["max_cable_uT"] for item in items}
    assert by_current[900.0] / by_current[1000.0] == pytest.approx(0.9, rel=1e-6)
    assert by_current[1100.0] / by_current[1000.0] == pytest.approx(1.1, rel=1e-6)

    results = run["results"]
    assert results["design"] == "one_at_a_time"
    assert [a["key"] for a in results["sensitivity"]] == ["I_DC"]
    assert results["swept_keys"] == ["I_DC"]
    assert [s["metrics"]["max_cable_uT"] for s in results["series"]] == \
        [item["metrics"]["max_cable_uT"] for item in items]


def test_a_cartesian_batch_summary_has_no_design(client: TestClient, project: dict) -> None:
    project_id = project["id"]
    parent = _make_dc_file(client, project_id, _dc_params())
    response = client.post(f"{BASE}/{project_id}/batches", json={
        "name": "Grid", "tag": f"grid_{uuid.uuid4().hex[:8]}", "parent_file_id": parent,
        "cable_model_type": "dc_bipole", "batch_mode": "cable",
        "sweep_parameters": [{"key": "I_DC", "label": "Current", "min": 900, "max": 1000,
                              "step": 100, "values": [900, 1000]}],
    })
    assert response.status_code == 201, response.text
    response = client.post(f"{BASE}/{project_id}/runs", json={
        "name": "pytest grid run", "input_kind": "batch", "input_id": response.json()["id"],
        "input_label": "Grid", "analysis": "batch-sweep",
        "options": {"mesh": "standard"}, "input_snapshot": {},
    })
    run = _poll(client, project_id, response.json()["id"])
    assert run["status"] == "done", run.get("error_message")
    assert "design" not in run["results"]
    assert all(s["metrics"] for s in run["results"]["series"])


def test_items_stored_without_metrics_read_as_empty(client: TestClient, project: dict) -> None:
    project_id = project["id"]
    run_id = uuid.uuid4().hex
    with get_db() as conn:
        conn.execute(
            """INSERT INTO runs (id, project_id, name, input_kind, input_id, input_label,
                                 analysis, status, created_at)
               VALUES (?, ?, 'old batch', 'batch', 'b', 'l', 'batch-sweep', 'done', ?)""",
            (run_id, project_id, run_engine._now_iso()),
        )
        conn.execute(
            """INSERT INTO run_items (run_id, file_id, run_number, params, peak_b, status)
               VALUES (?, 'f', 1, '{"I_DC": 1000}', 3.5, 'done')""",
            (run_id,),
        )
        conn.commit()
    (item,) = client.get(f"{BASE}/{project_id}/runs/{run_id}/items").json()
    assert item["metrics"] == {}
    assert item["peak_b"] == 3.5


def test_metrics_survive_a_project_export_and_import(client: TestClient, project: dict) -> None:
    project_id = project["id"]
    run_id = uuid.uuid4().hex
    metrics = {"max_cable_uT": 6.5, "distance_to_level_uT.10.0": 0.3}
    with get_db() as conn:
        conn.execute(
            """INSERT INTO runs (id, project_id, name, input_kind, input_id, input_label,
                                 analysis, status, created_at)
               VALUES (?, ?, 'exported batch', 'batch', 'b', 'l', 'batch-sweep', 'done', ?)""",
            (run_id, project_id, run_engine._now_iso()),
        )
        conn.execute(
            """INSERT INTO run_items (run_id, file_id, run_number, params, peak_b, metrics,
                                      status)
               VALUES (?, 'f', 1, '{}', 6.5, ?, 'done')""",
            (run_id, json.dumps(metrics)),
        )
        conn.commit()

    exported = client.get(f"{BASE}/{project_id}/export").json()
    assert json.loads(exported["run_items"][0]["metrics"]) == metrics

    response = client.post(f"{BASE}/import", json=exported)
    assert response.status_code in (200, 201), response.text
    imported = response.json()
    new_id = imported.get("id") or imported.get("project", {}).get("id")
    try:
        (run,) = client.get(f"{BASE}/{new_id}/runs").json()
        (item,) = client.get(f"{BASE}/{new_id}/runs/{run['id']}/items").json()
        assert item["metrics"] == metrics
    finally:
        client.delete(f"{BASE}/{new_id}")

    # An export written before the column existed still imports.
    for row in exported["run_items"]:
        row.pop("metrics", None)
    response = client.post(f"{BASE}/import", json=exported)
    assert response.status_code in (200, 201), response.text
    imported = response.json()
    older_id = imported.get("id") or imported.get("project", {}).get("id")
    try:
        (run,) = client.get(f"{BASE}/{older_id}/runs").json()
        (item,) = client.get(f"{BASE}/{older_id}/runs/{run['id']}/items").json()
        assert item["metrics"] == {}
    finally:
        client.delete(f"{BASE}/{older_id}")


# ── Migration ─────────────────────────────────────────────────────────

def test_the_metrics_migration_is_registered_and_applied() -> None:
    assert 40 in {m.version for m in migrations.registered()}
    assert 40 in migrations.applied_versions()
    with get_db() as conn:
        columns = {r[1] for r in conn.execute("PRAGMA table_info(run_items)")}
    assert "metrics" in columns


def test_the_metrics_migration_adds_the_column_to_an_existing_table() -> None:
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute(runs_init.RUNS_DDL)
    conn.execute(runs_init.RUN_ITEMS_DDL)
    conn.execute(
        """INSERT INTO runs (id, project_id, name, input_kind, input_id, input_label, analysis)
           VALUES ('r', 'p', 'Old run', 'batch', 'b', 'l', 'batch-sweep')"""
    )
    conn.execute(
        """INSERT INTO run_items (run_id, file_id, run_number, params, peak_b, status)
           VALUES ('r', 'f', 1, '{"I_DC": 1000}', 4.25, 'done')"""
    )
    assert "metrics" not in migrations.table_columns(conn, "run_items")

    migrations._m40_run_items_metrics(conn)
    migrations._m40_run_items_metrics(conn)  # a second run is a no-op

    assert migrations.table_columns(conn, "run_items").count("metrics") == 1
    row = conn.execute("SELECT * FROM run_items").fetchone()
    assert row["peak_b"] == 4.25 and row["params"] == '{"I_DC": 1000}'
    assert row["metrics"] is None
    conn.close()


def test_format_param_tidies_floating_point_noise() -> None:
    assert format_param(1000.0) == "1000"
    assert format_param(0.035 * 1.1) == "0.0385"
    assert format_param(-4.5) == "-4.5"
