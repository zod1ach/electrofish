"""
Schema for the Run Builder tables (`runs`, `run_items`).

Called from the project_files.py init chain at import time. Every DDL change
lives in a numbered migration registered with `api.migrations`, which applies
the pending set inside one transaction and records what it applied in
`schema_migrations`. Re-running is a no-op, so this is safe on every start.

There is deliberately no foreign key from `runs.project_id` to `projects`: the
schema predates the constraint and adding one means rebuilding the table.
Deleting a project removes its runs explicitly in `local_projects.delete_project`.

Version range: 1-99 is reserved for this module (see `api/migrations.py`).

Timestamps
----------
Every timestamp column stores ISO-8601 **with an explicit UTC offset**
(`2026-09-22T11:04:07.123456+00:00`). SQLite's `datetime('now')` is naive,
so the browser's `new Date(...)` would read it as local time and show
"Created" an hour out in BST. The engine therefore writes the value explicitly
on every INSERT; the column default is kept only as a belt-and-braces and
produces the same shape. Migration 7 repairs rows written by an older naive
default.
"""

from datetime import UTC, datetime

from .local_projects import get_db
from .logging_setup import get_logger
from .migrations import add_column, rebuild_table, register, run_migrations, table_sql

log = get_logger(__name__)

# Marker text written onto runs that were still in flight when the process died.
# The run_items sweep keys off this prefix, so keep the two in sync.
_INTERRUPTED_RUN_MESSAGE = (
    "Interrupted by a server restart. Re-run to compute again."
)
_INTERRUPTED_ITEM_MESSAGE = "Interrupted by a server restart."

#: Terminal statuses a run can hold. Anything else is still in flight.
RUN_STATUSES = ("queued", "running", "done", "error", "cancelled")
RUN_ITEM_STATUSES = ("pending", "running", "done", "error", "cancelled")

#: SQLite expression producing the same shape as `datetime.now(timezone.utc).isoformat()`.
_NOW_ISO_SQL = "strftime('%Y-%m-%dT%H:%M:%f', 'now') || '+00:00'"


# ── Table definitions ───────────────────────────────────────────────

RUNS_DDL = f"""
    CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        name TEXT NOT NULL,
        input_kind TEXT NOT NULL CHECK (input_kind IN ('file', 'batch')),
        input_id TEXT NOT NULL,
        input_label TEXT NOT NULL,
        secondary_input_id TEXT,
        analysis TEXT NOT NULL,
        options TEXT NOT NULL DEFAULT '{{}}',
        input_snapshot TEXT NOT NULL DEFAULT '{{}}',
        secondary_snapshot TEXT,
        status TEXT NOT NULL DEFAULT 'queued'
            CHECK (status IN ('queued', 'running', 'done', 'error', 'cancelled')),
        progress_done INTEGER NOT NULL DEFAULT 0,
        progress_total INTEGER NOT NULL DEFAULT 1,
        error_message TEXT,
        results TEXT,
        -- TEXT affinity, but the engine may store a zlib BLOB here; SQLite keeps
        -- a BLOB as a BLOB whatever the declared affinity. `plots_encoding`
        -- says which it is.
        plots TEXT,
        plots_encoding TEXT NOT NULL DEFAULT 'json',
        endpoint TEXT,
        duration_ms INTEGER,
        cancel_requested INTEGER NOT NULL DEFAULT 0,
        provenance TEXT,
        notes TEXT,
        views TEXT,
        created_at TEXT NOT NULL DEFAULT ({_NOW_ISO_SQL}),
        started_at TEXT,
        finished_at TEXT
    )
"""

RUN_ITEMS_DDL = """
    CREATE TABLE IF NOT EXISTS run_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        file_id TEXT NOT NULL,
        run_number INTEGER,
        params TEXT NOT NULL DEFAULT '{}',
        peak_b REAL,
        peak_e REAL,
        status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'running', 'done', 'error', 'cancelled')),
        error_message TEXT,
        duration_ms INTEGER,
        started_at TEXT,
        finished_at TEXT
    )
"""


# ── Migrations ──────────────────────────────────────────────────────

def _m1_runs_table(conn):
    conn.execute(RUNS_DDL)


def _m2_run_items_table(conn):
    conn.execute(RUN_ITEMS_DDL)


def _m3_indexes(conn):
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_runs_project ON runs(project_id, created_at)"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_run_items_run ON run_items(run_id, run_number)"
    )


def _m4_added_columns(conn):
    """Columns added after the first release.

    A database created by migration 1 already has all of these, so every call
    here is a no-op; only databases predating the migration runner need them.
    """
    add_column(conn, "runs", "secondary_snapshot", "TEXT")
    add_column(conn, "runs", "views", "TEXT")
    add_column(conn, "runs", "plots_encoding", "TEXT NOT NULL DEFAULT 'json'")
    add_column(conn, "runs", "cancel_requested", "INTEGER NOT NULL DEFAULT 0")
    add_column(conn, "runs", "provenance", "TEXT")
    add_column(conn, "runs", "notes", "TEXT")
    add_column(conn, "run_items", "duration_ms", "INTEGER")
    add_column(conn, "run_items", "started_at", "TEXT")
    add_column(conn, "run_items", "finished_at", "TEXT")


def _m5_runs_status_cancelled(conn):
    """Widen the runs.status CHECK constraint to allow 'cancelled'.

    SQLite cannot alter a CHECK constraint, so the table is rebuilt. A database
    created by migration 1 already allows it and is left alone.
    """
    if "'cancelled'" in table_sql(conn, "runs"):
        return
    rebuild_table(conn, "runs", RUNS_DDL)
    _m3_indexes(conn)


def _m6_run_items_status_cancelled(conn):
    if "'cancelled'" in table_sql(conn, "run_items"):
        return
    rebuild_table(conn, "run_items", RUN_ITEMS_DDL)
    _m3_indexes(conn)


def _m7_timestamps_utc(conn):
    """Give naive timestamps an explicit UTC offset.

    Rows written by an older schema used the SQLite default `datetime('now')`,
    which is UTC but carries no offset, so JavaScript parsed it as local time.
    Anything already carrying '+', 'Z' or a trailing offset is left untouched.
    """
    for column in ("created_at", "started_at", "finished_at"):
        conn.execute(
            f"""UPDATE runs
                   SET {column} = replace({column}, ' ', 'T') || '+00:00'
                 WHERE {column} IS NOT NULL
                   AND {column} <> ''
                   AND {column} NOT LIKE '%+%'
                   AND {column} NOT LIKE '%Z'
                   AND {column} NOT LIKE '%-__:__'"""
        )


_REGISTERED = False


def _register_migrations() -> None:
    global _REGISTERED
    if _REGISTERED:
        return
    register(1, "runs_table", _m1_runs_table)
    register(2, "run_items_table", _m2_run_items_table)
    register(3, "runs_indexes", _m3_indexes)
    register(4, "runs_added_columns", _m4_added_columns)
    register(5, "runs_status_cancelled", _m5_runs_status_cancelled)
    register(6, "run_items_status_cancelled", _m6_run_items_status_cancelled)
    register(7, "runs_timestamps_utc", _m7_timestamps_utc)
    _REGISTERED = True


# ── Entry point ─────────────────────────────────────────────────────

def init_runs_tables():
    """Apply the run tables' migrations, then recover runs orphaned by a restart."""
    _register_migrations()
    applied = run_migrations()
    if applied:
        log.info("runs schema migrations applied: %s", ", ".join(applied))
    recover_orphaned_runs()


def recover_orphaned_runs() -> int:
    """Fail any run still in flight at start-up; returns how many were swept.

    Runs execute on a background thread, so anything still 'queued'/'running'
    when this module is imported (i.e. at server start) belongs to a process
    that is gone — its row would otherwise stay in-flight forever and the UI
    would poll it indefinitely.
    """
    now = datetime.now(UTC).isoformat()
    with get_db() as conn:
        cursor = conn.execute(
            """UPDATE runs
                  SET status = 'error',
                      error_message = ?,
                      cancel_requested = 0,
                      finished_at = ?
                WHERE status IN ('queued', 'running')""",
            (_INTERRUPTED_RUN_MESSAGE, now),
        )
        swept = cursor.rowcount or 0
        conn.execute(
            """UPDATE run_items
                  SET status = 'error',
                      error_message = ?,
                      finished_at = COALESCE(finished_at, ?)
                WHERE status IN ('pending', 'running')
                  AND run_id IN (
                      SELECT id FROM runs
                       WHERE error_message LIKE 'Interrupted by a server restart%'
                  )""",
            (_INTERRUPTED_ITEM_MESSAGE, now),
        )
        conn.commit()
    if swept:
        log.info("recovered %d run(s) orphaned by a restart", swept)
    return swept


__all__ = [
    "init_runs_tables",
    "recover_orphaned_runs",
    "RUN_STATUSES",
    "RUN_ITEM_STATUSES",
    "RUNS_DDL",
    "RUN_ITEMS_DDL",
]
