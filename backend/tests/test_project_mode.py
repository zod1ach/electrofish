"""
The interface a project opens in (`ui_mode`: "basic" or "advanced").

* A new project is basic unless it asks otherwise.
* A project stored before the column existed (NULL) reads as advanced, so
  nothing it already uses is hidden.
* PATCH switches the mode and refuses anything else.
* Export carries the mode and import restores it; an export without one
  imports as advanced.

SAFETY: `tests/__init__.py` points EM_DATA_DIR at a temp directory before any
`api` module is imported, so nothing here touches the development database.
"""

from __future__ import annotations

import json
import uuid

import pytest
from fastapi.testclient import TestClient

from api.local_projects import get_db, now_iso
from main import app

from . import TEST_DATA_DIR  # noqa: F401 — import for the EM_DATA_DIR side effect

BASE = "/api/local-projects"


@pytest.fixture(scope="module")
def client() -> TestClient:
    with TestClient(app) as test_client:
        yield test_client


def _create(client: TestClient, **extra: str) -> dict:
    res = client.post(f"{BASE}/", json={"name": f"Mode {uuid.uuid4().hex[:6]}", **extra})
    assert res.status_code == 201, res.text
    return res.json()


def test_a_new_project_is_basic(client: TestClient) -> None:
    project = _create(client)
    assert project["ui_mode"] == "basic"
    assert client.get(f"{BASE}/{project['id']}").json()["ui_mode"] == "basic"


def test_a_project_can_be_created_advanced(client: TestClient) -> None:
    assert _create(client, ui_mode="advanced")["ui_mode"] == "advanced"


def test_a_project_from_before_the_column_reads_as_advanced(client: TestClient) -> None:
    project_id = str(uuid.uuid4())
    ts = now_iso()
    with get_db() as conn:
        conn.execute(
            "INSERT INTO projects (id, name, description, created_at, updated_at)"
            " VALUES (?, 'Older project', NULL, ?, ?)",
            (project_id, ts, ts),
        )
    assert client.get(f"{BASE}/{project_id}").json()["ui_mode"] == "advanced"
    listed = {p["id"]: p for p in client.get(f"{BASE}/").json()}
    assert listed[project_id]["ui_mode"] == "advanced"


def test_patch_switches_the_mode_and_keeps_the_rest(client: TestClient) -> None:
    project = _create(client)
    res = client.patch(f"{BASE}/{project['id']}", json={"ui_mode": "advanced"})
    assert res.status_code == 200, res.text
    assert res.json()["ui_mode"] == "advanced"
    assert res.json()["name"] == project["name"]
    back = client.patch(f"{BASE}/{project['id']}", json={"ui_mode": "basic"}).json()
    assert back["ui_mode"] == "basic"


def test_patch_refuses_an_unknown_mode(client: TestClient) -> None:
    project = _create(client)
    res = client.patch(f"{BASE}/{project['id']}", json={"ui_mode": "expert"})
    assert res.status_code == 422
    assert client.get(f"{BASE}/{project['id']}").json()["ui_mode"] == "basic"


def test_export_and_import_carry_the_mode(client: TestClient) -> None:
    project = _create(client)
    doc = client.get(f"{BASE}/{project['id']}/export").json()
    assert doc["project"]["ui_mode"] == "basic"
    imported = client.post(f"{BASE}/import", json=doc)
    assert imported.status_code in (200, 201), imported.text
    new_id = imported.json().get("id") or imported.json()["project"]["id"]
    assert client.get(f"{BASE}/{new_id}").json()["ui_mode"] == "basic"


def test_an_export_without_a_mode_imports_as_advanced(client: TestClient) -> None:
    project = _create(client)
    doc = client.get(f"{BASE}/{project['id']}/export").json()
    doc = json.loads(json.dumps(doc))
    doc["project"].pop("ui_mode", None)
    imported = client.post(f"{BASE}/import", json=doc)
    assert imported.status_code in (200, 201), imported.text
    new_id = imported.json().get("id") or imported.json()["project"]["id"]
    assert client.get(f"{BASE}/{new_id}").json()["ui_mode"] == "advanced"


def test_a_file_remembers_the_units_its_values_were_typed_in(client: TestClient) -> None:
    project = _create(client)
    created = client.post(
        f"{BASE}/{project['id']}/files", json={"category": "cable", "sub_type": "hvac"}
    )
    assert created.status_code in (200, 201), created.text
    file_id = created.json()["id"]
    url = f"{BASE}/{project['id']}/files/{file_id}/data"
    saved = client.put(url, json={"params": {"r_AC": "0.1225"}, "units": {"r_AC": "mm"}})
    assert saved.status_code == 200, saved.text
    data = client.get(url).json()
    assert data["units"] == {"r_AC": "mm"}
    assert data["params"]["r_AC"] == "0.1225"
    # A save without units keeps the ones already stored.
    client.put(url, json={"params": {"r_AC": "0.13"}})
    assert client.get(url).json()["units"] == {"r_AC": "mm"}
