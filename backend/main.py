"""
ElectroFISH API — FastAPI backend.

Behaviour:
- Always serves the JSON API under /api/*.
- If EM_FRONTEND_DIST points at a built frontend (the bundled-app case),
  also serves index.html + assets, with SPA fallback for unknown routes.
- In dev mode (no EM_FRONTEND_DIST), only the API is served; Vite handles
  the frontend on its own dev server.
- Reports one version, resolved from the root package.json (see APP_VERSION),
  at GET /api/health and as the OpenAPI version.
- If EM_API_TOKEN is set, every /api/* request but /api/health must carry it
  (see api/auth.py). Unset — the default, and every dev run — it is a no-op.
"""
import json
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from api.auth import check_request as _check_api_token
from api.auth import configured_token
from api.batch_files import router as batch_files_router
from api.bathymetry import router as bathymetry_router
from api.cable_3d import router as cable_3d_router
from api.dc_area_map import router as dc_area_map_router
from api.dc_bipole import router as dc_bipole_router
from api.example_project import router as example_project_router
from api.hvac_magnetic import router as hvac_mag_router
from api.hvac_nonmagnetic import router as hvac_nonmag_router
from api.local_projects import router as local_projects_router
from api.logging_setup import configure_logging, get_logger
from api.project_files import router as project_files_router
from api.runs import router as runs_router
from api.wmm_geomag import router as wmm_router

configure_logging()
log = get_logger(__name__)

APP_NAME = "EMCalculator"
_VERSION_FALLBACK = "0.0.0-dev"


def _resolve_version() -> str:
    """The single source of truth for the app version.

    Precedence:
    1. `EM_APP_VERSION` — set by the Electron launcher, which reads it from
       the root package.json that also names the installer.
    2. `backend/_version.py` — written by the PyInstaller spec at build time
       from that same package.json, because the packaged exe ships no
       package.json beside it. It exports one name, `__version__`; the run
       engine's `app_version()` reads that same name, so the two never
       disagree.
    3. The root `package.json` itself, for a plain `uvicorn main:app` run
       from a source checkout.
    4. A dev placeholder, so a missing file is never a startup failure.
    """
    override = os.environ.get("EM_APP_VERSION")
    if override:
        return override.strip()

    try:
        from _version import __version__ as bundled_version  # type: ignore

        if bundled_version:
            return str(bundled_version)
    except Exception:
        pass

    try:
        pkg = Path(__file__).resolve().parent.parent / "package.json"
        version = json.loads(pkg.read_text(encoding="utf-8")).get("version")
        if version:
            return str(version)
    except Exception:
        pass

    return _VERSION_FALLBACK


APP_VERSION = _resolve_version()


def _resolved_data_dir() -> str:
    """Where storage actually lives, for the startup banner. Mirrors the
    resolution in api/local_projects.py without importing its private names."""
    return os.environ.get("EM_DATA_DIR") or str(Path(__file__).resolve().parent)


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    """Startup/shutdown banner — the first and last lines of backend.log.

    A support report starts here: which build, which database, whether the
    token guard is on, and whether the SPA is being served or this is a dev
    API-only run.
    """
    log.info(
        "ElectroFISH API %s starting - data dir: %s, log level: %s, API token: %s",
        APP_VERSION,
        _resolved_data_dir(),
        os.environ.get("EM_LOG_LEVEL", "INFO"),
        "required" if configured_token() else "disabled",
    )
    if _frontend_dist is not None:
        log.info("Serving the built frontend from %s", _frontend_dist)
    else:
        log.info("No built frontend found - serving the API only (dev mode)")
    try:
        yield
    finally:
        log.info("ElectroFISH API %s shutting down", APP_VERSION)


app = FastAPI(
    title="ElectroFISH API",
    description="Electromagnetic Field Calculator for Subsea Cables",
    version=APP_VERSION,
    lifespan=_lifespan,
)


@app.exception_handler(RequestValidationError)
async def _validation_error(_request: Request, exc: RequestValidationError):
    """A rejected request body, as FastAPI reports it but without the input.

    The default handler echoes each bad value back, and a NaN or an infinity
    in it cannot be written as JSON, so the reply itself failed.
    """
    detail = [
        {"loc": list(err.get("loc", ())), "msg": str(err.get("msg", "")), "type": str(err.get("type", ""))}
        for err in exc.errors()
    ]
    return JSONResponse(status_code=422, content={"detail": detail})

# CORS — accept any local origin (Vite dev server, packaged app loading from
# http://127.0.0.1:8000, or anything else the user wires up locally). The
# backend only ever binds to loopback, so this is not an exposure.
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.middleware("http")
async def _api_token_guard(request: Request, call_next):
    """Enforce EM_API_TOKEN across every /api/* route at once.

    Doing this as middleware rather than a per-router dependency means a new
    router cannot forget to opt in. It is skipped entirely when the variable
    is unset, so dev runs and the test suite are untouched.
    """
    if request.url.path.startswith("/api/"):
        try:
            _check_api_token(request)
        except HTTPException as exc:
            return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})
    return await call_next(request)


app.include_router(hvac_nonmag_router, prefix="/api/hvac-nonmag", tags=["hvac-nonmag"])
app.include_router(hvac_mag_router, prefix="/api/hvac-mag", tags=["hvac-mag"])
app.include_router(dc_bipole_router, prefix="/api/dc-bipole", tags=["dc-bipole"])
app.include_router(wmm_router, prefix="/api/wmm", tags=["wmm"])
app.include_router(cable_3d_router, prefix="/api/cable-3d", tags=["cable-3d"])
app.include_router(dc_area_map_router, prefix="/api/dc-area-map", tags=["dc-area-map"])
app.include_router(bathymetry_router, prefix="/api/bathymetry", tags=["bathymetry"])
app.include_router(project_files_router, prefix="/api/local-projects", tags=["project-files"])
app.include_router(local_projects_router, prefix="/api/local-projects", tags=["local-projects"])
app.include_router(batch_files_router, prefix="/api/local-projects", tags=["batch-files"])
app.include_router(runs_router, prefix="/api/local-projects", tags=["runs"])
app.include_router(example_project_router, prefix="/api/local-projects", tags=["example-project"])


@app.get("/api/health")
def health():
    """Liveness probe. Deliberately exempt from the API-token guard so the
    launcher can confirm the backend is up before it holds any secret."""
    return {"status": "ok", "version": APP_VERSION}


def _resolve_frontend_dist() -> Path | None:
    """Resolve the built frontend folder, if available.

    Precedence:
    1. EM_FRONTEND_DIST env var (set by the Electron launcher to the bundled assets).
    2. PyInstaller bundle: <_MEIPASS>/frontend_dist (when built as a frozen exe).
    3. ../frontend/dist relative to this file (so a developer can also run the
       built frontend through uvicorn locally).
    """
    override = os.getenv("EM_FRONTEND_DIST")
    if override:
        path = Path(override)
        return path if path.is_dir() else None

    if getattr(sys, "frozen", False):
        bundled = Path(getattr(sys, "_MEIPASS", "")) / "frontend_dist"
        if bundled.is_dir():
            return bundled

    candidate = Path(__file__).resolve().parent.parent / "frontend" / "dist"
    return candidate if candidate.is_dir() else None


def _resolved_data_dir() -> str:
    """Where storage actually lives, for the startup banner. Mirrors the
    resolution in api/local_projects.py without importing its private names."""
    override = os.environ.get("EM_DATA_DIR")
    if override:
        return override
    return str(Path(__file__).resolve().parent)


_frontend_dist = _resolve_frontend_dist()
if _frontend_dist is not None:
    # Every top-level subdirectory of dist/ (assets/, images/, etc.) is mounted
    # as StaticFiles. This is more reliable than handling them through the
    # catch-all SPA fallback below, which has had bugs serving binary files.
    for sub in _frontend_dist.iterdir():
        if sub.is_dir():
            app.mount(f"/{sub.name}", StaticFiles(directory=sub), name=sub.name)

    _index_file = _frontend_dist / "index.html"

    @app.get("/")
    def _serve_index():
        return FileResponse(_index_file)

    @app.get("/{full_path:path}")
    def _serve_spa(full_path: str, request: Request):
        # /api/* is handled by the API routers — anything reaching here is a 404
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not found")
        # Real file in the dist root (favicon.ico, robots.txt, vite.svg) → serve it.
        candidate = (_frontend_dist / full_path).resolve()
        try:
            candidate.relative_to(_frontend_dist.resolve())
        except ValueError:
            # A path that escapes the dist root is indistinguishable from a
            # missing file to the caller; the original error adds nothing.
            raise HTTPException(status_code=404, detail="Not found") from None
        if candidate.is_file():
            return FileResponse(candidate)
        # SPA fallback: serve index.html only for paths that look like client routes
        # (no file extension). For anything that looks like a missing asset, return
        # 404 so the browser surfaces the failure instead of trying to render HTML.
        if "." in Path(full_path).name:
            raise HTTPException(status_code=404, detail="Not found")
        return FileResponse(_index_file)
