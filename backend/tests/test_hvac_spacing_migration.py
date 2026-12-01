"""Migration 42: HVAC files holding the old default spacing and helix radius."""

from __future__ import annotations

import json
import uuid

from api import migrations
from api.local_projects import get_db
from main import app  # noqa: F401  (registers every migration and applies them)

OLD = {"p_c": "2.75", "R_h": "0.060391", "s": "0.0892", "r_AC": "0.1225", "I_AC": "1000"}


def _file(conn, project_id: str, sub_type: str, params: dict) -> str:
    file_id = uuid.uuid4().hex
    data = {"name": f"File {file_id[:6]}", "tag": f"f_{file_id[:8]}", "magnetic": False,
            "params": params}
    conn.execute(
        "INSERT INTO project_files (id, project_id, category, sub_type, name, file_data, "
        "created_at, updated_at) VALUES (?, ?, 'cable', ?, ?, ?, datetime('now'), datetime('now'))",
        (file_id, project_id, sub_type, data["name"], json.dumps(data)),
    )
    return file_id


def _params(conn, file_id: str) -> dict:
    row = conn.execute("SELECT file_data FROM project_files WHERE id = ?", (file_id,)).fetchone()
    return json.loads(row[0])["params"]


def test_the_pair_is_recognised_as_numbers() -> None:
    assert migrations.has_old_default_pair(OLD)
    assert migrations.has_old_default_pair({**OLD, "s": "0.08920", "R_h": "6.0391e-2"})
    assert not migrations.has_old_default_pair({**OLD, "s": "0.0893"})
    assert not migrations.has_old_default_pair({**OLD, "R_h": "0.06"})
    assert not migrations.has_old_default_pair({"s": "0.0892"})
    assert not migrations.has_old_default_pair({**OLD, "s": "abc"})
    assert not migrations.has_old_default_pair(None)


def test_the_migration_sets_the_spacing_of_the_old_pair_only() -> None:
    assert 42 in {m.version for m in migrations.registered()}
    assert 42 in migrations.applied_versions()
    project_id = uuid.uuid4().hex
    with get_db() as conn:
        conn.execute(
            "INSERT INTO projects (id, name, description, created_at, updated_at) "
            "VALUES (?, 'Spacing', '', datetime('now'), datetime('now'))",
            (project_id,),
        )
        old = _file(conn, project_id, "hvac", dict(OLD))
        other_s = _file(conn, project_id, "hvac", {**OLD, "s": "0.09"})
        other_r = _file(conn, project_id, "hvac", {**OLD, "R_h": "0.05"})
        dc = _file(conn, project_id, "dc_bipole", {**OLD, "r_DC": "0.06"})
        try:
            before = {i: _params(conn, i) for i in (other_s, other_r, dc)}
            migrations._m42_hvac_spacing_from_helix(conn)
            assert _params(conn, old) == {**OLD, "s": "0.1046"}
            for file_id, params in before.items():
                assert _params(conn, file_id) == params

            # A second pass changes nothing more.
            snapshot = {i: _params(conn, i) for i in (old, other_s, other_r, dc)}
            migrations._m42_hvac_spacing_from_helix(conn)
            assert {i: _params(conn, i) for i in snapshot} == snapshot
        finally:
            conn.execute("DELETE FROM project_files WHERE project_id = ?", (project_id,))
            conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
