"""
The example project: a small North Sea study, ready to explore.

`POST /api/local-projects/example` creates a project holding one file of each
kind the app works with — two HVAC cables, two DC cables, a WMM route, a WMM
grid and a bathymetry area — stored exactly as the model forms store them
(`file_data = {name, tag, magnetic, params}`, every parameter a string). It
then starts the analyses a newcomer would try first through the same code
path as `POST /{project_id}/runs`, so the runs are ordinary runs: they finish
on their own threads and the workspace's run list picks them up as they do.

The response comes back as soon as everything is queued.
"""

from __future__ import annotations

import json
import math
import uuid
from typing import Any

from fastapi import APIRouter

from .bathymetry import world_relief
from .dc_bipole import WMMRequest, wmm_lookup
from .local_projects import get_db, now_iso
from .logging_setup import get_logger
from .param_defs import ALL_DC_PARAMS, ALL_HVAC_PARAMS, HVAC_PRESETS
from .runs import RunCreate, create_run

router = APIRouter()
log = get_logger(__name__)

EXAMPLE_NAME = "Example project"
EXAMPLE_DESCRIPTION = (
    "A North Sea study to explore: HVAC and DC cables, a cable route, "
    "the Earth's field over the area and the seabed."
)

#: The cable route, (longitude, latitude), from the Norfolk coast to southern Norway.
ROUTE_WAYPOINTS: tuple[tuple[float, float], ...] = (
    (1.75, 52.95), (2.6, 54.1), (3.6, 55.2), (5.2, 56.4), (6.0, 57.6), (6.6, 58.1),
)
#: The area the WMM grid and the bathymetry cover.
AREA = {"lon0": 0.0, "lon1": 8.0, "lat0": 52.0, "lat1": 59.0}
#: Where the DC cables are pinned, on the route.
DC_SITE = {"lat": 56.4, "lng": 5.2}

#: Analysis labels as the Run Builder names runs (`lib/analyses.ts`).
ANALYSIS_LABELS = {
    "hvac-cross-section": "Cross-section field map",
    "dc-cross-section": "Cross-section field map",
    "dc-route-profile": "Route profile",
    "wmm-grid-map": "Geomagnetic grid map",
    "bathymetry-map": "Bathymetry map",
}

#: Run options as the Run Builder fills them by default.
_WINDOW = {"x_min": -1, "x_max": 1, "y_min": -1, "y_max": 1}
RUN_OPTIONS: dict[str, dict[str, Any]] = {
    "hvac-cross-section": {
        "mesh": "standard", **_WINDOW, "r_max": 3, "z_pos": "", "r_azimuthal": "",
        "profile_currents": "", "levels_uT": "1, 10, 100", "field_output": "resultant",
        "colorscale": "viridis",
    },
    "dc-cross-section": {
        "mesh": "fine", **_WINDOW, "r_max": 50, "profile_currents": "",
        "levels_uT": "1, 10, 100", "field_output": "resultant", "colorscale": "viridis",
    },
    "dc-route-profile": {
        "step_size": 100, "bathymetry": "global", "water_depth": "", "seabed_half_width": "",
        "surface_half_width": "", "angle_threshold": 1, "eval_distance": 1,
        "bearing_mode": "route", "date": "",
    },
    "wmm-grid-map": {"resolution": "0.5", "date": ""},
    "bathymetry-map": {"max_nodes": "256"},
}

#: What the WMM form stores besides the route or the area (all of its fields,
#: whichever mode the file is in).
_WMM_FORM_VALUES = {"dpi": "150", "date": "", "n_points": "200", "date_line": ""}


def form_string(value: Any) -> str:
    """A default as the forms write it (JavaScript's `String(value)`)."""
    if isinstance(value, str):
        return value
    number = float(value)
    if math.isfinite(number) and number.is_integer():
        return str(int(number))
    return repr(number)


def slug_tag(name: str) -> str:
    """The tag the forms derive from a name (`slugifyTag`): "North Sea" -> "north_sea"."""
    out, last_us = [], True
    for ch in name.lower():
        if ch.isascii() and ch.isalnum():
            out.append(ch)
            last_us = False
        elif not last_us:
            out.append("_")
            last_us = True
    return "".join(out).strip("_")[:50]


def interpolate_route(points: tuple[tuple[float, float], ...], n_points: int) -> list[tuple[float, float]]:
    """`n_points` samples spread evenly along the route, as the WMM form's capture does.

    Distances are haversine kilometres; samples are linear in longitude and
    latitude within a leg, and one within 1 % of the route length of a
    waypoint is left out.
    """
    def haversine_km(a, b):
        lat1, lat2 = math.radians(a[1]), math.radians(b[1])
        dlat, dlon = lat2 - lat1, math.radians(b[0] - a[0])
        h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
        return 2 * 6371.0088 * math.asin(math.sqrt(h))

    dists = [0.0]
    for a, b in zip(points, points[1:], strict=False):
        dists.append(dists[-1] + haversine_km(a, b))
    total = dists[-1]
    if total <= 0 or n_points < 1:
        return []
    step = total / (n_points + 1)
    near = total * 0.01
    out = []
    for i in range(1, n_points + 1):
        target = step * i
        seg = next((s for s in range(1, len(dists)) if dists[s] >= target), len(dists) - 1)
        start, end = dists[seg - 1], dists[seg]
        t = (target - start) / (end - start) if end > start else 0.0
        a, b = points[seg - 1], points[seg]
        if any(abs(target - d) < near for d in dists):
            continue
        out.append((a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))
    return out


def _fixed4(value: float) -> str:
    return f"{value:.4f}"


def _number4(value: float) -> str:
    """`+value.toFixed(4)` written back as text: 1.7500 -> "1.75"."""
    return form_string(round(value, 4))


def _earth_field_at(lat: float, lon: float) -> dict[str, str]:
    """B_earth X/Y/Z from the WMM at a point today, as the DC form's Look up fills them."""
    try:
        found = wmm_lookup(WMMRequest(lat=lat, lon=lon))
    except Exception as exc:  # noqa: BLE001 — fall back to the form's defaults
        log.warning("example project: WMM lookup failed: %s", exc)
        return {}
    if found.get("status") != "success":
        return {}
    return {
        "B_earth_X": form_string(found["Bx"]),
        "B_earth_Y": form_string(found["By"]),
        "B_earth_Z": form_string(found["Bz"]),
    }


def _example_files(earth: dict[str, str], with_bathymetry: bool) -> list[dict]:
    """The files of the example, each `{category, sub_type, data}` in tree order."""
    hvac = {d.key: form_string(d.default) for d in ALL_HVAC_PARAMS}
    # CIGRE case 2, a 30 kV array cable with magnetic armour, on the same installation.
    array_cable = {**hvac, **{k: form_string(v) for k, v in HVAC_PRESETS["cigre_2"][1].items()}}
    dc = {d.key: form_string(d.default) for d in ALL_DC_PARAMS}
    dc.update(earth)
    dc.update({"lat": form_string(DC_SITE["lat"]), "lng": form_string(DC_SITE["lng"])})
    # Both DC cables include the Earth's field: the route profile and the
    # cross-section's perturbation maps need it.
    dc["include_earth"] = "true"

    waypoints = "\n".join(f"{_fixed4(lon)},{_fixed4(lat)}" for lon, lat in ROUTE_WAYPOINTS)
    samples = interpolate_route(ROUTE_WAYPOINTS, int(_WMM_FORM_VALUES["n_points"]))
    coordinates = "\n".join(
        f"{_number4(lon)},{_number4(lat)}" for lon, lat in (*ROUTE_WAYPOINTS, *samples)
    )
    area = {key: form_string(value) for key, value in AREA.items()}
    corners = ((AREA["lon0"], AREA["lat0"]), (AREA["lon1"], AREA["lat0"]),
               (AREA["lon1"], AREA["lat1"]), (AREA["lon0"], AREA["lat1"]))

    def entry(category, sub_type, name, params, magnetic=None):
        data: dict[str, Any] = {"name": name, "tag": slug_tag(name)}
        if magnetic is not None:
            data["magnetic"] = magnetic
        data["params"] = params
        return {"category": category, "sub_type": sub_type, "data": data}

    files = [
        entry("cable", "hvac", "HVAC export cable", dict(hvac), magnetic=False),
        entry("cable", "hvac", "HVAC armoured array cable", array_cable, magnetic=True),
        entry("cable", "dc_bipole", "DC bipole", {**dc, "cable_config": "bipole"}),
        entry("cable", "dc_bipole", "DC monopole with return",
              {**dc, "cable_config": "monopole_return"}),
        entry("wmm", "line", "North Sea route", {
            **_WMM_FORM_VALUES, "mode": "line",
            "coordinates": coordinates, "waypoints": waypoints,
        }),
        entry("wmm", "grid", "North Sea", {
            **_WMM_FORM_VALUES, **area, "mode": "grid",
            "coordinates": "\n".join(f"{form_string(x)},{form_string(y)}" for x, y in corners),
            "waypoints": "",
        }),
    ]
    if with_bathymetry:
        files.append(entry("bathymetry", None, "North Sea seabed", dict(area)))
    return files


def _unique_example_name(conn) -> str:
    taken = {row["name"] for row in conn.execute("SELECT name FROM projects").fetchall()}
    if EXAMPLE_NAME not in taken:
        return EXAMPLE_NAME
    number = 2
    while f"{EXAMPLE_NAME} {number}" in taken:
        number += 1
    return f"{EXAMPLE_NAME} {number}"


def _snapshot(file: dict) -> dict:
    """The run snapshot of a file, as the Run Builder's `buildFileSnapshot` makes it."""
    data = file["data"]
    return {
        "kind": "file",
        "category": file["category"],
        "sub_type": file["sub_type"],
        "name": data["name"],
        "tag": data["tag"],
        "magnetic": data.get("magnetic") is True,
        "params": dict(data["params"]),
    }


def _start_run(project_id: str, analysis: str, file: dict, secondary: dict | None = None) -> dict:
    name = file["data"]["name"]
    body = RunCreate(
        name=f"{name}: {ANALYSIS_LABELS[analysis]} 1",
        input_kind="file",
        input_id=file["id"],
        input_label=name,
        secondary_input_id=secondary["id"] if secondary else None,
        analysis=analysis,
        options=dict(RUN_OPTIONS[analysis]),
        input_snapshot=_snapshot(file),
        secondary_snapshot=_snapshot(secondary) if secondary else None,
    )
    return create_run(project_id, body)


@router.post("/example", status_code=201)
def create_example_project():
    """Create the example project and start its runs. Returns the new project."""
    relief_installed = world_relief() is not None
    files = _example_files(_earth_field_at(DC_SITE["lat"], DC_SITE["lng"]), relief_installed)

    project_id = str(uuid.uuid4())
    ts = now_iso()
    with get_db() as conn:
        name = _unique_example_name(conn)
        conn.execute(
            "INSERT INTO projects (id, name, description, ui_mode, created_at, updated_at)"
            " VALUES (?, ?, ?, 'basic', ?, ?)",
            (project_id, name, EXAMPLE_DESCRIPTION, ts, ts),
        )
        conn.execute(
            "INSERT INTO project_data (project_id, updated_at) VALUES (?, ?)",
            (project_id, ts),
        )
        for file in files:
            file["id"] = uuid.uuid4().hex
            conn.execute(
                """INSERT INTO project_files
                       (id, project_id, category, sub_type, name, file_data, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
                (file["id"], project_id, file["category"], file["sub_type"],
                 file["data"]["name"], json.dumps(file["data"])),
            )
        conn.commit()

    by_name = {file["data"]["name"]: file for file in files}
    plan: list[tuple[str, str, str | None]] = [
        ("hvac-cross-section", "HVAC export cable", None),
        ("hvac-cross-section", "HVAC armoured array cable", None),
        ("dc-cross-section", "DC bipole", None),
        ("dc-route-profile", "DC monopole with return", "North Sea route"),
        ("wmm-grid-map", "North Sea", None),
    ]
    if relief_installed:
        plan.append(("bathymetry-map", "North Sea seabed", None))

    runs = []
    for analysis, input_name, secondary_name in plan:
        secondary = by_name[secondary_name] if secondary_name else None
        runs.append(_start_run(project_id, analysis, by_name[input_name], secondary)["id"])

    log.info("example project %s created with %d files and %d runs",
             project_id, len(files), len(runs))
    return {
        "id": project_id,
        "name": name,
        "description": EXAMPLE_DESCRIPTION,
        "ui_mode": "basic",
        "created_at": ts,
        "updated_at": ts,
        "files": [file["data"]["name"] for file in files],
        "runs": runs,
        "bathymetry": relief_installed,
    }
