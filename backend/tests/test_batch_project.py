"""
Batch generation and project storage.

Three behaviours are pinned here:

* **WMM dates** a location batch refuses an out-of-window or malformed WMM
  date *before* it writes anything, instead of substituting a hard-coded
  9578/2588/53601 nT Earth field;
* **Export / import** the version-2 project export carries files, batch
  folders, sweep axes, run parameters, runs and run items, and importing it
  back into the same database preserves every relationship while
  regenerating every id;
* **Backup / restore** `GET /backup` produces a sound SQLite snapshot and `POST /restore`
  validates an upload and stages it for the next start rather than
  overwriting the live file.

SAFETY: `tests/__init__.py` redirects EM_DATA_DIR at a throwaway temp
directory before `api.local_projects` resolves its DB path, so nothing here
can reach the real development database. `conftest.assert_not_dev_db` is the
session-wide guard; `test_storage_is_isolated_from_the_dev_db` restates it for
this module because these tests write, back up and stage restores.

Run from `backend/`:

    .venv/Scripts/python.exe -m pytest tests/test_batch_project.py
"""

from __future__ import annotations

import json
import sqlite3
import uuid
from contextlib import closing
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from api.batch_generation import wmm_life_span
from api.local_projects import DB_PATH, EXPORT_VERSION, table_columns
from main import app

from . import TEST_DATA_DIR

BASE = "/api/local-projects"

# A date comfortably inside the WMM 2025 life span, and one outside it. With
# a silent fallback, the out-of-window date would produce hundreds of files
# carrying a constant, plausible-looking Earth field.
GOOD_DATE = "15/06/2026"
OUT_OF_WINDOW_DATE = "13/01/2024"

# Two points a few km apart in the North Sea — any pair works, they only have
# to be valid coordinates so the WMM lookup succeeds.
WAYPOINTS = [{"lat": 54.0, "lng": 3.0}, {"lat": 54.2, "lng": 3.2}]


@pytest.fixture(scope="module")
def client() -> TestClient:
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def project(client: TestClient) -> dict:
    """A throwaway project, removed again afterwards."""
    response = client.post(f"{BASE}/", json={"name": f"pytest storage {uuid.uuid4().hex[:8]}"})
    assert response.status_code == 201, response.text
    created = response.json()
    yield created
    client.delete(f"{BASE}/{created['id']}")


def _make_cable_file(client: TestClient, project_id: str, params: dict[str, str]) -> str:
    """Create a DC bipole cable file carrying `params`, return its id."""
    response = client.post(
        f"{BASE}/{project_id}/files",
        json={"category": "cable", "sub_type": "dc_bipole"},
    )
    assert response.status_code == 201, response.text
    file_id = response.json()["id"]

    response = client.put(
        f"{BASE}/{project_id}/files/{file_id}/data",
        json={"params": params},
    )
    assert response.status_code == 200, response.text
    return file_id


def _location_batch_body(parent_file_id: str, tag: str, date_sweep: dict | None) -> dict:
    body = {
        "name": "Transect",
        "tag": tag,
        "parent_file_id": parent_file_id,
        "cable_model_type": "dc_bipole",
        "batch_mode": "location",
        "location_config": {
            "waypoints": WAYPOINTS,
            "total_points": 3,
            "interpolation": "linear",
        },
    }
    if date_sweep is not None:
        body["location_config"]["date_sweep"] = date_sweep
    return body


def _counts(client: TestClient, project_id: str) -> tuple[int, int]:
    """(file count, batch folder count) for a project, straight from the API."""
    files = client.get(f"{BASE}/{project_id}/files")
    batches = client.get(f"{BASE}/{project_id}/batches")
    assert files.status_code == 200 and batches.status_code == 200
    return len(files.json()), len(batches.json())


# ── Safety ──────────────────────────────────────────────────────────────

def test_storage_is_isolated_from_the_dev_db() -> None:
    """These tests write and stage restores — prove the DB is the temp one."""
    resolved = Path(DB_PATH).resolve()
    assert str(resolved).startswith(str(Path(TEST_DATA_DIR).resolve())), resolved
    dev_db = Path(__file__).resolve().parent.parent / "local_projects.db"
    assert resolved != dev_db.resolve()


# ── Location batches fail loudly ────────────────────────────────────────

def test_wmm_life_span_covers_the_good_date_only() -> None:
    """Guards the two constants above against a future coefficient update."""
    low, high = wmm_life_span()
    assert low <= 2026.45 <= high, (low, high)
    assert not (low <= 2024.03 <= high), (low, high)


def test_out_of_window_date_is_rejected_and_nothing_is_created(
    client: TestClient, project: dict
) -> None:
    """The headline case: 13/01/2024 must 400 and leave no rows behind."""
    project_id = project["id"]
    parent = _make_cable_file(client, project_id, {"wmm_date": GOOD_DATE})
    files_before, batches_before = _counts(client, project_id)

    response = client.post(
        f"{BASE}/{project_id}/batches",
        json=_location_batch_body(
            parent, "bad_date", {"mode": "single", "start_date": OUT_OF_WINDOW_DATE}
        ),
    )

    assert response.status_code == 400, response.text
    detail = response.json()["detail"]
    assert OUT_OF_WINDOW_DATE in detail
    # The message must name the model's window, not just say "invalid".
    assert "valid for dates from" in detail
    assert "No files were created." in detail
    # And the constant fallback field must not appear in the message at all.
    assert "9578" not in detail

    assert _counts(client, project_id) == (files_before, batches_before)


def test_every_bad_date_in_a_sweep_is_reported_at_once(
    client: TestClient, project: dict
) -> None:
    """Validate the whole expansion up front, not one failure at a time."""
    project_id = project["id"]
    parent = _make_cable_file(client, project_id, {"wmm_date": GOOD_DATE})

    # A daily sweep of three consecutive out-of-window days.
    response = client.post(
        f"{BASE}/{project_id}/batches",
        json=_location_batch_body(
            parent,
            "bad_range",
            {"mode": "daily", "start_date": "11/01/2024", "end_date": "13/01/2024"},
        ),
    )

    assert response.status_code == 400, response.text
    detail = response.json()["detail"]
    for day in ("11/01/2024", "12/01/2024", "13/01/2024"):
        assert day in detail, detail
    assert "3 date(s) cannot be used" in detail


def test_malformed_date_is_rejected_by_the_model(client: TestClient, project: dict) -> None:
    """The format check lives in the Pydantic model, so this is a 422."""
    project_id = project["id"]
    parent = _make_cable_file(client, project_id, {"wmm_date": GOOD_DATE})

    response = client.post(
        f"{BASE}/{project_id}/batches",
        json=_location_batch_body(
            parent, "bad_format", {"mode": "single", "start_date": "2026-06-15"}
        ),
    )

    assert response.status_code == 422, response.text
    assert "DD/MM/YYYY" in json.dumps(response.json())


def test_trailing_garbage_no_longer_parses_as_a_date(
    client: TestClient, project: dict
) -> None:
    """An unanchored pattern would accept '13/01/2024-ish'."""
    project_id = project["id"]
    parent = _make_cable_file(client, project_id, {"wmm_date": GOOD_DATE})

    response = client.post(
        f"{BASE}/{project_id}/batches",
        json=_location_batch_body(
            parent, "garbage", {"mode": "single", "start_date": "13/01/2024-ish"}
        ),
    )

    assert response.status_code == 422, response.text


def test_reversed_daily_range_is_rejected(client: TestClient, project: dict) -> None:
    project_id = project["id"]
    parent = _make_cable_file(client, project_id, {"wmm_date": GOOD_DATE})

    response = client.post(
        f"{BASE}/{project_id}/batches",
        json=_location_batch_body(
            parent,
            "reversed",
            {"mode": "daily", "start_date": "20/06/2026", "end_date": "15/06/2026"},
        ),
    )

    assert response.status_code == 422, response.text
    assert "before the start date" in json.dumps(response.json())


def test_batch_without_any_date_is_rejected(client: TestClient, project: dict) -> None:
    """No date sweep and no wmm_date on the parent: refuse rather than guess."""
    project_id = project["id"]
    parent = _make_cable_file(client, project_id, {"I_DC": "1000"})

    response = client.post(
        f"{BASE}/{project_id}/batches",
        json=_location_batch_body(parent, "no_date", None),
    )

    assert response.status_code == 400, response.text
    assert "no WMM date" in response.json()["detail"]


def test_in_window_location_batch_succeeds_with_real_earth_fields(
    client: TestClient, project: dict
) -> None:
    """The happy path works — and the Earth field is not the fallback constant."""
    project_id = project["id"]
    parent = _make_cable_file(client, project_id, {"wmm_date": GOOD_DATE})

    response = client.post(
        f"{BASE}/{project_id}/batches",
        json=_location_batch_body(
            parent, "good_date", {"mode": "single", "start_date": GOOD_DATE}
        ),
    )
    assert response.status_code == 201, response.text
    batch = response.json()
    assert batch["total_runs"] == 3

    runs = client.get(f"{BASE}/{project_id}/batches/{batch['id']}/runs")
    assert runs.status_code == 200, runs.text
    rows = runs.json()["runs"]
    assert len(rows) == 3

    # Each generated file carries a genuine per-point WMM lookup.
    seen_x: set[str] = set()
    for row in rows:
        data = client.get(f"{BASE}/{project_id}/files/{row['file_id']}/data")
        assert data.status_code == 200, data.text
        params = data.json()["params"]
        assert params["wmm_date"] == GOOD_DATE
        bx = float(params["B_earth_X"])
        # A constant fallback would write exactly 9578/2588/53601 nT everywhere.
        assert abs(bx - 9578.0) > 1e-6
        seen_x.add(params["B_earth_X"])

    # Points differ in latitude, so the field differs point to point.
    assert len(seen_x) == 3


# ── Export / import v2 ──────────────────────────────────────────────────

@pytest.fixture
def populated_project(client: TestClient, project: dict) -> dict:
    """A project holding a file, a location batch, and a run with items.

    The run rows are inserted directly rather than computed: this module is
    testing storage, and the run engine is covered by its own tests. Columns are read from the live schema so added columns do not
    break this fixture.
    """
    project_id = project["id"]
    parent = _make_cable_file(client, project_id, {"wmm_date": GOOD_DATE, "I_DC": "1200"})

    response = client.post(
        f"{BASE}/{project_id}/batches",
        json=_location_batch_body(
            parent, f"exp_{uuid.uuid4().hex[:6]}", {"mode": "single", "start_date": GOOD_DATE}
        ),
    )
    assert response.status_code == 201, response.text
    batch_id = response.json()["id"]

    run_id = uuid.uuid4().hex
    with sqlite3.connect(str(DB_PATH)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys=ON")
        run_cols = table_columns(conn, "runs")
        assert run_cols, "runs table missing — the runs schema did not initialise"
        conn.execute(
            """INSERT INTO runs
                 (id, project_id, name, input_kind, input_id, input_label,
                  analysis, options, input_snapshot, status, results, plots,
                  endpoint, progress_done, progress_total)
               VALUES (?, ?, 'Run 1', 'batch', ?, 'Transect', 'batch-sweep',
                       '{}', '{}', 'done', ?, ?, '/api/dc-bipole/calculate', 3, 3)""",
            (run_id, project_id, batch_id, json.dumps({"peak_b": 1.25}),
             json.dumps([{"type": "line", "x": [0, 1], "y": [0, 1]}])),
        )
        member = conn.execute(
            "SELECT id FROM project_files WHERE batch_folder_id = ? ORDER BY batch_run_number",
            (batch_id,),
        ).fetchone()
        conn.execute(
            """INSERT INTO run_items (run_id, file_id, run_number, params, peak_b, status)
               VALUES (?, ?, 1, '{}', 1.25, 'done')""",
            (run_id, member["id"]),
        )
        conn.commit()

    return {"project_id": project_id, "parent_file_id": parent,
            "batch_id": batch_id, "run_id": run_id}


def test_export_is_version_2_and_carries_every_table(
    client: TestClient, populated_project: dict
) -> None:
    project_id = populated_project["project_id"]
    response = client.get(f"{BASE}/{project_id}/export")
    assert response.status_code == 200, response.text
    assert response.headers.get("X-EM-Export-Version") == str(EXPORT_VERSION)

    doc = response.json()
    assert doc["version"] == 2
    assert doc["exported_at"] and doc["app_version"]
    assert doc["project"]["id"] == project_id

    # The manifest counts must agree with the payload.
    for key in ("files", "batch_folders", "batch_sweep_axes",
                "batch_run_parameters", "runs", "run_items"):
        assert doc["counts"][key] == len(doc[key]), key

    assert doc["counts"]["files"] == 4          # parent + 3 generated runs
    assert doc["counts"]["batch_folders"] == 1
    assert doc["counts"]["runs"] == 1
    assert doc["counts"]["run_items"] == 1
    assert doc["counts"]["batch_sweep_axes"] > 0
    assert doc["counts"]["batch_run_parameters"] > 0

    # v1 carried only a project row and the legacy blobs; v2 must carry the real payload.
    generated = [f for f in doc["files"] if f["batch_folder_id"]]
    assert len(generated) == 3
    assert json.loads(generated[0]["file_data"])["params"]["B_earth_X"]
    assert json.loads(doc["runs"][0]["plots"])[0]["type"] == "line"


def test_import_v2_round_trips_into_the_same_db(
    client: TestClient, populated_project: dict
) -> None:
    """Counts match, every id is new, and every relationship survives."""
    source_id = populated_project["project_id"]
    doc = client.get(f"{BASE}/{source_id}/export").json()

    response = client.post(f"{BASE}/import", json=doc)
    assert response.status_code == 201, response.text
    imported = response.json()
    new_id = imported["id"]

    try:
        assert new_id != source_id
        # The source project still exists, so the name must have been made unique.
        assert imported["name"] != doc["project"]["name"]
        assert "(imported)" in imported["name"]
        assert imported["counts"] == doc["counts"]

        with sqlite3.connect(str(DB_PATH)) as conn:
            conn.row_factory = sqlite3.Row

            old_files = {r["id"] for r in conn.execute(
                "SELECT id FROM project_files WHERE project_id = ?", (source_id,))}
            new_files = {r["id"] for r in conn.execute(
                "SELECT id FROM project_files WHERE project_id = ?", (new_id,))}
            assert len(new_files) == len(old_files) == 4
            assert not (new_files & old_files), "ids were reused"

            new_batches = conn.execute(
                "SELECT * FROM batch_folders WHERE project_id = ?", (new_id,)).fetchall()
            assert len(new_batches) == 1
            batch = new_batches[0]
            assert batch["id"] != populated_project["batch_id"]
            # The batch still points at a file inside the imported project.
            assert batch["parent_file_id"] in new_files

            members = conn.execute(
                "SELECT id FROM project_files WHERE batch_folder_id = ?", (batch["id"],)
            ).fetchall()
            assert len(members) == 3, "batch_folder_id was not re-pointed"

            axes = conn.execute(
                "SELECT COUNT(*) FROM batch_sweep_axes WHERE batch_id = ?", (batch["id"],)
            ).fetchone()[0]
            assert axes == doc["counts"]["batch_sweep_axes"]

            params = conn.execute(
                "SELECT file_id FROM batch_run_parameters WHERE batch_id = ?", (batch["id"],)
            ).fetchall()
            assert params, "run parameters were dropped"
            assert all(p["file_id"] in new_files for p in params)

            runs = conn.execute(
                "SELECT * FROM runs WHERE project_id = ?", (new_id,)).fetchall()
            assert len(runs) == 1
            run = runs[0]
            assert run["id"] != populated_project["run_id"]
            # A batch run's input_id is a batch folder id and must be remapped.
            assert run["input_id"] == batch["id"]
            assert json.loads(run["plots"])[0]["type"] == "line"

            items = conn.execute(
                "SELECT * FROM run_items WHERE run_id = ?", (run["id"],)).fetchall()
            assert len(items) == 1
            assert items[0]["file_id"] in new_files
    finally:
        client.delete(f"{BASE}/{new_id}")


def test_import_v2_honours_a_name_override(client: TestClient, populated_project: dict) -> None:
    doc = client.get(f"{BASE}/{populated_project['project_id']}/export").json()
    doc["name"] = "Renamed On Import"

    response = client.post(f"{BASE}/import", json=doc)
    assert response.status_code == 201, response.text
    body = response.json()
    try:
        assert body["name"] == "Renamed On Import"
    finally:
        client.delete(f"{BASE}/{body['id']}")


def test_import_v1_still_works(client: TestClient) -> None:
    """The original two-field format must keep importing."""
    legacy = {
        "version": 1,
        "project": {"name": "Legacy Project", "description": "from v1"},
        "data": {"hvac_params": {"f": 50}, "dc_params": None,
                 "wmm_params": None, "cable_3d_params": None},
    }
    response = client.post(f"{BASE}/import", json=legacy)
    assert response.status_code == 201, response.text
    body = response.json()
    try:
        assert body["version"] == 1
        data = client.get(f"{BASE}/{body['id']}/data")
        assert data.status_code == 200
        assert data.json()["hvac_params"] == {"f": 50}
    finally:
        client.delete(f"{BASE}/{body['id']}")


def test_import_rejects_an_unknown_version(client: TestClient) -> None:
    response = client.post(f"{BASE}/import", json={"version": 99, "project": {"name": "x"}})
    assert response.status_code == 400, response.text
    assert "Unsupported export version" in response.json()["detail"]


def test_a_failed_import_writes_nothing(client: TestClient, populated_project: dict) -> None:
    """Atomicity: a corrupt section must not leave a half-imported project."""
    doc = client.get(f"{BASE}/{populated_project['project_id']}/export").json()
    doc["name"] = "Atomic Import Probe"
    # A run row whose NOT NULL columns are missing fails at insert time, well
    # after the project, files and batch rows have been written.
    doc["runs"] = [{"id": uuid.uuid4().hex}]

    before = len(client.get(f"{BASE}/").json())
    response = client.post(f"{BASE}/import", json=doc)
    assert response.status_code == 400, response.text
    assert "nothing was written" in response.json()["detail"]

    after = client.get(f"{BASE}/").json()
    assert len(after) == before
    assert not any(p["name"] == "Atomic Import Probe" for p in after)


# ── Backup / restore ────────────────────────────────────────────────────

def test_backup_returns_a_sound_sqlite_snapshot(
    client: TestClient, populated_project: dict, tmp_path: Path
) -> None:
    response = client.get(f"{BASE}/backup")
    assert response.status_code == 200, response.text
    assert "electrofish-backup-" in response.headers["content-disposition"]
    assert response.headers["content-disposition"].endswith('.db"')

    snapshot = tmp_path / "snapshot.db"
    snapshot.write_bytes(response.content)
    assert snapshot.read_bytes()[:16] == b"SQLite format 3\x00"

    conn = sqlite3.connect(f"file:{snapshot}?mode=ro", uri=True)
    try:
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        tables = {r[0] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'")}
        assert {"projects", "project_files", "batch_folders", "runs"} <= tables
        # WAL content must be in the snapshot: the project created moments ago
        # may still be sitting in local_projects.db-wal, which a naive file
        # copy would miss entirely.
        found = conn.execute(
            "SELECT COUNT(*) FROM projects WHERE id = ?",
            (populated_project["project_id"],),
        ).fetchone()[0]
        assert found == 1, "the backup missed rows still in the WAL"
    finally:
        conn.close()


def test_backup_filename_carries_the_timestamp_it_is_given(client: TestClient) -> None:
    response = client.get(f"{BASE}/backup", params={"timestamp": "20260922T101500Z"})
    assert response.status_code == 200
    assert "20260922T101500Z" in response.headers["content-disposition"]
    # And a hostile one is sanitised rather than reflected into the filename.
    response = client.get(f"{BASE}/backup", params={"timestamp": '../../evil"name'})
    assert response.status_code == 200
    disposition = response.headers["content-disposition"]
    assert ".." not in disposition and "/" not in disposition


def test_backup_is_not_read_as_a_project_id(client: TestClient) -> None:
    """`/backup` is declared before `/{project_id}`; prove the order holds."""
    response = client.get(f"{BASE}/backup")
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/vnd.sqlite3"


def test_restore_rejects_a_file_that_is_not_sqlite(client: TestClient) -> None:
    response = client.post(
        f"{BASE}/restore",
        files={"file": ("notes.txt", b"just some text, definitely not a database", "text/plain")},
    )
    assert response.status_code == 400, response.text
    assert "not a SQLite database" in response.json()["detail"]


def test_restore_rejects_an_empty_upload(client: TestClient) -> None:
    response = client.post(
        f"{BASE}/restore", files={"file": ("empty.db", b"", "application/octet-stream")}
    )
    assert response.status_code == 400, response.text
    assert "empty" in response.json()["detail"]


def test_restore_rejects_an_unrelated_sqlite_database(
    client: TestClient, tmp_path: Path
) -> None:
    """A valid SQLite file that is not ours must not become the app's storage."""
    stranger = tmp_path / "browser-history.db"
    conn = sqlite3.connect(str(stranger))
    conn.execute("CREATE TABLE visits (url TEXT)")
    conn.commit()
    conn.close()

    response = client.post(
        f"{BASE}/restore",
        files={"file": ("browser-history.db", stranger.read_bytes(), "application/octet-stream")},
    )
    assert response.status_code == 400, response.text
    assert "ElectroFISH database" in response.json()["detail"]
    assert not DB_PATH.with_name(DB_PATH.name + ".restored").exists()


def test_restore_accepts_tables_the_live_schema_has_grown(client: TestClient) -> None:
    """The whitelist tracks the live schema, so new tables stay restorable.

    Regression guard: a static list that omits `schema_migrations`, which
    another module creates at import time, would make the restore endpoint
    reject every backup the running app takes.
    """
    from api.local_projects import _accepted_tables

    accepted = _accepted_tables()
    with sqlite3.connect(str(DB_PATH)) as conn:
        live = {r[0] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table'")}
    assert live <= accepted, live - accepted
    assert "visits" not in accepted


def test_restore_stages_a_valid_backup_without_touching_the_live_db(
    client: TestClient, populated_project: dict
) -> None:
    """The live file must survive untouched; the upload waits for a restart."""
    snapshot = client.get(f"{BASE}/backup").content
    # The database runs in WAL mode, so its main file lags the log until a
    # checkpoint folds the log in. Fold it in now; otherwise a checkpoint
    # during the request changes the file's bytes but not its contents.
    with closing(sqlite3.connect(DB_PATH)) as conn:
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    live_before = DB_PATH.read_bytes()
    pending = DB_PATH.with_name(DB_PATH.name + ".restored")

    try:
        response = client.post(
            f"{BASE}/restore",
            files={"file": ("backup.db", snapshot, "application/octet-stream")},
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["restart_required"] is True
        assert body["status"] == "pending_restart"
        assert "Restart" in body["message"]
        assert body["counts"]["projects"] >= 1

        assert pending.is_file(), "the upload was not staged"
        assert pending.read_bytes() == snapshot
        # Nothing in the live database changed.
        assert DB_PATH.read_bytes() == live_before
        assert client.get(f"{BASE}/{populated_project['project_id']}").status_code == 200
    finally:
        # Leave no staged file behind: the next interpreter start would adopt
        # it, and on a developer's machine that would be a real restore.
        pending.unlink(missing_ok=True)
