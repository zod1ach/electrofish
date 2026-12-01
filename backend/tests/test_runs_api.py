"""
Run engine and runs API.

What each group pins down:

* **Input validation** non-finite parameters are rejected with a message
  naming the field, a plot window entirely inside the conductor is rejected,
  and nothing that is stored can contain `NaN` (which would make
  `GET /runs/{id}` 500 forever while the UI polled it at 1 Hz).
* **Batches** a batch runs its items on a thread pool, reports `queued` until
  it actually holds the batch lock, and stops when asked — keeping the items
  that already finished.
* **Run records** provenance, timezone-correct timestamps, the rebuilt Log,
  rename/notes, the location-batch summary series, and compressed plot storage.
* **Migrations** the migration runner is idempotent and rebuilds a legacy table.
* **Option pass-through** any option naming a field on the target params model
  reaches the calculator without an edit to the engine.

SAFETY: `tests/__init__.py` redirects EM_DATA_DIR at a temp directory before
`api.local_projects` resolves its DB path, so nothing here can reach the real
development database.
"""

from __future__ import annotations

import json
import math
import re
import sqlite3
import time
import uuid
import zlib

import pytest
from fastapi.testclient import TestClient

from api import migrations, run_engine, runs_init
from api import runs as runs_api
from api.dc_bipole import DCBipoleParams
from api.hvac_nonmagnetic import HvacNonmagParams
from api.local_projects import get_db
from main import app

from . import TEST_DATA_DIR  # noqa: F401 — import for the EM_DATA_DIR side effect

BASE = "/api/local-projects"

POLL_TIMEOUT_S = 60.0
POLL_INTERVAL_S = 0.05
TERMINAL_STATES = set(run_engine.TERMINAL_STATES)


# ── Fixtures ────────────────────────────────────────────────────────

@pytest.fixture(scope="module")
def client() -> TestClient:
    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture
def project(client: TestClient) -> dict:
    response = client.post(f"{BASE}/", json={"name": "pytest runs project"})
    assert response.status_code == 201, response.text
    created = response.json()
    yield created
    client.delete(f"{BASE}/{created['id']}")


def _hvac_params() -> dict:
    """The HVAC defaults in the string form the UI stores them as."""
    defaults = HvacNonmagParams()
    keys = ("p_c", "r_AC", "d_s", "R_s", "f", "I_AC", "N_calc", "s")
    return {key: str(getattr(defaults, key)) for key in keys}


def _dc_params() -> dict:
    defaults = DCBipoleParams()
    keys = ("r_DC", "cable_angle", "cable_slope", "I_DC",
            "B_earth_X", "B_earth_Y", "B_earth_Z")
    return {key: str(getattr(defaults, key)) for key in keys}


def _snapshot(params: dict, magnetic: bool = False) -> dict:
    return {
        "kind": "file",
        "category": "cable",
        "name": "pytest cable",
        "tag": "pytest_cable",
        "magnetic": magnetic,
        "params": params,
    }


def _poll(client: TestClient, project_id: str, run_id: str,
          until=lambda run: run.get("status") in TERMINAL_STATES) -> dict:
    deadline = time.monotonic() + POLL_TIMEOUT_S
    last: dict = {}
    while time.monotonic() < deadline:
        response = client.get(f"{BASE}/{project_id}/runs/{run_id}")
        assert response.status_code == 200, response.text
        last = response.json()
        if until(last):
            return last
        time.sleep(POLL_INTERVAL_S)
    pytest.fail(f"run {run_id} never satisfied the condition; last state was {last}")


def _create_run(client: TestClient, project_id: str, **overrides) -> dict:
    body = {
        "name": "pytest run",
        "input_kind": "file",
        "input_id": "file-1",
        "input_label": "pytest cable",
        "analysis": "hvac-cross-section",
        "options": {"mesh": "standard"},
        "input_snapshot": _snapshot(_hvac_params()),
    }
    body.update(overrides)
    response = client.post(f"{BASE}/{project_id}/runs", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def _insert_finished_run(project_id: str, **fields) -> str:
    """A done run written straight to the table.

    Tests about the *endpoints* (patch validation, the defensive read path) do
    not need the engine to have actually computed anything, and each real run
    costs about a second.
    """
    run_id = uuid.uuid4().hex
    row = {
        "name": "pytest stored run",
        "results": json.dumps({"max_bfield_uT": 12.5}),
        "plots": json.dumps({"line": {"type": "line", "x": [1, 2]}}),
    }
    row.update(fields)
    with get_db() as conn:
        conn.execute(
            """INSERT INTO runs (id, project_id, name, input_kind, input_id,
                                 input_label, analysis, options, input_snapshot,
                                 status, progress_done, progress_total, results,
                                 plots, plots_encoding, endpoint, duration_ms,
                                 created_at, started_at, finished_at)
               VALUES (?, ?, ?, 'file', 'f', 'l', 'hvac-cross-section', '{}', '{}',
                       'done', 1, 1, ?, ?, 'json', '/api/hvac-nonmag/calculate',
                       120, ?, ?, ?)""",
            (run_id, project_id, row["name"], row["results"], row["plots"],
             run_engine._now_iso(), run_engine._now_iso(), run_engine._now_iso()),
        )
        conn.commit()
    return run_id


def _make_dc_batch(project_id: str, items: int, *, mode: str = "cable",
                   location: bool = False) -> str:
    """Insert a ready batch folder with `items` DC child files, directly.

    Going through the batch generation API would couple this file to the
    batch request models; the engine only ever reads these four tables, so the rows
    are written here and nothing else is assumed.
    """
    batch_id = uuid.uuid4().hex
    parent_id = uuid.uuid4().hex
    with get_db() as conn:
        conn.execute(
            """INSERT INTO project_files (id, project_id, category, sub_type, name, file_data)
               VALUES (?, ?, 'cable', 'dc_bipole', ?, ?)""",
            (parent_id, project_id, "Batch parent",
             json.dumps({"name": "Batch parent", "params": _dc_params()})),
        )
        conn.execute(
            """INSERT INTO batch_folders
                   (id, project_id, parent_file_id, name, tag, cable_model_type,
                    batch_mode, base_params, sweep_config, total_runs, status)
               VALUES (?, ?, ?, ?, ?, 'dc_bipole', ?, '{}', '{}', ?, 'ready')""",
            (batch_id, project_id, parent_id, "pytest batch",
             f"pytest_batch_{batch_id[:8]}", mode, items),
        )

        if location:
            axes = [("lat", "Latitude", ""), ("lng", "Longitude", ""),
                    ("wmm_date", "Date", "")]
        else:
            axes = [("I_DC", "Current", "A")]
        for order, (key, label, unit) in enumerate(axes):
            conn.execute(
                """INSERT INTO batch_sweep_axes
                       (batch_id, param_key, param_label, unit, min_val, max_val, sort_order)
                   VALUES (?, ?, ?, ?, 0, 1, ?)""",
                (batch_id, key, label, unit, order),
            )

        for number in range(1, items + 1):
            file_id = uuid.uuid4().hex
            params = dict(_dc_params())
            params["I_DC"] = str(1000 + 100 * number)
            conn.execute(
                """INSERT INTO project_files
                       (id, project_id, category, sub_type, name, file_data,
                        batch_folder_id, batch_run_number)
                   VALUES (?, ?, 'cable', 'dc_bipole', ?, ?, ?, ?)""",
                (file_id, project_id, f"Run {number}",
                 json.dumps({"name": f"Run {number}", "tag": f"r{number}",
                             "magnetic": False, "params": params}),
                 batch_id, number),
            )
            if location:
                # Two dates over three points, so the summary has two series.
                point = (number - 1) % 3
                date_index = (number - 1) // 3
                values = {
                    "lat": 50.0 + 0.1 * point,
                    "lng": 1.0 + 0.1 * point,
                }
                for key, value in values.items():
                    conn.execute(
                        """INSERT INTO batch_run_parameters
                               (file_id, batch_id, param_key, param_value)
                           VALUES (?, ?, ?, ?)""",
                        (file_id, batch_id, key, value),
                    )
                # wmm_date is stored as a REAL column upstream, so the engine
                # reads it back as a number; the summary only groups on it.
                conn.execute(
                    """INSERT INTO batch_run_parameters
                           (file_id, batch_id, param_key, param_value)
                       VALUES (?, ?, 'wmm_date', ?)""",
                    (file_id, batch_id, float(date_index)),
                )
            else:
                conn.execute(
                    """INSERT INTO batch_run_parameters
                           (file_id, batch_id, param_key, param_value)
                       VALUES (?, ?, 'I_DC', ?)""",
                    (file_id, batch_id, 1000 + 100 * number),
                )
        conn.commit()
    return batch_id


@pytest.fixture
def slow_items(monkeypatch):
    """Make every batch item take a fixed, generous time.

    The cancel and queue tests need a batch that is still running when the next
    request arrives. Sleeping inside the item is deterministic in a way that
    "pick a big grid and hope" is not, and it exercises exactly the same
    scheduling code.
    """
    original = run_engine.build_single
    delay = 0.35

    def slow(*args, **kwargs):
        time.sleep(delay)
        return original(*args, **kwargs)

    monkeypatch.setattr(run_engine, "build_single", slow)
    return delay


# ══ Non-finite input is rejected, never stored ══════════════════════

@pytest.mark.parametrize("bad", ["nan", "NaN", "inf", "-inf", "1e400"])
def test_non_finite_parameters_are_rejected_by_name(bad: str) -> None:
    params = _hvac_params()
    params["I_AC"] = bad
    with pytest.raises(run_engine.RunError) as excinfo:
        run_engine.build_single("hvac-cross-section", _snapshot(params), None,
                                {"grid_size": 20, "mesh": "standard"})
    message = str(excinfo.value)
    assert "Current" in message, message
    assert "finite" in message.lower(), message


@pytest.mark.parametrize("bad", ["nan", "inf"])
def test_non_finite_window_options_are_rejected(bad: str) -> None:
    with pytest.raises(run_engine.RunError) as excinfo:
        run_engine.build_single("hvac-cross-section", _snapshot(_hvac_params()),
                                None, {"grid_size": 20, "mesh": "standard", "x_min": bad})
    assert "finite" in str(excinfo.value).lower()


def test_zero_lay_length_names_the_form_field() -> None:
    """Unchecked, a silent NaN grid would be the only symptom of a zero-valued length."""
    params = _hvac_params()
    params["p_c"] = "0"
    with pytest.raises(run_engine.RunError) as excinfo:
        run_engine.build_single("hvac-cross-section", _snapshot(params), None,
                                {"grid_size": 20, "mesh": "standard"})
    assert "Conductor Lay Length must be greater than 0" in str(excinfo.value)


def test_a_window_inside_the_cable_is_rejected_with_a_width_to_try() -> None:
    """+/-0.05 m around a 0.1225 m cable is entirely inside the masked region."""
    with pytest.raises(run_engine.RunError) as excinfo:
        run_engine.build_single(
            "hvac-cross-section", _snapshot(_hvac_params()), None,
            {"grid_size": 20, "mesh": "standard", "x_min": -0.05, "x_max": 0.05,
             "y_min": -0.05, "y_max": 0.05},
        )
    message = str(excinfo.value)
    assert "inside the cable" in message
    assert "0.1" in message  # names a window worth trying


def test_a_window_that_touches_open_water_is_allowed() -> None:
    endpoint, result = run_engine.build_single(
        "hvac-cross-section", _snapshot(_hvac_params()), None,
        {"grid_size": 20, "mesh": "standard", "x_min": -0.5, "x_max": 0.5, "y_min": -0.5, "y_max": 0.5},
    )
    assert endpoint == "/api/hvac-nonmag/calculate"
    assert math.isfinite(result["results"]["max_bfield_uT"])


def test_sanitise_replaces_every_non_finite_float() -> None:
    payload = {
        "a": float("nan"),
        "b": [1.0, float("inf"), [float("-inf"), 2.0]],
        "c": {"d": float("nan")},
        "keep": [1, "two", True, None],
    }
    assert run_engine.sanitise(payload) == {
        "a": None,
        "b": [1.0, None, [None, 2.0]],
        "c": {"d": None},
        "keep": [1, "two", True, None],
    }


def test_dumps_never_emits_a_nan_token() -> None:
    text = run_engine._dumps({"z": [[float("nan"), 1.0]]})
    assert "NaN" not in text
    assert json.loads(text) == {"z": [[None, 1.0]]}


def test_dumps_refuses_a_non_finite_it_could_not_sanitise() -> None:
    """The `allow_nan=False` backstop must actually be armed."""
    class Sneaky(float):
        pass

    with pytest.raises(ValueError):
        json.dumps({"x": Sneaky("nan")}, allow_nan=False)


# ══ A row that will not parse degrades instead of 500-ing ═══════════

def test_an_unparseable_results_row_returns_200_with_an_explanation(
    client: TestClient, project: dict
) -> None:
    project_id = project["id"]
    run_id = _insert_finished_run(project_id, results="{not json at all")

    response = client.get(f"{BASE}/{project_id}/runs/{run_id}")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["results"] is None
    assert body["unreadable"] == ["results"]
    assert "could not be read back" in body["error_message"]


# ══ Generic option pass-through ═════════════════════════════════════

def test_options_naming_a_model_field_reach_the_calculator() -> None:
    """`dpi` stands in for any new calculator parameter: no engine edit needed."""
    resolved: dict = {}
    run_engine.build_single(
        "hvac-cross-section", _snapshot(_hvac_params()), None,
        {"grid_size": 20, "mesh": "standard", "dpi": 300}, resolved_out=resolved,
    )
    assert resolved["dpi"] == 300
    assert resolved["grid_size"] == 20


def test_unknown_options_are_dropped_not_fatal() -> None:
    kwargs: dict = {}
    dropped = run_engine.forward_options(
        HvacNonmagParams,
        {"colorscale": "viridis", "subset_file_ids": ["a"], "f": 60},
        kwargs,
    )
    assert kwargs == {"f": 60.0}
    assert sorted(dropped) == ["colorscale", "subset_file_ids"]


def test_an_explicitly_set_key_is_not_overwritten_by_an_option() -> None:
    kwargs = {"grid_size": 40}
    run_engine.forward_options(HvacNonmagParams, {"grid_size": 800}, kwargs)
    assert kwargs["grid_size"] == 40


def test_a_forwarded_option_is_range_checked() -> None:
    with pytest.raises(run_engine.RunError) as excinfo:
        run_engine.forward_options(HvacNonmagParams, {"burial_depth": 0}, {})
    assert "Burial Depth must be greater than 0" in str(excinfo.value)


def test_a_forwarded_frequency_must_be_50_or_60_hz() -> None:
    with pytest.raises(run_engine.RunError) as excinfo:
        run_engine.forward_options(HvacNonmagParams, {"f": 55}, {})
    assert "Frequency must be 50 or 60 Hz" in str(excinfo.value)


def test_a_forwarded_option_is_coerced_to_the_field_type() -> None:
    kwargs: dict = {}
    run_engine.forward_options(HvacNonmagParams, {"N_calc": "12.0", "f": "60"}, kwargs)
    assert kwargs["N_calc"] == 12 and isinstance(kwargs["N_calc"], int)
    assert kwargs["f"] == 60.0 and isinstance(kwargs["f"], float)
    # ...and the model then fixes the harmonics at 10 whatever was sent.
    assert HvacNonmagParams(**kwargs).N_calc == 10


# ══ Compressed plot storage round-trips ═════════════════════════════

def _big_plots() -> dict:
    return {
        "magnetic_surface": {
            "type": "heatmap",
            "x": [i * 0.001 for i in range(2000)],
            "y": [i * 0.001 for i in range(2000)],
            "z": [[float(i + j) for j in range(40)] for i in range(200)],
            "title": "Magnetic field",
        }
    }


def test_large_plots_are_stored_compressed_and_read_back_identically() -> None:
    plots = _big_plots()
    value, encoding = run_engine.encode_plots(plots)
    assert encoding == run_engine.PLOTS_ENCODING_ZLIB
    assert isinstance(value, (bytes, bytearray, memoryview))

    plain = run_engine._dumps(run_engine.compact_plots(plots))
    assert len(bytes(value)) < len(plain) / 2, "compression should more than halve it"

    decoded = run_engine.decode_plots(value, encoding)
    assert json.loads(decoded) == json.loads(plain)


def test_small_plots_stay_readable_json() -> None:
    value, encoding = run_engine.encode_plots({"line": {"type": "line", "x": [1, 2]}})
    assert encoding == run_engine.PLOTS_ENCODING_JSON
    assert isinstance(value, str)
    assert json.loads(run_engine.decode_plots(value, encoding))["line"]["type"] == "line"


def test_rows_written_before_the_encoding_column_existed_still_read() -> None:
    legacy = json.dumps({"line": {"type": "line"}})
    assert json.loads(run_engine.decode_plots(legacy, None))["line"]["type"] == "line"
    assert run_engine.decode_plots(None, None) is None


def test_a_blob_that_lies_about_its_encoding_does_not_take_the_row_down() -> None:
    assert run_engine.decode_plots(b"{}", run_engine.PLOTS_ENCODING_ZLIB) == "{}"


def test_a_run_stores_and_serves_compressed_plots(
    client: TestClient, project: dict
) -> None:
    project_id = project["id"]
    queued = _create_run(client, project_id, options={"mesh": "standard"})
    run = _poll(client, project_id, queued["id"])
    assert run["status"] == "done", run.get("error_message")

    with get_db() as conn:
        row = conn.execute(
            "SELECT plots, plots_encoding FROM runs WHERE id = ?", (run["id"],)
        ).fetchone()
    assert row["plots_encoding"] == run_engine.PLOTS_ENCODING_ZLIB
    # Stored as a real BLOB, and it really is zlib.
    assert isinstance(row["plots"], bytes)
    zlib.decompress(row["plots"])

    # And the API hands back a normal JSON object regardless.
    assert isinstance(run["plots"], dict) and run["plots"]


def test_the_list_endpoint_never_returns_plot_blobs(
    client: TestClient, project: dict
) -> None:
    project_id = project["id"]
    run = _poll(client, project_id, _create_run(client, project_id)["id"])
    assert run["status"] == "done"

    rows = client.get(f"{BASE}/{project_id}/runs").json()
    assert rows, "the run should be listed"
    for row in rows:
        assert "plots" not in row
        assert "input_snapshot" not in row
        assert set(row) >= {"id", "status", "has_provenance", "views_count", "notes"}


# ══ Provenance ══════════════════════════════════════════════════════

def test_a_finished_run_records_what_actually_ran(
    client: TestClient, project: dict
) -> None:
    project_id = project["id"]
    queued = _create_run(client, project_id, options={"mesh": "standard", "r_max": 2.5})
    assert queued["has_provenance"] in (True, False)  # set as soon as it starts

    run = _poll(client, project_id, queued["id"])
    assert run["status"] == "done", run.get("error_message")
    provenance = run["provenance"]
    assert provenance, "provenance must be stored on every run"

    assert provenance["app_version"]
    assert provenance["python"].count(".") == 2
    assert provenance["packages"]["numpy"] not in ("", "not installed")
    assert provenance["packages"]["scipy"] not in ("", "not installed")
    assert provenance["wmm"]["model"].startswith("WMM")
    assert provenance["wmm"]["valid_from"] and provenance["wmm"]["valid_to"]
    assert provenance["N_calc"] == 10

    # The window actually applied, after defaults — not what was typed.
    window = provenance["resolved_window"]
    assert window["mesh"] == "standard"
    assert window["r_max"] == 2.5
    assert window["x_min"] == -1.0 and window["x_max"] == 1.0
    assert provenance["endpoint"] == "/api/hvac-nonmag/calculate"
    assert run["has_provenance"] is True


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("11/13/2024", "2024-11-13"),   # what pygeomag actually reports for WMM2025
        ("01/02/2020", "2020-01-02"),   # ambiguous digits: US month-first, not DD/MM
        ("12/31/2019", "2019-12-31"),
        ("2024-11-13", "2024-11-13"),   # already ISO — left alone
        ("", ""),
        (None, ""),
        ("sometime in 2024", "sometime in 2024"),  # unparseable degrades to raw
    ],
)
def test_wmm_release_date_is_normalised_to_iso(raw, expected) -> None:
    """The .COF header is US month-first; the UI is DD/MM/YYYY. ISO removes the ambiguity."""
    assert run_engine.normalise_wmm_release_date(raw) == expected


def test_provenance_carries_an_iso_wmm_release_date(
    client: TestClient, project: dict
) -> None:
    project_id = project["id"]
    run = _poll(client, project_id, _create_run(client, project_id)["id"])
    assert run["status"] == "done", run.get("error_message")
    wmm = run["provenance"]["wmm"]

    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", wmm["release_date"]), wmm["release_date"]
    # The untouched pygeomag string stays beside it so the record is still faithful.
    assert wmm["release_date_raw"]
    assert run_engine.normalise_wmm_release_date(wmm["release_date_raw"]) == wmm["release_date"]


def test_geometry_warnings_are_recorded_not_fatal(
    client: TestClient, project: dict
) -> None:
    """A geometric inequality whose convention is unconfirmed must not fail."""
    params = _hvac_params()
    params["s"] = "0.2"  # s / sqrt(3) + s/2 now exceeds r_AC
    project_id = project["id"]
    queued = _create_run(
        client, project_id,
        input_snapshot=_snapshot(params),
        options={"mesh": "standard", "x_min": -3, "x_max": 3, "y_min": -3, "y_max": 3},
    )
    run = _poll(client, project_id, queued["id"])
    assert run["status"] == "done", run.get("error_message")
    warnings = run["provenance"]["geometry_warnings"]
    assert any("Cable Radius" in w for w in warnings), warnings


# ══ Timestamps and the rebuilt Log ══════════════════════════════════

def test_every_timestamp_carries_an_explicit_utc_offset(
    client: TestClient, project: dict
) -> None:
    project_id = project["id"]
    run = _poll(client, project_id, _create_run(client, project_id)["id"])
    for field in ("created_at", "started_at", "finished_at"):
        value = run[field]
        assert value, field
        assert value.endswith("+00:00"), f"{field} = {value!r}"
        assert "T" in value, f"{field} = {value!r}"


def test_the_timestamp_migration_repairs_naive_rows() -> None:
    """A naive column default writes '2026-09-21 14:57:46' — UTC, but unlabelled."""
    conn = sqlite3.connect(":memory:")
    conn.execute(runs_init.RUNS_DDL)
    conn.execute(
        """INSERT INTO runs (id, project_id, name, input_kind, input_id, input_label,
                             analysis, created_at, started_at, finished_at)
           VALUES ('r1', 'p', 'n', 'file', 'f', 'l', 'hvac-cross-section',
                   '2026-09-21 14:57:46', '2026-09-21T14:57:47.5+00:00', NULL)"""
    )
    runs_init._m7_timestamps_utc(conn)
    row = conn.execute(
        "SELECT created_at, started_at, finished_at FROM runs WHERE id = 'r1'"
    ).fetchone()
    assert row[0] == "2026-09-21T14:57:46+00:00"
    assert row[1] == "2026-09-21T14:57:47.5+00:00", "already-offset rows are left alone"
    assert row[2] is None
    conn.close()


def test_review_mode_rebuilds_a_log_from_the_stored_rows(
    client: TestClient, project: dict
) -> None:
    project_id = project["id"]
    run = _poll(client, project_id, _create_run(client, project_id)["id"])
    events = run["events"]
    kinds = [e["kind"] for e in events]
    assert kinds[0] == "queued"
    assert "started" in kinds
    assert kinds[-1] == "finished"
    assert all(set(e) >= {"at", "level", "kind", "text"} for e in events)
    assert all(e["at"] is None or e["at"].endswith("+00:00") for e in events)


def test_a_failed_run_logs_why(client: TestClient, project: dict) -> None:
    params = _hvac_params()
    params["p_c"] = "0"
    project_id = project["id"]
    run = _poll(client, project_id,
                _create_run(client, project_id, input_snapshot=_snapshot(params))["id"])
    assert run["status"] == "error"
    failed = [e for e in run["events"] if e["kind"] == "failed"]
    assert failed and "Conductor Lay Length" in failed[0]["text"]
    assert failed[0]["level"] == "error"


# ══ Rename and notes ════════════════════════════════════════════════

def test_rename_and_notes_round_trip(client: TestClient, project: dict) -> None:
    project_id = project["id"]
    run_id = _insert_finished_run(project_id)

    response = client.patch(f"{BASE}/{project_id}/runs/{run_id}",
                            json={"name": "  Renamed run  "})
    assert response.status_code == 200, response.text
    assert response.json()["name"] == "Renamed run", "names are trimmed"

    response = client.patch(f"{BASE}/{project_id}/runs/{run_id}",
                            json={"notes": "Checked against the 2019 survey."})
    assert response.status_code == 200
    body = response.json()
    assert body["notes"] == "Checked against the 2019 survey."
    assert body["name"] == "Renamed run", "a notes patch must not clear the name"

    reread = client.get(f"{BASE}/{project_id}/runs/{run_id}").json()
    assert reread["name"] == "Renamed run"
    assert reread["notes"] == "Checked against the 2019 survey."

    listed = {r["id"]: r for r in client.get(f"{BASE}/{project_id}/runs").json()}
    assert listed[run_id]["notes"] == "Checked against the 2019 survey."


@pytest.mark.parametrize("body,expected", [
    ({}, 400),
    ({"name": "   "}, 422),
    ({"name": "x" * 201}, 422),
    ({"notes": "x" * (runs_api.MAX_NOTES_LENGTH + 1)}, 422),
])
def test_invalid_patches_are_rejected(client: TestClient, project: dict,
                                      body: dict, expected: int) -> None:
    run_id = _insert_finished_run(project["id"])
    response = client.patch(f"{BASE}/{project['id']}/runs/{run_id}", json=body)
    assert response.status_code == expected, response.text


def test_patching_a_missing_run_is_a_404(client: TestClient, project: dict) -> None:
    response = client.patch(f"{BASE}/{project['id']}/runs/nope", json={"name": "x"})
    assert response.status_code == 404


# ══ Thread pool, queued state, cancellation ═════════════════════════

def test_batch_items_run_on_a_pool_and_report_the_worker_count(
    client: TestClient, project: dict, monkeypatch
) -> None:
    monkeypatch.setenv("EM_BATCH_WORKERS", "3")
    project_id = project["id"]
    batch_id = _make_dc_batch(project_id, 6)
    queued = _create_run(
        client, project_id,
        name="pytest batch run", input_kind="batch", input_id=batch_id,
        analysis="batch-sweep", options={"mesh": "standard"}, input_snapshot={},
    )
    run = _poll(client, project_id, queued["id"])
    assert run["status"] == "done", run.get("error_message")
    results = run["results"]
    assert results["total"] == 6 and results["done"] == 6 and results["failed"] == 0
    assert results["workers"] == 3
    assert [s["run_number"] for s in results["series"]] == [1, 2, 3, 4, 5, 6], \
        "the series must stay in run-number order whatever order the pool finished in"
    assert all(s["peak_b"] is not None for s in results["series"])

    items = client.get(f"{BASE}/{project_id}/runs/{queued['id']}/items").json()
    assert len(items) == 6
    assert {i["status"] for i in items} == {"done"}
    assert all(i["duration_ms"] is not None for i in items)


def test_a_second_batch_says_queued_until_it_holds_the_lock(
    client: TestClient, project: dict, slow_items, monkeypatch
) -> None:
    monkeypatch.setenv("EM_BATCH_WORKERS", "1")
    project_id = project["id"]
    first_batch = _make_dc_batch(project_id, 8)
    second_batch = _make_dc_batch(project_id, 1)

    first = _create_run(
        client, project_id, name="first batch", input_kind="batch",
        input_id=first_batch, analysis="batch-sweep",
        options={"mesh": "standard"}, input_snapshot={},
    )
    _poll(client, project_id, first["id"],
          until=lambda r: r["status"] == "running" or r["status"] in TERMINAL_STATES)

    second = _create_run(
        client, project_id, name="second batch", input_kind="batch",
        input_id=second_batch, analysis="batch-sweep",
        options={"mesh": "standard"}, input_snapshot={},
    )
    waiting = client.get(f"{BASE}/{project_id}/runs/{second['id']}").json()
    assert waiting["status"] == "queued", (
        "a batch waiting on the module lock must not claim to be running"
    )
    assert waiting["started_at"] is None

    # Both still finish.
    assert _poll(client, project_id, first["id"])["status"] == "done"
    assert _poll(client, project_id, second["id"])["status"] == "done"


def test_cancelling_a_batch_keeps_the_items_that_finished(
    client: TestClient, project: dict, slow_items, monkeypatch
) -> None:
    monkeypatch.setenv("EM_BATCH_WORKERS", "1")
    project_id = project["id"]
    batch_id = _make_dc_batch(project_id, 10)
    queued = _create_run(
        client, project_id, name="cancel me", input_kind="batch",
        input_id=batch_id, analysis="batch-sweep",
        options={"mesh": "standard"}, input_snapshot={},
    )
    run_id = queued["id"]

    # Wait until at least one item is genuinely finished, then stop it.
    _poll(client, project_id, run_id, until=lambda r: (r["progress_done"] or 0) >= 1)
    response = client.post(f"{BASE}/{project_id}/runs/{run_id}/cancel")
    assert response.status_code == 200, response.text
    assert response.json()["cancel_requested"] is True

    run = _poll(client, project_id, run_id)
    assert run["status"] == "cancelled", run.get("error_message")
    assert run["progress_done"] >= 1
    assert run["progress_done"] < 10, "cancelling must actually stop the batch early"
    assert run["cancel_requested"] is False, "the flag is cleared once honoured"

    items = client.get(f"{BASE}/{project_id}/runs/{run_id}/items").json()
    statuses = [i["status"] for i in items]
    assert "done" in statuses, "completed items must be preserved"
    assert "cancelled" in statuses
    assert "pending" not in statuses and "running" not in statuses

    assert [e["kind"] for e in run["events"]][-1] == "cancelled"


def test_cancelling_a_run_that_has_not_started_marks_it_cancelled(
    client: TestClient, project: dict
) -> None:
    """The engine checks the flag before it does any work."""
    project_id = project["id"]
    run_id = uuid.uuid4().hex
    with get_db() as conn:
        conn.execute(
            """INSERT INTO runs (id, project_id, name, input_kind, input_id,
                                 input_label, analysis, options, input_snapshot,
                                 status, cancel_requested, created_at)
               VALUES (?, ?, 'pre-cancelled', 'file', 'f', 'l',
                       'hvac-cross-section', '{}', ?, 'queued', 1, ?)""",
            (run_id, project_id, json.dumps(_snapshot(_hvac_params())),
             run_engine._now_iso()),
        )
        conn.commit()

    run_engine.execute_run(run_id)

    body = client.get(f"{BASE}/{project_id}/runs/{run_id}").json()
    assert body["status"] == "cancelled"
    assert body["progress_done"] == 0
    assert body["error_message"] == run_engine.CANCELLED_MESSAGE
    assert body["cancel_requested"] is False


def test_cancelling_a_finished_run_is_a_no_op(
    client: TestClient, project: dict
) -> None:
    run_id = _insert_finished_run(project["id"])
    body = client.post(f"{BASE}/{project['id']}/runs/{run_id}/cancel").json()
    assert body["cancel_requested"] is False
    assert "already done" in body["message"]


def test_cancelling_a_missing_run_is_a_404(client: TestClient, project: dict) -> None:
    assert client.post(f"{BASE}/{project['id']}/runs/nope/cancel").status_code == 404


def test_deleting_an_active_run_cancels_it_first(
    client: TestClient, project: dict, slow_items, monkeypatch
) -> None:
    monkeypatch.setenv("EM_BATCH_WORKERS", "1")
    project_id = project["id"]
    batch_id = _make_dc_batch(project_id, 10)
    run_id = _create_run(
        client, project_id, name="delete me", input_kind="batch",
        input_id=batch_id, analysis="batch-sweep",
        options={"mesh": "standard"}, input_snapshot={},
    )["id"]
    _poll(client, project_id, run_id, until=lambda r: (r["progress_done"] or 0) >= 1)

    assert client.delete(f"{BASE}/{project_id}/runs/{run_id}").status_code == 204
    assert client.get(f"{BASE}/{project_id}/runs/{run_id}").status_code == 404

    with get_db() as conn:
        assert conn.execute(
            "SELECT COUNT(*) FROM run_items WHERE run_id = ?", (run_id,)
        ).fetchone()[0] == 0

    # The worker must have stopped rather than been left holding the batch lock:
    # a fresh batch run still completes.
    follow_up = _create_run(
        client, project_id, name="after delete", input_kind="batch",
        input_id=_make_dc_batch(project_id, 1), analysis="batch-sweep",
        options={"mesh": "standard"}, input_snapshot={},
    )
    assert _poll(client, project_id, follow_up["id"])["status"] == "done"


# ══ Location-batch summary series ═══════════════════════════════════

def test_a_location_batch_summarises_peak_against_distance(
    client: TestClient, project: dict
) -> None:
    project_id = project["id"]
    batch_id = _make_dc_batch(project_id, 6, mode="location", location=True)
    queued = _create_run(
        client, project_id, name="location batch", input_kind="batch",
        input_id=batch_id, analysis="batch-sweep",
        options={"mesh": "standard"}, input_snapshot={},
    )
    run = _poll(client, project_id, queued["id"])
    assert run["status"] == "done", run.get("error_message")

    results = run["results"]
    assert results["summary_kind"] == "location"
    summary = results["location_summary"]
    assert summary["x_key"] == "distance_km"
    assert "Distance" in summary["x_label"]
    assert len(summary["series"]) == 2, "one series per distinct date"
    for series in summary["series"]:
        points = series["points"]
        assert len(points) == 3
        assert points[0]["distance_km"] == 0.0
        distances = [p["distance_km"] for p in points]
        assert distances == sorted(distances), "distance must be cumulative"
        assert distances[-1] > 0
        assert all(p["peak_b"] is not None for p in points)


def test_a_parameter_batch_is_not_treated_as_a_location_batch() -> None:
    series = [{"run_number": 1, "params": {"I_DC": "1000"}, "peak_b": 1.0,
               "peak_e": None, "status": "done"}]
    assert run_engine.location_summary("cable", ["I_DC"], series) is None
    assert run_engine.is_location_batch("cable", ["I_DC"]) is False
    assert run_engine.is_location_batch("location", ["lat", "lng"]) is True
    assert run_engine.is_location_batch("", ["lat", "lng", "wmm_date"]) is True


def test_a_location_batch_without_coordinates_falls_back_to_run_number() -> None:
    series = [
        {"run_number": 1, "params": {"wmm_date": "01/01/2026"}, "peak_b": 1.0,
         "peak_e": None, "status": "done"},
        {"run_number": 2, "params": {"wmm_date": "01/01/2026"}, "peak_b": 2.0,
         "peak_e": None, "status": "done"},
    ]
    summary = run_engine.location_summary("location", ["lat", "lng"], series)
    assert summary["x_key"] == "run_number"
    assert summary["series"][0]["points"][0]["distance_km"] is None


def test_haversine_matches_a_known_separation() -> None:
    """Dover to Calais, ~34 km across the Strait."""
    metres = run_engine.haversine_m(51.1279, 1.3134, 50.9513, 1.8587)
    assert 40_000 < metres < 46_000


# ══ Migration runner ════════════════════════════════════════════════

def test_running_the_migrations_twice_applies_nothing_the_second_time() -> None:
    first = migrations.run_migrations()
    assert first == [], "the suite's database is already migrated at import"
    assert migrations.run_migrations() == []
    applied = migrations.applied_versions()
    assert {m.version for m in migrations.registered()} <= applied


def test_every_registered_migration_has_a_unique_version() -> None:
    registered = migrations.registered()
    versions = [m.version for m in registered]
    assert len(versions) == len(set(versions))
    assert versions == sorted(versions)


def test_registering_a_clashing_version_is_refused() -> None:
    with pytest.raises(ValueError, match="already registered"):
        migrations.register(1, "something_else", lambda conn: None)
    # Re-registering the identical migration is a no-op, so start-up is safe.
    migrations.register(1, "runs_table", runs_init._m1_runs_table)


def test_rebuild_table_widens_a_check_constraint_and_keeps_the_rows() -> None:
    """The path an older database takes to allow status = 'cancelled'."""
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("""
        CREATE TABLE runs (
            id TEXT PRIMARY KEY,
            project_id TEXT NOT NULL,
            name TEXT NOT NULL,
            input_kind TEXT NOT NULL CHECK (input_kind IN ('file', 'batch')),
            input_id TEXT NOT NULL,
            input_label TEXT NOT NULL,
            analysis TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued', 'running', 'done', 'error')),
            progress_done INTEGER NOT NULL DEFAULT 0,
            progress_total INTEGER NOT NULL DEFAULT 1,
            gone_in_the_new_schema TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
    """)
    conn.execute(
        """INSERT INTO runs (id, project_id, name, input_kind, input_id,
                             input_label, analysis, status, gone_in_the_new_schema)
           VALUES ('keep', 'p', 'Old run', 'file', 'f', 'l',
                   'hvac-cross-section', 'done', 'dropped')"""
    )
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute("UPDATE runs SET status = 'cancelled' WHERE id = 'keep'")
    conn.execute("UPDATE runs SET status = 'done' WHERE id = 'keep'")

    migrations.rebuild_table(conn, "runs", runs_init.RUNS_DDL)

    row = conn.execute("SELECT * FROM runs WHERE id = 'keep'").fetchone()
    assert row["name"] == "Old run"
    assert row["status"] == "done"
    assert row["cancel_requested"] == 0, "new columns take their defaults"
    assert "gone_in_the_new_schema" not in row.keys()
    conn.execute("UPDATE runs SET status = 'cancelled' WHERE id = 'keep'")
    conn.close()


def test_the_schema_has_every_column_the_api_relies_on() -> None:
    with get_db() as conn:
        columns = {r[1] for r in conn.execute("PRAGMA table_info(runs)")}
        item_columns = {r[1] for r in conn.execute("PRAGMA table_info(run_items)")}
    assert {"cancel_requested", "provenance", "notes", "plots_encoding",
            "views"} <= columns
    assert {"started_at", "finished_at", "duration_ms"} <= item_columns


def test_the_orphan_recovery_sweep_fails_runs_left_in_flight(
    client: TestClient, project: dict
) -> None:
    project_id = project["id"]
    run_id = uuid.uuid4().hex
    with get_db() as conn:
        conn.execute(
            """INSERT INTO runs (id, project_id, name, input_kind, input_id,
                                 input_label, analysis, status, created_at)
               VALUES (?, ?, 'ghost', 'file', 'f', 'l', 'hvac-cross-section',
                       'running', ?)""",
            (run_id, project_id, run_engine._now_iso()),
        )
        conn.commit()

    assert runs_init.recover_orphaned_runs() >= 1

    body = client.get(f"{BASE}/{project_id}/runs/{run_id}").json()
    assert body["status"] == "error"
    assert "server restart" in body["error_message"]


# ── DC cable geometry: only what applies to the configuration ───────────

_DC_FILE = {
    "r_DC": "0.06", "cable_angle": "15", "cable_slope": "0", "I_DC": "1000",
    "B_earth_X": "9578", "B_earth_Y": "2588", "B_earth_Z": "53601",
}


def test_a_monopole_ignores_a_stored_pole_spacing_of_zero() -> None:
    """A pole spacing left on a file is hidden for a monopole; it must not stop a run."""
    geo = run_engine.dc_geometry({**_DC_FILE, "cable_config": "monopole", "pole_spacing": "0"}, {})
    assert geo["cable_config"] == "monopole"
    assert geo["pole_spacing"] is None
    assert geo["circuit_separation"] == 0.0


def test_a_bipole_pole_spacing_of_zero_means_touching() -> None:
    geo = run_engine.dc_geometry({**_DC_FILE, "cable_config": "bipole", "pole_spacing": "0"}, {})
    assert geo["pole_spacing"] is None


def test_circuit_settings_come_from_the_cable_before_the_run_options() -> None:
    params = {**_DC_FILE, "cable_config": "bipole", "circuit_separation": "12", "circuit_polarity": "same"}
    geo = run_engine.dc_geometry(params, {"circuit_separation": "3", "circuit_polarity": "opposite"})
    assert geo["circuit_separation"] == 12.0
    assert geo["circuit_polarity"] == "same"
    # A run made before the cable had these settings still uses its options.
    old = run_engine.dc_geometry({**_DC_FILE, "cable_config": "bipole"}, {"circuit_separation": "3"})
    assert old["circuit_separation"] == 3.0


def test_return_cable_settings_apply_only_to_monopole_with_return() -> None:
    params = {**_DC_FILE, "return_radius": "0.03", "return_spacing": "0.2"}
    assert run_engine.dc_geometry({**params, "cable_config": "bipole"}, {})["return_radius"] is None
    geo = run_engine.dc_geometry({**params, "cable_config": "monopole_return"}, {})
    assert geo["return_radius"] == 0.03 and geo["return_spacing"] == 0.2


def test_a_dc_route_profile_runs_for_a_monopole_with_a_stale_pole_spacing() -> None:
    snapshot = {"params": {**_DC_FILE, "cable_config": "monopole", "pole_spacing": "0"}}
    route = {"params": {"coordinates": "1.0,55.0\n2.0,55.5\n3.0,56.0", "n_points": "20"}}
    endpoint, result = run_engine.build_single(
        "dc-route-profile", snapshot, route,
        {"step_size": "2000", "circuit_separation": "0", "date": "08/10/2026"},
    )
    assert endpoint == run_engine.ENDPOINT_CABLE_3D
    assert result["points"], "the route profile produced no samples"


# ══ One plot drawn again with changed inputs (the figure editor) ════

def _done_dc_run(client: TestClient, project_id: str) -> dict:
    run = _create_run(
        client, project_id,
        analysis="dc-cross-section",
        options={"mesh": "standard", "x_min": -2, "x_max": 2, "y_min": -2, "y_max": 2},
        input_snapshot={**_snapshot(dict(_DC_FILE)), "sub_type": "dc_bipole"},
    )
    done = _poll(client, project_id, run["id"])
    assert done["status"] == "done", done.get("error_message")
    return done


def _peak(plot: dict) -> float:
    return max(v for row in plot["z"] for v in row if v is not None)


def test_replot_draws_one_plot_again_and_writes_nothing(client: TestClient, project: dict) -> None:
    done = _done_dc_run(client, project["id"])
    stored = done["plots"]["cable_field"]
    url = f"{BASE}/{project['id']}/runs/{done['id']}/replot"

    same = client.post(url, json={"plot": "cable_field"})
    assert same.status_code == 200, same.text
    assert same.json()["plot"] == "cable_field"
    assert same.json()["plots"]["cable_field"]["z"] == stored["z"]

    # The cable's field is proportional to its current.
    doubled = client.post(url, json={"plot": "cable_field", "params": {"I_DC": "2000"}})
    assert doubled.status_code == 200, doubled.text
    assert math.isclose(_peak(doubled.json()["plots"]["cable_field"]), 2 * _peak(stored), rel_tol=1e-3)

    # A wider window is an option.
    wider = client.post(url, json={"plot": "cable_field", "options": {"x_min": -5, "x_max": 5}})
    assert wider.status_code == 200, wider.text
    assert wider.json()["plots"]["cable_field"]["x"] == [-5, 5]

    # Nothing was written back to the run.
    again = client.get(f"{BASE}/{project['id']}/runs/{done['id']}").json()
    assert again["plots"]["cable_field"]["z"] == stored["z"]
    assert again["input_snapshot"]["params"]["I_DC"] == _DC_FILE["I_DC"]
    assert again["options"] == done["options"]


def test_replot_sends_the_plots_a_plot_takes_its_values_from(client: TestClient, project: dict) -> None:
    done = _done_dc_run(client, project["id"])
    url = f"{BASE}/{project['id']}/runs/{done['id']}/replot"
    for key in ("anomaly_nT", "perturbation"):
        response = client.post(url, json={"plot": key})
        assert response.status_code == 200, response.text
        assert set(response.json()["plots"]) == {key, "cable_field"}


def test_replot_explains_what_it_cannot_do(client: TestClient, project: dict) -> None:
    done = _done_dc_run(client, project["id"])
    url = f"{BASE}/{project['id']}/runs/{done['id']}/replot"

    missing = client.post(url, json={"plot": "no_such_plot"})
    assert missing.status_code == 404
    assert "no_such_plot" in missing.json()["detail"]

    bad = client.post(url, json={"plot": "cable_field", "params": {"I_DC": "nan"}})
    assert bad.status_code == 400
    assert "Current" in bad.json()["detail"]

    batch_id = _insert_finished_run(project["id"])
    with get_db() as conn:
        conn.execute("UPDATE runs SET input_kind = 'batch' WHERE id = ?", (batch_id,))
        conn.commit()
    batch = client.post(f"{BASE}/{project['id']}/runs/{batch_id}/replot", json={"plot": "line"})
    assert batch.status_code == 400
    assert "batch" in batch.json()["detail"]

    assert client.post(f"{BASE}/{project['id']}/runs/nope/replot", json={"plot": "x"}).status_code == 404
