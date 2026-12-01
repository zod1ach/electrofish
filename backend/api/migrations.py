"""
Versioned schema migrations for the local SQLite database.

Migrations are:

* **versioned** — an integer that is unique across the whole application;
* **forward-only** — there is no down-migration, and a version is never reused;
* **idempotent as a set** — every applied version is recorded in
  ``schema_migrations`` and never runs twice;
* **atomic** — the whole pending batch is applied inside one transaction, so a
  failure half-way leaves the database exactly as it was.

Concurrency
-----------
``run_migrations()`` opens its *own* connection with ``PRAGMA foreign_keys=OFF``
(required by SQLite's documented table-rebuild procedure) and takes a write
lock with ``BEGIN IMMEDIATE`` before reading ``schema_migrations``. Two
processes starting at once therefore serialise: the loser waits on the lock,
then sees the winner's rows and applies nothing.

Registering migrations from another module
------------------------------------------
Other storage modules own their own tables and register their own migrations::

    from .migrations import register, run_migrations

    def _create_widgets(conn):
        conn.execute("CREATE TABLE IF NOT EXISTS widgets (...)")

    register(200, "widgets_table", _create_widgets)
    run_migrations()

Registration must happen at import time, before ``run_migrations()`` is called.
``run_migrations()`` is safe to call repeatedly — it applies whatever is
pending and returns the names it applied.

Version ranges (keep these disjoint so two modules never collide):

======  ===================================================
   1-99  runs / run_items (``runs_init.py``; 40, ``run_items.metrics``, 41, run names,
         and 42, the HVAC spacing, are registered at the end of this module)
100-199  projects, project_files (``local_projects.py``, ``project_files.py``)
200-299  batch folders, sweep axes, run parameters (``batch_init.py``)
300+     unallocated
======  ===================================================
"""

from __future__ import annotations

import json
import logging
import re
import sqlite3
import threading
from collections.abc import Callable
from datetime import UTC, datetime
from typing import NamedTuple

from .local_projects import DB_PATH

logger = logging.getLogger("em_calculator.migrations")

# How long to wait for another process's migration transaction.
_BUSY_TIMEOUT_MS = 30_000

_REGISTRY_LOCK = threading.Lock()


class Migration(NamedTuple):
    version: int
    name: str
    apply: Callable[[sqlite3.Connection], None]


_MIGRATIONS: dict[int, Migration] = {}


def register(version: int, name: str,
             apply: Callable[[sqlite3.Connection], None]) -> None:
    """Register one migration. Re-registering the same (version, name) is a no-op.

    Raises ValueError if two different migrations claim the same version — that
    is a programming error two modules could otherwise silently get away with.
    """
    if not isinstance(version, int) or version < 1:
        raise ValueError(f"Migration version must be a positive int, got {version!r}")
    with _REGISTRY_LOCK:
        existing = _MIGRATIONS.get(version)
        if existing is not None:
            if existing.name != name:
                raise ValueError(
                    f"Migration version {version} is already registered as "
                    f"'{existing.name}'; '{name}' must pick another version."
                )
            return
        _MIGRATIONS[version] = Migration(version, name, apply)


def registered() -> list[Migration]:
    """Every registered migration, in version order."""
    with _REGISTRY_LOCK:
        return sorted(_MIGRATIONS.values(), key=lambda m: m.version)


# ── Runner ──────────────────────────────────────────────────────────

def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH), timeout=_BUSY_TIMEOUT_MS / 1000.0)
    conn.row_factory = sqlite3.Row
    conn.isolation_level = None  # explicit BEGIN IMMEDIATE below
    conn.execute("PRAGMA journal_mode=WAL")
    # Off for the duration: SQLite's table-rebuild recipe requires it, and the
    # pragma is a no-op once a transaction is open, so it has to be set here.
    conn.execute("PRAGMA foreign_keys=OFF")
    conn.execute(f"PRAGMA busy_timeout={_BUSY_TIMEOUT_MS}")
    return conn


def _ensure_version_table(conn: sqlite3.Connection) -> None:
    conn.execute("""
        CREATE TABLE IF NOT EXISTS schema_migrations (
            version    INTEGER PRIMARY KEY,
            name       TEXT NOT NULL,
            applied_at TEXT NOT NULL
        )
    """)


def applied_versions() -> set[int]:
    """Versions already recorded in the database."""
    conn = _connect()
    try:
        _ensure_version_table(conn)
        return {r[0] for r in conn.execute("SELECT version FROM schema_migrations")}
    finally:
        conn.close()


def run_migrations() -> list[str]:
    """Apply every pending migration in one transaction. Returns the names applied."""
    conn = _connect()
    applied: list[str] = []
    try:
        _ensure_version_table(conn)
        conn.execute("BEGIN IMMEDIATE")
        try:
            # Re-read inside the write lock: another process may have applied
            # these between our connect and our BEGIN.
            done = {r[0] for r in conn.execute("SELECT version FROM schema_migrations")}
            now = datetime.now(UTC).isoformat()
            for migration in registered():
                if migration.version in done:
                    continue
                logger.info("applying migration %d %s", migration.version, migration.name)
                migration.apply(conn)
                conn.execute(
                    "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
                    (migration.version, migration.name, now),
                )
                applied.append(f"{migration.version}:{migration.name}")
            conn.execute("COMMIT")
        except Exception:
            conn.execute("ROLLBACK")
            raise
    finally:
        conn.close()
    if applied:
        logger.info("migrations applied: %s", ", ".join(applied))
    return applied


# ── Helpers available to migration functions ────────────────────────

def add_column(conn: sqlite3.Connection, table: str, column: str, ddl: str) -> None:
    """``ALTER TABLE ADD COLUMN`` that tolerates the column already existing.

    Needed because databases created before the migration runner existed may
    already carry columns the ad-hoc ``_add_column`` calls added.
    """
    if column_exists(conn, table, column):
        return
    try:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")
    except sqlite3.OperationalError as exc:  # pragma: no cover - race only
        if "duplicate column name" not in str(exc).lower():
            raise


def column_exists(conn: sqlite3.Connection, table: str, column: str) -> bool:
    try:
        rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    except sqlite3.OperationalError:
        return False
    return any(r[1] == column for r in rows)


def table_sql(conn: sqlite3.Connection, table: str) -> str:
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", (table,)
    ).fetchone()
    return (row[0] or "") if row else ""


def table_columns(conn: sqlite3.Connection, table: str) -> list[str]:
    try:
        rows = conn.execute(f"PRAGMA table_info({table})").fetchall()
    except sqlite3.OperationalError:
        return []
    return [r[1] for r in rows]


def rebuild_table(conn: sqlite3.Connection, table: str, create_sql: str) -> None:
    """Recreate ``table`` with ``create_sql`` and copy the rows across.

    SQLite cannot ``ALTER`` a CHECK constraint or a column type, so the only
    way to change one is the documented rebuild: rename the old table aside,
    create the new one, copy the intersection of the two column sets, drop the
    old one. Columns present only in the new schema take their defaults;
    columns dropped from the schema are discarded.

    Two things make this safe to call from inside a migration:

    * ``run_migrations`` already opened the connection with
      ``PRAGMA foreign_keys=OFF`` and wrapped everything in one transaction, so
      a failure rolls the whole rebuild back.
    * ``PRAGMA legacy_alter_table`` is turned on for the rename. Without it
      SQLite rewrites references to the renamed table in *other* tables' foreign
      keys — which would silently repoint ``run_items.run_id`` at the temporary
      name.

    ``create_sql`` must create the table under its real name (a
    ``CREATE TABLE IF NOT EXISTS <table>`` statement is what the callers pass);
    indexes and triggers on the old table go with it, so recreate them after.
    """
    old_columns = table_columns(conn, table)
    if not old_columns:
        conn.execute(create_sql)
        return

    temp_name = f"{table}__migrate_tmp"
    conn.execute(f"DROP TABLE IF EXISTS {temp_name}")
    conn.execute("PRAGMA legacy_alter_table=ON")
    try:
        conn.execute(f"ALTER TABLE {table} RENAME TO {temp_name}")
        conn.execute(create_sql)
        new_columns = table_columns(conn, table)
        shared = [c for c in new_columns if c in old_columns]
        if shared:
            column_list = ", ".join(shared)
            conn.execute(
                f"INSERT INTO {table} ({column_list}) SELECT {column_list} FROM {temp_name}"
            )
        conn.execute(f"DROP TABLE {temp_name}")
    finally:
        conn.execute("PRAGMA legacy_alter_table=OFF")
    logger.info("rebuilt table %s (%d columns copied)", table, len(old_columns))


# ── Migrations registered by this module ────────────────────────────

def _m40_run_items_metrics(conn: sqlite3.Connection) -> None:
    """``run_items.metrics``: every finite scalar result of a batch item, as JSON.

    Items written before the column existed keep NULL; their peaks are still
    in ``peak_b`` / ``peak_e``. Version 40 sorts after migration 2, which
    creates ``run_items``, so the table always exists by the time this runs.
    """
    add_column(conn, "run_items", "metrics", "TEXT")


register(40, "run_items_metrics", _m40_run_items_metrics)


_DOTTED_RUN_NAME = re.compile(r"^(.*\S) · ([^·]*\S) · #(\d+)$")


def dotless_run_name(name: str) -> str | None:
    """A run name in the earlier ``"<input> · <analysis> · #<n>"`` form as the
    app names runs now, ``"<input>: <analysis> <n>"``; None for any other name."""
    m = _DOTTED_RUN_NAME.match(name or "")
    return f"{m.group(1)}: {m.group(2)} {m.group(3)}" if m else None


def _m41_dotless_run_names(conn: sqlite3.Connection) -> None:
    """Runs the app named in the earlier dotted form take the current form.

    Only a name of exactly that shape is changed, so a name typed by hand
    stays as it is. Re-run numbering reads both forms.
    """
    rows = conn.execute("SELECT id, name FROM runs").fetchall()
    renamed = 0
    for run_id, name in rows:
        new = dotless_run_name(name)
        if new and new != name:
            conn.execute("UPDATE runs SET name = ? WHERE id = ?", (new, run_id))
            renamed += 1
    logger.info("renamed %d runs to the current naming", renamed)


register(41, "dotless_run_names", _m41_dotless_run_names)


#: The HVAC defaults before the helix radius was derived from the spacing: a
#: spacing of 89.2 mm typed beside a helix radius of 60.391 mm, which is the
#: helix of a 104.6 mm spacing (0.1046 / sqrt(3) = 0.060391).
OLD_DEFAULT_SPACING = 0.0892
OLD_DEFAULT_HELIX_RADIUS = 0.060391
NEW_DEFAULT_SPACING = "0.1046"


def _same_number(raw, want: float) -> bool:
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return False
    return abs(value - want) <= 1e-9 * abs(want)


def has_old_default_pair(params) -> bool:
    """True for HVAC params holding exactly the old default spacing and helix radius."""
    if not isinstance(params, dict):
        return False
    return (_same_number(params.get("s"), OLD_DEFAULT_SPACING)
            and _same_number(params.get("R_h"), OLD_DEFAULT_HELIX_RADIUS))


def _swept_spacing_batches(conn: sqlite3.Connection) -> set[str]:
    """Batches whose sweep varies the spacing: their files keep their values."""
    if not table_columns(conn, "batch_sweep_axes"):
        return set()
    rows = conn.execute("SELECT batch_id FROM batch_sweep_axes WHERE param_key = 's'").fetchall()
    return {row[0] for row in rows}


def _m42_hvac_spacing_from_helix(conn: sqlite3.Connection) -> None:
    """HVAC files holding the old default pair (s = 0.0892, R_h = 0.060391) get s = 0.1046.

    The helix radius is now derived from the spacing, a = s / sqrt(3). The old
    defaults described one cable with two inconsistent numbers; its helix
    radius is kept by setting the spacing that gives it. Only files with that
    exact pair change (as do the base values of a batch made from one, unless
    the batch sweeps the spacing); every other file, and every stored run,
    stays as it is.
    """
    columns = table_columns(conn, "project_files")
    if not columns:
        return
    swept = _swept_spacing_batches(conn)
    has_batch = "batch_folder_id" in columns
    query = ("SELECT id, file_data, batch_folder_id FROM project_files" if has_batch
             else "SELECT id, file_data, NULL FROM project_files")
    rows = conn.execute(
        query + " WHERE category = 'cable' AND sub_type = 'hvac'"
    ).fetchall()
    changed = 0
    for file_id, raw, batch_id in rows:
        if batch_id is not None and batch_id in swept:
            continue
        try:
            data = json.loads(raw or "{}")
        except (TypeError, ValueError):
            continue
        params = data.get("params") if isinstance(data, dict) else None
        if not has_old_default_pair(params):
            continue
        params["s"] = NEW_DEFAULT_SPACING
        conn.execute("UPDATE project_files SET file_data = ? WHERE id = ?",
                     (json.dumps(data), file_id))
        changed += 1

    batches = 0
    if table_columns(conn, "batch_folders"):
        for batch_id, raw in conn.execute(
            "SELECT id, base_params FROM batch_folders WHERE cable_model_type = 'hvac'"
        ).fetchall():
            if batch_id in swept:
                continue
            try:
                base = json.loads(raw or "{}")
            except (TypeError, ValueError):
                continue
            if not has_old_default_pair(base):
                continue
            base["s"] = NEW_DEFAULT_SPACING
            conn.execute("UPDATE batch_folders SET base_params = ? WHERE id = ?",
                         (json.dumps(base), batch_id))
            batches += 1
    logger.info("set the spacing of %d HVAC files and %d batches to %s",
                changed, batches, NEW_DEFAULT_SPACING)


register(42, "hvac_spacing_from_helix", _m42_hvac_spacing_from_helix)
