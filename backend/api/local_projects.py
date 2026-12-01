"""
Local project storage — SQLite-backed REST API.

Projects persist on-disk regardless of which browser the user opens.

Database location:
- Dev: backend/local_projects.db (next to the source)
- Bundled app: per-user app data dir (set via EM_DATA_DIR env var)
"""

import json
import os
import shutil
import sqlite3
import sys
import tempfile
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

router = APIRouter()

# Every table the backup validator and the v2 export know about. Anything
# outside this set in an uploaded file means it is not one of our databases.
#
# This is a floor, not the whole list: `_accepted_tables()` adds whatever the
# live database actually holds, so a table another module introduces
# (`schema_migrations`, say) does not make yesterday's backup un-restorable.
KNOWN_TABLES = frozenset({
    "projects", "project_data", "project_files",
    "batch_folders", "batch_sweep_axes", "batch_run_parameters",
    "runs", "run_items", "schema_migrations",
    "sqlite_sequence",
})

# The tables a file must contain to be accepted as an ElectroFISH database.
REQUIRED_TABLES = frozenset({"projects", "project_files"})

# SQLite's file magic — the first 16 bytes of every database file.
_SQLITE_MAGIC = b"SQLite format 3\x00"


def _app_version() -> str:
    """The app version, for export manifests and backup filenames.

    Reads the root package.json, which is the version the installer is named
    after. `EM_APP_VERSION` overrides it (the packaged app has no package.json
    beside the exe, so the launcher sets the env var from it).
    """
    override = os.getenv("EM_APP_VERSION")
    if override:
        return override
    try:
        pkg = Path(__file__).resolve().parent.parent.parent / "package.json"
        return str(json.loads(pkg.read_text(encoding="utf-8")).get("version") or "unknown")
    except Exception:
        return "unknown"


def _adopt_restored_db(db_path: Path) -> None:
    """Swap in a database uploaded to `POST /restore` on the previous run.

    `restore` never overwrites the live file — connections may be open and its
    `-wal`/`-shm` sidecars would not match the new contents. It writes
    `<db>.restored` instead and tells the app to restart; the swap happens
    here, at path-resolution time, before this process opens anything.
    """
    pending = db_path.with_name(db_path.name + ".restored")
    if not pending.is_file():
        return
    try:
        if db_path.exists():
            previous = db_path.with_name(db_path.name + ".pre-restore")
            previous.unlink(missing_ok=True)
            db_path.replace(previous)
        # The old WAL/SHM belong to the file just moved aside. Leaving them
        # next to the incoming database would corrupt it.
        for suffix in ("-wal", "-shm"):
            db_path.with_name(db_path.name + suffix).unlink(missing_ok=True)
        pending.replace(db_path)
    except OSError as exc:  # pragma: no cover - disk-level failure
        print(f"[local_projects] could not adopt {pending}: {exc}", file=sys.stderr)


def _resolve_db_path() -> Path:
    """Pick the SQLite path for this environment.

    Precedence: EM_DATA_DIR env var (Electron sets this) > backend source dir.
    """
    override = os.getenv("EM_DATA_DIR")
    if override:
        base = Path(override)
        base.mkdir(parents=True, exist_ok=True)
        path = base / "local_projects.db"
    else:
        path = Path(__file__).resolve().parent.parent / "local_projects.db"
    _adopt_restored_db(path)
    return path


DB_PATH = _resolve_db_path()


# ── DB helpers ──────────────────────────────────────────────────────

@contextmanager
def get_db():
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


@contextmanager
def get_db_tx():
    """A connection wrapped in one explicit all-or-nothing transaction.

    `get_db` relies on sqlite3's implicit transaction handling, which several
    callers then break by committing partway through. Import must be
    atomic across eight tables, so it drives the transaction itself:
    autocommit mode for the PRAGMAs, then a single BEGIN IMMEDIATE that is
    either committed at the end or rolled back on any exception.
    """
    conn = sqlite3.connect(str(DB_PATH), isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
    except BaseException:
        conn.rollback()
        raise
    else:
        conn.commit()
    finally:
        conn.close()


def table_columns(conn: sqlite3.Connection, table: str) -> list[str]:
    """Column names of `table`, or [] when it does not exist.

    Read through PRAGMA rather than hard-coded so export/import keep working
    as other modules add columns (the runs table's `notes`, provenance and so
    on) without this module having to know about them.
    """
    try:
        return [r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()]
    except sqlite3.OperationalError:
        return []


def init_db():
    with get_db() as conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                description TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS project_data (
                project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
                hvac_params TEXT,
                dc_params TEXT,
                wmm_params TEXT,
                cable_3d_params TEXT,
                updated_at TEXT NOT NULL
            );
        """)
        # Which interface the project opens in. NULL (every project made before
        # the column existed, and every import without one) reads as "advanced".
        if "ui_mode" not in table_columns(conn, "projects"):
            conn.execute("ALTER TABLE projects ADD COLUMN ui_mode TEXT")


init_db()

UI_MODES = ("basic", "advanced")


def ui_mode_of(value: object) -> str:
    """A stored or imported mode as one of `UI_MODES`; anything else is "advanced"."""
    return value if value in UI_MODES else "advanced"


def now_iso() -> str:
    return datetime.now(UTC).isoformat()


def row_to_project(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "ui_mode": ui_mode_of(row["ui_mode"]),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def row_to_project_data(row: sqlite3.Row) -> dict:
    return {
        "project_id": row["project_id"],
        "hvac_params": json.loads(row["hvac_params"]) if row["hvac_params"] else None,
        "dc_params": json.loads(row["dc_params"]) if row["dc_params"] else None,
        "wmm_params": json.loads(row["wmm_params"]) if row["wmm_params"] else None,
        "cable_3d_params": json.loads(row["cable_3d_params"]) if row["cable_3d_params"] else None,
        "updated_at": row["updated_at"],
    }


# ── Pydantic models ────────────────────────────────────────────────

class CreateProjectBody(BaseModel):
    name: str
    description: str = ""
    # A new project opens in the basic interface unless it asks otherwise.
    ui_mode: Literal["basic", "advanced"] = "basic"


class UpdateProjectBody(BaseModel):
    name: str | None = None
    description: str | None = None
    ui_mode: Literal["basic", "advanced"] | None = None


class UpdateProjectDataBody(BaseModel):
    hvac_params: dict | None = None
    dc_params: dict | None = None
    wmm_params: dict | None = None
    cable_3d_params: dict | None = None


class ImportProjectBody(BaseModel):
    """A project export, version 1 or version 2.

    Version 1 carried only the `projects` row and the legacy `project_data`
    blob, so it is a two-field document. Version 2 adds every table that
    actually holds a project's work. Both are accepted; unknown top-level keys
    are ignored so a version 3 written by a newer build still imports its
    version-2 core if it declares `version: 2`.
    """

    version: int = 1
    project: dict = Field(default_factory=dict)

    # v1 only — the legacy per-project parameter blobs.
    data: dict = Field(default_factory=dict)

    # v2 tables. Each entry is a raw column->value row as exported.
    project_data: dict | None = None
    files: list[dict] = Field(default_factory=list)
    batch_folders: list[dict] = Field(default_factory=list)
    batch_sweep_axes: list[dict] = Field(default_factory=list)
    batch_run_parameters: list[dict] = Field(default_factory=list)
    runs: list[dict] = Field(default_factory=list)
    run_items: list[dict] = Field(default_factory=list)

    # Optional override for the imported project's name.
    name: str | None = None


# ── Routes: Projects ───────────────────────────────────────────────

@router.get("/")
def list_projects():
    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM projects ORDER BY created_at DESC"
        ).fetchall()
    return [row_to_project(r) for r in rows]


@router.post("/", status_code=201)
def create_project(body: CreateProjectBody):
    project_id = str(uuid.uuid4())
    ts = now_iso()
    with get_db() as conn:
        conn.execute(
            "INSERT INTO projects (id, name, description, ui_mode, created_at, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (project_id, body.name, body.description or None, body.ui_mode, ts, ts),
        )
        conn.execute(
            "INSERT INTO project_data (project_id, updated_at) VALUES (?, ?)",
            (project_id, ts),
        )
    return {
        "id": project_id,
        "name": body.name,
        "description": body.description or None,
        "ui_mode": body.ui_mode,
        "created_at": ts,
        "updated_at": ts,
    }


# ── Routes: Backup / Restore ───────────────────────────────────────
#
# Declared above `GET /{project_id}` on purpose: FastAPI matches routes in
# declaration order, so a later `/backup` would be swallowed by the path
# parameter and read as a project id.


def _auth_dependencies() -> list:
    """The optional API-token guard from `api/auth.py`, as route dependencies.

    Backup hands out the entire database and restore replaces it, so both
    declare the guard explicitly rather than relying only on the global
    middleware. The lookup is by name and tolerates the dependency being
    absent; with no guard present they are as open as every other route in
    the app (which only ever binds to loopback).
    """
    for name in ("require_token", "optional_token", "api_token_dependency"):
        try:
            from . import auth as _auth
            dependency = getattr(_auth, name, None)
        except Exception:  # pragma: no cover - auth module missing entirely
            return []
        if callable(dependency):
            return [Depends(dependency)]
    return []


def _utc_stamp() -> str:
    return datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")


def _safe_stamp(timestamp: str | None) -> str:
    """Sanitise a caller-supplied timestamp for use inside a filename."""
    if not timestamp:
        return _utc_stamp()
    cleaned = "".join(ch for ch in timestamp if ch.isalnum() or ch in "-_")
    return cleaned[:32] or _utc_stamp()


@router.get("/backup", dependencies=_auth_dependencies())
def backup_database(timestamp: str | None = None):
    """Download a consistent snapshot of the whole database.

    Uses `sqlite3.Connection.backup()` rather than copying the file. The DB
    runs in WAL mode, so a hand copy of `local_projects.db` alone misses
    everything still in `local_projects.db-wal` — the online backup API reads
    through a read transaction and produces a single self-contained file.
    """
    handle = tempfile.NamedTemporaryFile(
        prefix="em-calculator-backup-", suffix=".db", delete=False
    )
    handle.close()
    tmp_path = Path(handle.name)

    try:
        dest = sqlite3.connect(str(tmp_path))
        try:
            with get_db() as src:
                src.backup(dest)
        finally:
            dest.close()
    except Exception as exc:
        tmp_path.unlink(missing_ok=True)
        raise HTTPException(500, f"Backup failed: {exc}") from exc

    filename = f"electrofish-backup-{_app_version()}-{_safe_stamp(timestamp)}.db"
    return FileResponse(
        str(tmp_path),
        media_type="application/vnd.sqlite3",
        filename=filename,
        # The temp file is the response body; it can only go once the last
        # byte has been written.
        background=BackgroundTask(tmp_path.unlink, True),
        headers={"X-EM-Backup-Filename": filename},
    )


def _accepted_tables() -> frozenset[str]:
    """The table names an uploaded database is allowed to contain.

    `KNOWN_TABLES` plus every table the running app has created for itself.
    Taking the live schema into account means this check keeps rejecting a
    stranger's database without having to be edited each time another module
    adds a table of its own.
    """
    try:
        with get_db() as conn:
            live = {
                r[0] for r in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'"
                ).fetchall()
            }
    except sqlite3.Error:  # pragma: no cover - live DB unreadable
        live = set()
    return frozenset(KNOWN_TABLES | live)


def _validate_sqlite_upload(path: Path) -> dict:
    """Reject anything that is not a sound ElectroFISH database.

    Three gates: the file magic, SQLite's own `integrity_check`, and a table
    whitelist — so a valid but unrelated SQLite file (someone's browser
    history) cannot be installed as the app's storage.
    """
    with path.open("rb") as fh:
        if fh.read(16) != _SQLITE_MAGIC:
            raise HTTPException(400, "That file is not a SQLite database.")

    try:
        conn = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    except sqlite3.Error as exc:
        raise HTTPException(400, f"Could not open the uploaded database: {exc}") from exc
    try:
        try:
            result = conn.execute("PRAGMA integrity_check").fetchone()
        except sqlite3.DatabaseError as exc:
            raise HTTPException(400, f"The uploaded database is not readable: {exc}") from exc
        if not result or str(result[0]).lower() != "ok":
            raise HTTPException(
                400, f"The uploaded database failed its integrity check: {result[0] if result else 'no result'}"
            )

        tables = {
            r[0] for r in conn.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            ).fetchall()
        }
        real_tables = {t for t in tables if not t.startswith("sqlite_")}
        missing = REQUIRED_TABLES - real_tables
        if missing:
            raise HTTPException(
                400,
                "That does not look like an ElectroFISH database — "
                f"missing table(s): {', '.join(sorted(missing))}.",
            )
        unexpected = real_tables - _accepted_tables()
        if unexpected:
            raise HTTPException(
                400,
                "That does not look like an ElectroFISH database — "
                f"unexpected table(s): {', '.join(sorted(unexpected))}.",
            )

        counts = {}
        for table in ("projects", "project_files", "batch_folders", "runs"):
            if table in real_tables:
                counts[table] = conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
    finally:
        conn.close()

    return counts


@router.post("/restore", dependencies=_auth_dependencies())
async def restore_database(file: UploadFile = File(...)):
    """Stage an uploaded database to replace the live one at next startup.

    The live file is never overwritten here: this process (and possibly a
    running batch) holds connections to it, and its `-wal` sidecar belongs to
    the current contents. The upload is validated and parked at
    `<db>.restored`; `_adopt_restored_db` swaps it in on the next start, and
    the caller is told a restart is required. The desktop launcher performs
    the relaunch.
    """
    staging = tempfile.NamedTemporaryFile(
        prefix="em-calculator-restore-", suffix=".db", delete=False
    )
    staging_path = Path(staging.name)
    try:
        try:
            while chunk := await file.read(1024 * 1024):
                staging.write(chunk)
        finally:
            staging.close()

        if staging_path.stat().st_size == 0:
            raise HTTPException(400, "The uploaded file is empty.")

        counts = _validate_sqlite_upload(staging_path)

        pending = DB_PATH.with_name(DB_PATH.name + ".restored")
        pending.unlink(missing_ok=True)
        shutil.move(str(staging_path), str(pending))
    except Exception:
        staging_path.unlink(missing_ok=True)
        raise
    finally:
        await file.close()

    return {
        "status": "pending_restart",
        "restart_required": True,
        "pending_path": str(pending),
        "counts": counts,
        "message": (
            "Backup accepted. Restart ElectroFISH to finish restoring it — "
            "the database in use cannot be replaced while the app is running."
        ),
    }


@router.get("/{project_id}")
def get_project(project_id: str):
    with get_db() as conn:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Project not found")
    return row_to_project(row)


@router.patch("/{project_id}")
def update_project(project_id: str, body: UpdateProjectBody):
    with get_db() as conn:
        row = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Project not found")
        updates = {}
        if body.name is not None:
            updates["name"] = body.name
        if body.description is not None:
            updates["description"] = body.description
        if body.ui_mode is not None:
            updates["ui_mode"] = body.ui_mode
        if not updates:
            return row_to_project(row)
        updates["updated_at"] = now_iso()
        set_clause = ", ".join(f"{k} = ?" for k in updates)
        conn.execute(
            f"UPDATE projects SET {set_clause} WHERE id = ?",
            (*updates.values(), project_id),
        )
        updated = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    return row_to_project(updated)


@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: str):
    with get_db() as conn:
        row = conn.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Project not found")
        # Runs are not FK-linked to projects (see api/runs_init.py), so remove
        # them explicitly before the project row goes.
        conn.execute(
            "DELETE FROM run_items WHERE run_id IN (SELECT id FROM runs WHERE project_id = ?)",
            (project_id,),
        )
        conn.execute("DELETE FROM runs WHERE project_id = ?", (project_id,))
        conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
    return None


@router.get("/count/total")
def count_projects():
    with get_db() as conn:
        row = conn.execute("SELECT COUNT(*) as cnt FROM projects").fetchone()
    return {"count": row["cnt"]}


# ── Routes: Project Data ───────────────────────────────────────────

@router.get("/{project_id}/data")
def get_project_data(project_id: str):
    with get_db() as conn:
        row = conn.execute("SELECT * FROM project_data WHERE project_id = ?", (project_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Project data not found")
    return row_to_project_data(row)


@router.patch("/{project_id}/data")
def update_project_data(project_id: str, body: UpdateProjectDataBody):
    with get_db() as conn:
        row = conn.execute("SELECT * FROM project_data WHERE project_id = ?", (project_id,)).fetchone()
        if not row:
            raise HTTPException(404, "Project data not found")
        updates = {"updated_at": now_iso()}
        if body.hvac_params is not None:
            updates["hvac_params"] = json.dumps(body.hvac_params)
        if body.dc_params is not None:
            updates["dc_params"] = json.dumps(body.dc_params)
        if body.wmm_params is not None:
            updates["wmm_params"] = json.dumps(body.wmm_params)
        if body.cable_3d_params is not None:
            updates["cable_3d_params"] = json.dumps(body.cable_3d_params)
        set_clause = ", ".join(f"{k} = ?" for k in updates)
        conn.execute(
            f"UPDATE project_data SET {set_clause} WHERE project_id = ?",
            (*updates.values(), project_id),
        )
        updated = conn.execute("SELECT * FROM project_data WHERE project_id = ?", (project_id,)).fetchone()
    return row_to_project_data(updated)


# ── Routes: Export / Import ────────────────────────────────────────

EXPORT_VERSION = 2

# (json key, table, WHERE clause taking a single project_id parameter).
# Ordered so a reader can insert them top-down without forward references,
# except for project_files.batch_folder_id, which import patches afterwards.
_V2_SECTIONS: tuple[tuple[str, str, str], ...] = (
    ("files", "project_files", "WHERE project_id = ?"),
    ("batch_folders", "batch_folders", "WHERE project_id = ?"),
    ("batch_sweep_axes", "batch_sweep_axes",
     "WHERE batch_id IN (SELECT id FROM batch_folders WHERE project_id = ?)"),
    ("batch_run_parameters", "batch_run_parameters",
     "WHERE batch_id IN (SELECT id FROM batch_folders WHERE project_id = ?)"),
    ("runs", "runs", "WHERE project_id = ?"),
    ("run_items", "run_items",
     "WHERE run_id IN (SELECT id FROM runs WHERE project_id = ?)"),
)

# Surrogate keys regenerated by SQLite on insert — never carried across.
_AUTOINCREMENT_IDS = {"batch_sweep_axes", "batch_run_parameters", "run_items"}


def _stream_project_export(project_id: str) -> Iterator[str]:
    """Serialise a whole project as one JSON document, a row at a time.

    A project with 15 runs holds roughly 8.4 MB of plot data. Building the
    document as a dict and handing it to FastAPI would hold the rows, the dict
    and the encoded bytes at once; this walks each cursor and encodes one row
    at a time, so peak memory is one row plus the socket buffer.
    """
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    try:
        proj = conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
        data_row = conn.execute(
            "SELECT * FROM project_data WHERE project_id = ?", (project_id,)
        ).fetchone()

        counts: dict[str, int] = {}
        for key, table, where in _V2_SECTIONS:
            if not table_columns(conn, table):
                counts[key] = 0
                continue
            counts[key] = conn.execute(
                f"SELECT COUNT(*) FROM {table} {where}", (project_id,)
            ).fetchone()[0]

        header = {
            "version": EXPORT_VERSION,
            "exported_at": now_iso(),
            "app_version": _app_version(),
            "counts": counts,
            "project": row_to_project(proj),
            "project_data": dict(data_row) if data_row else None,
            # Kept so a version-1 reader still finds the legacy blobs where it
            # expects them. Nothing writes project_data any more.
            "data": row_to_project_data(data_row) if data_row else {},
        }
        encoded = json.dumps(header)
        yield encoded[:-1]  # everything but the closing brace

        for key, table, where in _V2_SECTIONS:
            yield f', "{key}": ['
            if table_columns(conn, table):
                cursor = conn.execute(f"SELECT * FROM {table} {where}", (project_id,))
                separator = ""
                for row in cursor:
                    yield separator + json.dumps(dict(row))
                    separator = ","
            yield "]"

        yield "}"
    finally:
        conn.close()


@router.get("/{project_id}/export")
def export_project(project_id: str):
    """Export a whole project — files, batches, sweep axes, runs and views.

    Version 1 of the format carried only the `projects` row and the legacy
    `project_data` blob, which nothing writes any more. Version 2 carries
    everything that holds the user's work.
    """
    with get_db() as conn:
        proj = conn.execute(
            "SELECT id, name FROM projects WHERE id = ?", (project_id,)
        ).fetchone()
    if not proj:
        raise HTTPException(404, "Project not found")

    slug = "".join(ch if ch.isalnum() or ch in "-_" else "-" for ch in proj["name"])[:60]
    filename = f"{slug or 'project'}-{_utc_stamp()}.emproj.json"
    return StreamingResponse(
        _stream_project_export(project_id),
        media_type="application/json",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-EM-Export-Version": str(EXPORT_VERSION),
        },
    )


# ── Import ─────────────────────────────────────────────────────────

def _sqlite_safe(value: Any) -> Any:
    """Coerce a JSON value into something sqlite3 will bind.

    Export writes the columns back exactly as they came out, so in practice
    everything is already str/int/float/None. A hand-edited or third-party
    file can still contain a nested object, and that would otherwise fail
    partway through the transaction with an opaque InterfaceError.
    """
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, (dict, list)):
        return json.dumps(value)
    if value is None or isinstance(value, (str, int, float, bytes)):
        return value
    return str(value)


def _insert_mapped(
    conn: sqlite3.Connection,
    table: str,
    columns: list[str],
    row: dict,
    overrides: dict,
    drop: frozenset[str] = frozenset(),
) -> None:
    """Insert `row` into `table`, keeping only columns this DB actually has.

    Columns are read from the live schema, so a row exported by a build with
    extra columns imports cleanly (the extras are dropped) and a row exported
    by an older build imports too (the missing columns take their defaults).
    """
    payload = {
        key: _sqlite_safe(value)
        for key, value in row.items()
        if key in columns and key not in drop
    }
    payload.update({k: _sqlite_safe(v) for k, v in overrides.items() if k in columns})
    if not payload:
        return
    names = ", ".join(payload)
    placeholders = ", ".join("?" for _ in payload)
    conn.execute(
        f"INSERT INTO {table} ({names}) VALUES ({placeholders})",
        tuple(payload.values()),
    )


def _unique_project_name(conn: sqlite3.Connection, name: str) -> str:
    """`name`, or `name (imported)` / `name (imported 2)` … if it is taken."""
    taken = {
        r["name"] for r in conn.execute("SELECT name FROM projects").fetchall()
    }
    if name not in taken:
        return name
    candidate = f"{name} (imported)"
    counter = 2
    while candidate in taken:
        candidate = f"{name} (imported {counter})"
        counter += 1
    return candidate


def _import_v1(conn: sqlite3.Connection, body: ImportProjectBody, project_id: str, ts: str) -> dict:
    """Read the original two-table format."""
    proj, data = body.project, body.data
    name = _unique_project_name(conn, body.name or proj.get("name") or "Imported")
    conn.execute(
        "INSERT INTO projects (id, name, description, ui_mode, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        (project_id, name, proj.get("description"), ui_mode_of(proj.get("ui_mode")),
         proj.get("created_at", ts), ts),
    )
    conn.execute(
        "INSERT INTO project_data (project_id, hvac_params, dc_params, wmm_params, cable_3d_params, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        (
            project_id,
            json.dumps(data.get("hvac_params")) if data.get("hvac_params") else None,
            json.dumps(data.get("dc_params")) if data.get("dc_params") else None,
            json.dumps(data.get("wmm_params")) if data.get("wmm_params") else None,
            json.dumps(data.get("cable_3d_params")) if data.get("cable_3d_params") else None,
            ts,
        ),
    )
    return {"name": name, "counts": {}, "skipped": []}


def _import_v2(conn: sqlite3.Connection, body: ImportProjectBody, project_id: str, ts: str) -> dict:
    """Read the version-2 format, remapping every id as it goes.

    Every primary key is regenerated, so an export can be imported into the
    database it came from without colliding with the original. Relationships
    survive because each child row is rewritten through the same maps.
    """
    proj = body.project
    name = _unique_project_name(conn, body.name or proj.get("name") or "Imported")

    conn.execute(
        "INSERT INTO projects (id, name, description, ui_mode, created_at, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        (project_id, name, proj.get("description"), ui_mode_of(proj.get("ui_mode")),
         proj.get("created_at") or ts, ts),
    )

    # The legacy blob table. Kept alive so nothing that still reads it breaks,
    # though nothing writes it any more.
    legacy = body.project_data or {}
    conn.execute(
        "INSERT INTO project_data (project_id, hvac_params, dc_params, wmm_params, cable_3d_params, updated_at)"
        " VALUES (?, ?, ?, ?, ?, ?)",
        (
            project_id,
            legacy.get("hvac_params"),
            legacy.get("dc_params"),
            legacy.get("wmm_params"),
            legacy.get("cable_3d_params"),
            ts,
        ),
    )

    file_cols = table_columns(conn, "project_files")
    batch_cols = table_columns(conn, "batch_folders")
    axis_cols = table_columns(conn, "batch_sweep_axes")
    param_cols = table_columns(conn, "batch_run_parameters")
    run_cols = table_columns(conn, "runs")
    item_cols = table_columns(conn, "run_items")

    file_map: dict[str, str] = {}
    batch_map: dict[str, str] = {}
    run_map: dict[str, str] = {}
    skipped: list[str] = []

    # 1. Files first, with batch_folder_id held back — the batch folders they
    #    point at do not exist yet, and the FK is enforced.
    original_batch_of: dict[str, str] = {}
    for row in body.files:
        if not isinstance(row, dict) or not row.get("id"):
            continue
        new_id = uuid.uuid4().hex
        file_map[str(row["id"])] = new_id
        if row.get("batch_folder_id"):
            original_batch_of[new_id] = str(row["batch_folder_id"])
        _insert_mapped(
            conn, "project_files", file_cols, row,
            {"id": new_id, "project_id": project_id, "batch_folder_id": None},
        )

    # 2. Batch folders. parent_file_id is NOT NULL ON DELETE RESTRICT, so a
    #    folder whose parent did not come along cannot be inserted at all.
    for row in body.batch_folders:
        if not isinstance(row, dict) or not row.get("id"):
            continue
        parent = file_map.get(str(row.get("parent_file_id") or ""))
        if not parent:
            skipped.append(f"batch folder '{row.get('name') or row['id']}' (parent file missing)")
            continue
        new_id = uuid.uuid4().hex
        batch_map[str(row["id"])] = new_id
        _insert_mapped(
            conn, "batch_folders", batch_cols, row,
            {"id": new_id, "project_id": project_id, "parent_file_id": parent},
        )

    # 3. Now the files can point at their folders.
    for new_file_id, old_batch_id in original_batch_of.items():
        new_batch_id = batch_map.get(old_batch_id)
        if new_batch_id:
            conn.execute(
                "UPDATE project_files SET batch_folder_id = ? WHERE id = ?",
                (new_batch_id, new_file_id),
            )

    for row in body.batch_sweep_axes:
        if not isinstance(row, dict):
            continue
        new_batch_id = batch_map.get(str(row.get("batch_id") or ""))
        if not new_batch_id:
            continue
        _insert_mapped(
            conn, "batch_sweep_axes", axis_cols, row,
            {"batch_id": new_batch_id}, drop=frozenset({"id"}),
        )

    for row in body.batch_run_parameters:
        if not isinstance(row, dict):
            continue
        new_batch_id = batch_map.get(str(row.get("batch_id") or ""))
        new_file_id = file_map.get(str(row.get("file_id") or ""))
        if not new_batch_id or not new_file_id:
            continue
        _insert_mapped(
            conn, "batch_run_parameters", param_cols, row,
            {"batch_id": new_batch_id, "file_id": new_file_id}, drop=frozenset({"id"}),
        )

    # 4. Runs carry plots, views, results and whatever columns the runs
    #    schema has added; `run_cols` picks them up without this code naming them.
    for row in body.runs:
        if not isinstance(row, dict) or not row.get("id"):
            continue
        new_id = uuid.uuid4().hex
        run_map[str(row["id"])] = new_id
        old_input = str(row.get("input_id") or "")
        if row.get("input_kind") == "batch":
            new_input = batch_map.get(old_input, old_input)
        else:
            new_input = file_map.get(old_input, old_input)
        overrides = {
            "id": new_id,
            "project_id": project_id,
            "input_id": new_input,
        }
        if row.get("secondary_input_id"):
            overrides["secondary_input_id"] = file_map.get(
                str(row["secondary_input_id"]), row["secondary_input_id"]
            )
        _insert_mapped(conn, "runs", run_cols, row, overrides)

    for row in body.run_items:
        if not isinstance(row, dict):
            continue
        new_run_id = run_map.get(str(row.get("run_id") or ""))
        if not new_run_id:
            continue
        old_file = str(row.get("file_id") or "")
        _insert_mapped(
            conn, "run_items", item_cols, row,
            # An unmapped file id is kept verbatim: run_items.file_id has no
            # foreign key, and an item may outlive its file.
            {"run_id": new_run_id, "file_id": file_map.get(old_file, old_file)},
            drop=frozenset({"id"}),
        )

    return {
        "name": name,
        "counts": {
            "files": len(file_map),
            "batch_folders": len(batch_map),
            "batch_sweep_axes": len(body.batch_sweep_axes),
            "batch_run_parameters": len(body.batch_run_parameters),
            "runs": len(run_map),
            "run_items": len(body.run_items),
        },
        "skipped": skipped,
    }


@router.post("/import", status_code=201)
def import_project(body: ImportProjectBody):
    """Import a project export. Version 1 and version 2 are both accepted.

    The whole import is one transaction: either the project and every row
    beneath it land, or nothing does.
    """
    if body.version not in (1, 2):
        raise HTTPException(
            400,
            f"Unsupported export version {body.version}. "
            f"This build reads versions 1 and {EXPORT_VERSION}.",
        )
    if not body.project:
        raise HTTPException(
            400, "This file has no project in it, so it is not an ElectroFISH project export.",
        )

    project_id = str(uuid.uuid4())
    ts = now_iso()
    try:
        with get_db_tx() as conn:
            if body.version == 1:
                summary = _import_v1(conn, body, project_id, ts)
            else:
                summary = _import_v2(conn, body, project_id, ts)
    except HTTPException:
        raise
    except sqlite3.Error as exc:
        raise HTTPException(400, f"Import failed, nothing was written: {exc}") from exc

    return {
        "id": project_id,
        "name": summary["name"],
        "created_at": ts,
        "version": body.version,
        **{k: v for k, v in summary.items() if k not in ("name",)},
    }


@router.get("/{project_id}/size")
def project_size(project_id: str):
    """Approximate on-disk size of a project, in bytes.

    Sums the JSON payloads that actually hold data (file params, stored plots
    and results) rather than the legacy `project_data` blob, which nothing
    writes any more.
    """
    with get_db() as conn:
        if not conn.execute("SELECT 1 FROM projects WHERE id = ?", (project_id,)).fetchone():
            raise HTTPException(404, "Project not found")

        size = 0
        breakdown: dict[str, int] = {}

        row = conn.execute(
            "SELECT * FROM project_data WHERE project_id = ?", (project_id,)
        ).fetchone()
        if row:
            breakdown["project_data"] = len(json.dumps(row_to_project_data(row)).encode())
            size += breakdown["project_data"]

        files = conn.execute(
            "SELECT COALESCE(SUM(LENGTH(file_data)), 0) FROM project_files WHERE project_id = ?",
            (project_id,),
        ).fetchone()[0]
        breakdown["files"] = int(files)
        size += int(files)

        if table_columns(conn, "runs"):
            runs = conn.execute(
                "SELECT COALESCE(SUM(LENGTH(COALESCE(plots, '')) + LENGTH(COALESCE(results, ''))), 0)"
                " FROM runs WHERE project_id = ?",
                (project_id,),
            ).fetchone()[0]
            breakdown["runs"] = int(runs)
            size += int(runs)

    return {"size_bytes": size, "breakdown": breakdown}
