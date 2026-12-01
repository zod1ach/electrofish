"""
Bathymetry: the built-in world relief model.

The app ships a whole-world elevation grid (NOAA ETOPO 2022, 60 arc seconds)
as a tiled relief file built by ``tools/build_relief.py``. Route analyses
sample seabed depth from it; the endpoints here expose it for previews and
the 3D route view.

    GET  /api/bathymetry/info     availability, source, citation, resolution
    POST /api/bathymetry/profile  elevation along a polyline
    POST /api/bathymetry/patch    a regular elevation grid over a box

Where the relief file is looked for, first match wins:

1. ``EM_RELIEF_FILE`` — an explicit path;
2. ``<_MEIPASS>/relief/`` — inside the PyInstaller bundle;
3. ``backend/data/relief/`` — a source checkout after running the build tool;
4. ``<EM_DATA_DIR>/relief/`` — a copy placed in the app's data folder.

A directory candidate takes ``etopo2022_60s.emr`` if present, else the first
``*.emr`` in it. Without any relief file the analyses still run: depth-based
outputs are left out and the run's log says why.
"""

from __future__ import annotations

import math
import os
import sys
import threading
from pathlib import Path

import numpy as np
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from calculations import geo
from calculations.relief import ReliefGrid, TiledRelief

from .logging_setup import get_logger

log = get_logger(__name__)
router = APIRouter()

RELIEF_FILENAME = "etopo2022_60s.emr"
_BACKEND_DIR = Path(__file__).resolve().parent.parent

_lock = threading.Lock()
_cached: dict = {"path": None, "relief": None}


def _candidates() -> list[Path]:
    out: list[Path] = []
    explicit = (os.environ.get("EM_RELIEF_FILE") or "").strip()
    if explicit:
        out.append(Path(explicit))
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        out.append(Path(meipass) / "relief")
    out.append(_BACKEND_DIR / "data" / "relief")
    data_dir = (os.environ.get("EM_DATA_DIR") or "").strip()
    if data_dir:
        out.append(Path(data_dir) / "relief")
    return out


def relief_path() -> Path | None:
    """The relief file the app will use, or None when there is none."""
    for candidate in _candidates():
        if candidate.is_file():
            return candidate
        if candidate.is_dir():
            preferred = candidate / RELIEF_FILENAME
            if preferred.is_file():
                return preferred
            found = sorted(candidate.glob("*.emr"))
            if found:
                return found[0]
    return None


def world_relief() -> ReliefGrid | None:
    """The built-in world relief model, opened once and shared; None if absent."""
    path = relief_path()
    with _lock:
        if path is None:
            _cached.update(path=None, relief=None)
            return None
        if _cached["path"] != path or _cached["relief"] is None:
            try:
                _cached.update(path=path, relief=TiledRelief(path))
                log.info("relief model %s opened", path)
            except Exception as exc:  # noqa: BLE001 — a bad file must not stop the app
                log.warning("relief file %s could not be opened: %s", path, exc)
                _cached.update(path=None, relief=None)
        return _cached["relief"]


def reset_cache() -> None:
    """Forget the opened model (tests point ``EM_RELIEF_FILE`` elsewhere)."""
    with _lock:
        _cached.update(path=None, relief=None)


def resolve_relief(choice: str | None) -> ReliefGrid | None:
    """The relief model an analysis asked for: ``"global"`` (default) or ``"none"``."""
    key = (choice or "global").strip().lower()
    if key in ("none", "off", "fixed", ""):
        return None
    if key in ("global", "world", "etopo"):
        return world_relief()
    raise ValueError(f"Unknown bathymetry source '{choice}'")


# ── Endpoints ─────────────────────────────────────────────────────────────

def _require() -> ReliefGrid:
    relief = world_relief()
    if relief is None:
        raise HTTPException(
            status_code=503,
            detail="No bathymetry is installed. Build it with backend/tools/build_relief.py.",
        )
    return relief


@router.get("/info")
def info():
    relief = world_relief()
    if relief is None:
        return {"available": False}
    return {"available": True, **relief.describe()}


class ProfileRequest(BaseModel):
    coords: list[list[float]] = Field(..., description="[[lon, lat], ...], at least 2")
    samples: int = Field(200, ge=2, le=5000)


@router.post("/profile")
def profile(req: ProfileRequest):
    relief = _require()
    coords = np.asarray(req.coords, dtype=float)
    if coords.ndim != 2 or coords.shape[0] < 2 or coords.shape[1] < 2:
        raise HTTPException(status_code=422, detail="Give at least two [lon, lat] points")
    if not np.all(np.isfinite(coords[:, :2])):
        raise HTTPException(status_code=422, detail="Coordinates must be finite numbers")
    cum = geo.cumulative_distance_m(coords[:, 0], coords[:, 1])
    distance = np.linspace(0.0, float(cum[-1]), req.samples)
    lons = np.interp(distance, cum, coords[:, 0])
    lats = np.interp(distance, cum, coords[:, 1])
    elevation = relief.sample(lons, lats)
    return {
        "distance_m": distance.tolist(),
        "lon": lons.tolist(),
        "lat": lats.tolist(),
        "elevation_m": [None if not math.isfinite(v) else round(float(v), 1) for v in elevation],
        "source": relief.name,
    }


class PatchRequest(BaseModel):
    lon_min: float
    lon_max: float
    lat_min: float
    lat_max: float
    max_nodes: int = Field(256, ge=2, le=1024)


def patch_payload(relief: ReliefGrid, lon_min: float, lon_max: float,
                  lat_min: float, lat_max: float, max_nodes: int) -> dict:
    """A JSON-ready elevation grid: rows south to north, whole metres, nulls for gaps."""
    lat_min = max(-90.0, lat_min)
    lat_max = min(90.0, lat_max)
    patch = relief.patch(lon_min, lon_max, lat_min, lat_max, max_nodes)
    z = patch["z"]
    rows = [[None if not math.isfinite(v) else int(round(v)) for v in row] for row in z]
    finite = z[np.isfinite(z)]
    return {
        "lons": [round(float(v), 6) for v in patch["lons"]],
        "lats": [round(float(v), 6) for v in patch["lats"]],
        "z": rows,
        "min_m": float(finite.min()) if finite.size else None,
        "max_m": float(finite.max()) if finite.size else None,
        "source": relief.name,
        "resolution_arcsec": round(relief.spec.dlon * 3600.0, 3),
    }


@router.post("/patch")
def patch(req: PatchRequest):
    relief = _require()
    try:
        return patch_payload(relief, req.lon_min, req.lon_max, req.lat_min, req.lat_max,
                             req.max_nodes)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


# ── The Bathymetry map analysis ───────────────────────────────────────────

def bathymetry_map(relief: ReliefGrid, lon0: float, lon1: float, lat0: float, lat1: float,
                   max_nodes: int = 256) -> dict:
    """Elevation over a box, as a stored run: one map and its headline numbers."""
    from .plot_helpers import surface_plot

    patch = relief.patch(lon0, lon1, max(-90.0, lat0), min(90.0, lat1), max_nodes)
    z = patch["z"]
    grid_lon, grid_lat = np.meshgrid(patch["lons"], patch["lats"])
    finite = z[np.isfinite(z)]
    if finite.size == 0:
        return {"status": "error", "message": f"{relief.name} has no data in this area"}
    sea = finite[finite < 0]
    resolution = round(relief.spec.dlon * 3600.0, 3)
    plots = {
        "elevation": surface_plot(
            grid_lon, grid_lat, z, "Seabed and land elevation", "Longitude (°)", "Latitude (°)",
            "elevation (m)", cmap="relief", zmid=0.0,
            subtitle=f"{relief.name}, {resolution:g} arc-second grid; negative below sea level",
        ),
    }
    results = {
        "elevation_min_m": float(finite.min()),
        "elevation_max_m": float(finite.max()),
        "sea_fraction_pct": float(100.0 * sea.size / finite.size),
        "grid_nodes": int(z.size),
        "bathymetry": relief.name,
        "resolution_arcsec": resolution,
        "bathymetry_citation": relief.meta.get("citation", ""),
    }
    if sea.size:
        results["water_depth_mean_m"] = float(-sea.mean())
        results["water_depth_max_m"] = float(-sea.min())
    return {"status": "success", "plots": plots, "results": results}
