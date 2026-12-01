"""Run names: the earlier dotted form is renamed once, other names are not."""

from __future__ import annotations

import uuid

from api import migrations
from api.local_projects import get_db
from main import app  # noqa: F401  (registers every migration and applies them)


def test_a_dotted_auto_name_takes_the_current_form() -> None:
    assert migrations.dotless_run_name("DC bipole · Area map · #2") == "DC bipole: Area map 2"
    assert (
        migrations.dotless_run_name("Cable HVAC #1 · Cross-section field map · #12")
        == "Cable HVAC #1: Cross-section field map 12"
    )
    assert (
        migrations.dotless_run_name("Route v3 · monopole · Route profile · #1")
        == "Route v3 · monopole: Route profile 1"
    )


def test_other_names_are_left_alone() -> None:
    for name in (
        "Survey baseline",
        "DC bipole: Area map 3",
        "Route v3 · monopole + return · 649.3 km",
        "DC bipole · Area map · final",
        "",
    ):
        assert migrations.dotless_run_name(name) is None


def test_the_migration_renames_stored_runs() -> None:
    assert 41 in {m.version for m in migrations.registered()}
    assert 41 in migrations.applied_versions()
    dotted = f"Cable {uuid.uuid4().hex[:6]} · Route profile · #4"
    typed = f"Typed {uuid.uuid4().hex[:6]} · notes"
    with get_db() as conn:
        project = conn.execute("SELECT id FROM projects LIMIT 1").fetchone()
        project_id = project[0] if project else None
        if project_id is None:
            project_id = uuid.uuid4().hex
            conn.execute(
                "INSERT INTO projects (id, name, description, created_at, updated_at) "
                "VALUES (?, 'Names', '', datetime('now'), datetime('now'))",
                (project_id,),
            )
        ids = []
        for name in (dotted, typed):
            run_id = uuid.uuid4().hex
            ids.append(run_id)
            conn.execute(
                "INSERT INTO runs (id, project_id, name, status, input_kind, input_id, input_label, "
                "analysis, options, created_at) "
                "VALUES (?, ?, ?, 'done', 'file', 'f', 'f', 'dc-route-profile', '{}', datetime('now'))",
                (run_id, project_id, name),
            )
        migrations._m41_dotless_run_names(conn)
        names = [conn.execute("SELECT name FROM runs WHERE id = ?", (i,)).fetchone()[0] for i in ids]
        for run_id in ids:
            conn.execute("DELETE FROM runs WHERE id = ?", (run_id,))
    assert names == [dotted.replace(" · Route profile · #4", ": Route profile 4"), typed]
