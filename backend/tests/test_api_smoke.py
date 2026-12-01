"""
End-to-end smoke test over the real HTTP surface.

Walks the path a user actually takes — create a project, add a cable file,
save its parameters, launch a run, watch it finish, read the plots back, throw
the run away — through `fastapi.testclient.TestClient`, i.e. through routing,
Pydantic validation, the SQLite layer and the background run thread. The unit
tests elsewhere prove the pieces work; this proves they are wired together.

SAFETY: `tests/__init__.py` redirects EM_DATA_DIR at a throwaway temp directory
before `api.local_projects` resolves its DB path, so this never opens the real
development database. `test_storage_is_isolated_from_the_dev_db` asserts that
outright, and every other test here depends on it.
"""

from __future__ import annotations

import math
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from api.hvac_nonmagnetic import HvacNonmagParams
from api.local_projects import DB_PATH
from main import app

from . import TEST_DATA_DIR

BASE = "/api/local-projects"

# The run engine executes on a daemon thread; the client polls. Grid 40 takes
# well under a second, so this bound only ever trips on a genuine hang.
POLL_TIMEOUT_S = 60.0
POLL_INTERVAL_S = 0.25
TERMINAL_STATES = {"done", "error", "cancelled"}


@pytest.fixture(scope="module")
def client() -> TestClient:
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def project(client: TestClient) -> dict:
    """A throwaway project, deleted again afterwards."""
    response = client.post(f"{BASE}/", json={"name": "pytest smoke project"})
    assert response.status_code == 201, response.text
    created = response.json()
    yield created
    client.delete(f"{BASE}/{created['id']}")


def _hvac_params_as_strings() -> dict[str, str]:
    """The HVAC defaults in the string form the UI stores them as."""
    defaults = HvacNonmagParams()
    keys = ("p_c", "r_AC", "d_s", "R_s", "f", "I_AC", "N_calc", "s")
    return {key: str(getattr(defaults, key)) for key in keys}


def _poll_until_terminal(client: TestClient, project_id: str, run_id: str) -> dict:
    """Poll a run until it reaches a terminal state, or fail on the bound."""
    deadline = time.monotonic() + POLL_TIMEOUT_S
    last: dict = {}
    while time.monotonic() < deadline:
        response = client.get(f"{BASE}/{project_id}/runs/{run_id}")
        assert response.status_code == 200, response.text
        last = response.json()
        if last.get("status") in TERMINAL_STATES:
            return last
        time.sleep(POLL_INTERVAL_S)
    pytest.fail(
        f"Run {run_id} did not finish within {POLL_TIMEOUT_S:.0f} s "
        f"(last status {last.get('status')!r}, "
        f"progress {last.get('progress_done')}/{last.get('progress_total')})"
    )


# ── Tests ───────────────────────────────────────────────────────────────

def test_storage_is_isolated_from_the_dev_db() -> None:
    """The suite must write to the temp data dir, never to backend/local_projects.db."""
    resolved = Path(DB_PATH).resolve()
    dev_db = (Path(__file__).resolve().parent.parent / "local_projects.db").resolve()
    assert resolved != dev_db
    assert str(resolved).startswith(str(Path(TEST_DATA_DIR).resolve()))


def test_health(client: TestClient) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


def test_project_file_run_lifecycle(client: TestClient, project: dict) -> None:
    """project → file → PUT data → run → poll → plots → delete."""
    project_id = project["id"]

    # ── create a cable (HVAC) file ──────────────────────────────────
    response = client.post(f"{BASE}/{project_id}/files", json={"category": "cable", "sub_type": "hvac"})
    assert response.status_code == 201, response.text
    file_row = response.json()
    file_id = file_row["id"]
    assert file_row["category"] == "cable"
    assert file_row["sub_type"] == "hvac"
    assert file_row["name"].startswith("Cable HVAC #")

    # ── save its parameters ─────────────────────────────────────────
    params = _hvac_params_as_strings()
    response = client.put(
        f"{BASE}/{project_id}/files/{file_id}/data",
        json={"name": "Smoke HVAC", "tag": "smoke_hvac", "magnetic": False, "params": params},
    )
    assert response.status_code == 200, response.text
    stored = response.json()
    assert stored["params"] == params
    assert stored["tag"] == "smoke_hvac"

    # Round-trips through the DB rather than only through the response body.
    read_back = client.get(f"{BASE}/{project_id}/files/{file_id}/data")
    assert read_back.status_code == 200
    assert read_back.json()["params"] == params

    # ── launch a run ────────────────────────────────────────────────
    response = client.post(
        f"{BASE}/{project_id}/runs",
        json={
            "name": "Smoke HVAC · Cross section · #1",
            "input_kind": "file",
            "input_id": file_id,
            "input_label": "Smoke HVAC",
            "analysis": "hvac-cross-section",
            # The coarsest mesh keeps the smoke test to a few seconds while
            # still exercising every plot the analysis produces.
            "options": {"mesh": "standard"},
            "input_snapshot": {
                "kind": "file",
                "category": "cable",
                "sub_type": "hvac",
                "name": "Smoke HVAC",
                "tag": "smoke_hvac",
                "magnetic": False,
                "params": params,
            },
        },
    )
    assert response.status_code == 201, response.text
    queued = response.json()
    run_id = queued["id"]
    assert queued["status"] in {"queued", "running"}
    assert queued["analysis"] == "hvac-cross-section"

    # ── poll to a terminal state ────────────────────────────────────
    run = _poll_until_terminal(client, project_id, run_id)
    assert run["status"] == "done", run.get("error_message")
    assert run["error_message"] is None
    assert run["endpoint"] == "/api/hvac-nonmag/calculate"
    assert isinstance(run["duration_ms"], int) and run["duration_ms"] >= 0

    # ── the payload the Plots tab reads ─────────────────────────────
    plots = run["plots"]
    # The MATLAB_Updated plot set: B and E surfaces, and B and E
    # against distance from the cable, around it, and along it; plus B and E
    # straight up from the seabed over the cable.
    assert set(plots) == {
        "magnetic_surface",
        "electric_surface",
        "radial_profile",
        "radial_profile_e",
        "azimuthal_profile",
        "azimuthal_profile_e",
        "axial_profile",
        "axial_profile_e",
        "field_above",
        "field_above_e",
    }, sorted(plots)
    assert plots["magnetic_surface"]["type"] == "heatmap"
    assert plots["electric_surface"]["type"] == "heatmap"
    # multi_line: the "max over one lay length" envelope is a second series
    assert plots["radial_profile"]["type"] == "multi_line"
    assert plots["radial_profile_e"]["type"] == "multi_line"
    assert plots["azimuthal_profile"]["type"] == "polar"
    assert plots["azimuthal_profile_e"]["type"] == "polar"
    assert plots["axial_profile"]["type"] == "multi_line"

    # Maps are on a graded polar mesh: z[i_theta][i_r].
    surface = plots["magnetic_surface"]
    assert surface["mesh"] == "polar"
    z = surface["z"]
    assert len(z) == len(surface["polar_mesh"]["theta"])
    assert len(z[0]) == len(surface["polar_mesh"]["r"])
    finite = [v for row in z for v in row if v is not None]
    assert finite, "the magnetic surface came back entirely null"
    assert all(math.isfinite(v) for v in finite)
    # The three cores are drawn where the field puts them, labelled L1-L3.
    cores = [s for s in surface["shapes"] if s.get("type") == "core"]
    assert [c["label"] for c in cores] == ["L1", "L2", "L3"]

    # ── exact values along a line drawn on the map ──────────────────
    response = client.post(
        f"{BASE}/{project_id}/runs/{run_id}/line",
        json={"x0": 0.0, "y0": 0.0, "x1": 1.0, "y1": 0.0, "samples": 51},
    )
    assert response.status_code == 200, response.text
    line = response.json()
    assert line["samples"] == 51 and len(line["distance_m"]) == 51
    assert line["distance_m"][-1] == 1.0
    columns = {c["key"]: c for c in line["columns"]}
    assert {"B", "E"} <= set(columns)
    assert columns["B"]["values"][0] is None, "the cable centre is inside the conductor"
    assert math.isfinite(columns["B"]["values"][-1]) and columns["B"]["values"][-1] > 0

    results = run["results"]
    assert "max_bfield_uT" in results
    assert math.isfinite(results["max_bfield_uT"]) and results["max_bfield_uT"] > 0
    assert results["max_bfield_uT"] >= results["min_bfield_uT"]
    assert 0.0 < results["sheath_reduction"] <= 1.0

    # The snapshot is stored with the run so it survives later file edits.
    assert run["input_snapshot"]["params"] == params

    # ── the run shows up in the list, then goes away ────────────────
    listing = client.get(f"{BASE}/{project_id}/runs")
    assert listing.status_code == 200
    assert run_id in [r["id"] for r in listing.json()]

    response = client.delete(f"{BASE}/{project_id}/runs/{run_id}")
    assert response.status_code == 204, response.text
    assert client.get(f"{BASE}/{project_id}/runs/{run_id}").status_code == 404
    assert run_id not in [r["id"] for r in client.get(f"{BASE}/{project_id}/runs").json()]


def test_run_with_unusable_params_fails_with_a_readable_message(
    client: TestClient, project: dict
) -> None:
    """A missing parameter must surface as a user-facing message, not a traceback."""
    project_id = project["id"]
    response = client.post(f"{BASE}/{project_id}/files", json={"category": "cable", "sub_type": "hvac"})
    file_id = response.json()["id"]

    broken = _hvac_params_as_strings()
    del broken["p_c"]

    response = client.post(
        f"{BASE}/{project_id}/runs",
        json={
            "name": "Broken run",
            "input_kind": "file",
            "input_id": file_id,
            "analysis": "hvac-cross-section",
            "options": {"mesh": "standard"},
            "input_snapshot": {"kind": "file", "category": "cable", "sub_type": "hvac",
                               "name": "Broken", "tag": "", "magnetic": False, "params": broken},
        },
    )
    assert response.status_code == 201, response.text
    run = _poll_until_terminal(client, project_id, response.json()["id"])

    assert run["status"] == "error"
    message = run["error_message"] or ""
    assert "Conductor Lay Length" in message, message
    assert "Traceback" not in message


def test_unknown_analysis_is_rejected_before_it_is_queued(
    client: TestClient, project: dict
) -> None:
    """Validation happens at the API boundary, so no junk run row is created."""
    response = client.post(
        f"{BASE}/{project['id']}/runs",
        json={
            "name": "Nope",
            "input_kind": "file",
            "input_id": "does-not-matter",
            "analysis": "not-a-real-analysis",
            "input_snapshot": {},
        },
    )
    assert response.status_code == 422, response.text
    assert client.get(f"{BASE}/{project['id']}/runs").json() == []


def test_run_of_a_missing_project_is_not_found(client: TestClient) -> None:
    response = client.get(f"{BASE}/00000000-0000-0000-0000-000000000000/runs/nope")
    assert response.status_code == 404
