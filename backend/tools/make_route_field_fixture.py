"""
Write the fixture that pins the explorer's TypeScript field maths to the backend.

The route explorer draws a cross-section at any point of a route in the
browser (``frontend/src/lib/route-field.ts``), on a graded polar mesh
(``frontend/src/lib/section-mesh.ts``). This script evaluates
``api.cable_3d.section_values`` — the backend's own formulas — for a spread of
cable layouts, Earth fields, headings, slopes and points, builds
``calculations.mesh.dc_mesh`` meshes with the masks ``api.dc_bipole`` applies,
and writes the results where the frontend tests read them::

    .venv/Scripts/python.exe tools/make_route_field_fixture.py

``tests/test_route_profile.py`` fails if the committed fixture no longer
matches the backend, so rerun this after any deliberate change to the maths.
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))

import numpy as np  # noqa: E402

from api.cable_3d import section_values  # noqa: E402
from calculations import field_analysis as fa  # noqa: E402
from calculations import mesh as mesh_mod  # noqa: E402

FIXTURE = (BACKEND.parent / "frontend" / "src" / "lib" / "__tests__" / "fixtures"
           / "route-field-parity.json")

LAYOUTS = {
    "bipole": fa.dc_layout("bipole", 0.06),
    "bipole_two_circuits": fa.dc_layout("bipole", 0.06, 0.3, 1.0, "same"),
    "monopole": fa.dc_layout("monopole", 0.06),
    "monopole_return": fa.dc_layout("monopole_return", 0.06, None, 0.0, "opposite", 0.03, 0.3),
}

FRAMES = [
    {"bearing_deg": 15.0, "slope_deg": 0.0, "earth_ned_nT": [17000.0, 700.0, 47000.0]},
    {"bearing_deg": 250.0, "slope_deg": -3.0, "earth_ned_nT": [21000.0, 4500.0, -38000.0]},
    {"bearing_deg": 92.5, "slope_deg": 6.0, "earth_ned_nT": [27000.0, -1200.0, 12000.0]},
]

XS = [-3.0, -0.5, 0.0, 0.07, 2.5]
YS = [-1.0, 0.0, 0.5, 1.0, 30.0]

#: (layout, mesh preset, window as x_min, x_max, y_min, y_max)
MESH_CASES = [
    ("bipole", "standard", (-10.0, 10.0, -5.0, 6.0)),
    ("bipole_two_circuits", "standard", (-3.0, 3.0, -1.5, 2.5)),
    ("monopole", "fine", (-2.0, 2.0, -1.0, 1.5)),
    ("monopole_return", "standard", (-4.0, 4.0, -2.0, 30.0)),
]


def mesh_case(name: str, preset: str, window) -> dict:
    """A mesh and the nodes a map leaves out, masked as ``api.dc_bipole`` does."""
    layout = LAYOUTS[name]
    mesh = mesh_mod.dc_mesh(layout, window, preset)
    X, Y = mesh.xy()
    deep = np.zeros(X.shape, dtype=bool)
    for c in layout:
        deep |= mesh_mod.deep_inside(fa.dc_layout_mask(X, Y, [c]))
    hidden = deep | mesh_mod.beyond_window(mesh, window)
    return {
        "layout_name": name,
        "layout": [[float(v) for v in c] for c in layout],
        "preset": preset,
        "window": [float(v) for v in window],
        "cx": float(mesh.cx),
        "cy": float(mesh.cy),
        "r": [float(v) for v in mesh.r],
        "n_theta": mesh.n_theta,
        "hidden": int(hidden.sum()),
        "hidden_per_spoke": [int(v) for v in hidden.sum(axis=1)],
    }


def build() -> dict:
    cases = []
    xs = [x for x in XS for _y in YS]
    ys = [y for _x in XS for y in YS]
    for name, layout in LAYOUTS.items():
        for frame in FRAMES:
            for current in (1000.0, -650.0):
                values = section_values(layout, current, frame["bearing_deg"], frame["slope_deg"],
                                        frame["earth_ned_nT"], xs, ys)
                cases.append({
                    "layout_name": name,
                    "layout": [[float(v) for v in c] for c in layout],
                    "current_A": current,
                    **frame,
                    "x": xs,
                    "y": ys,
                    **{key: [None if not math.isfinite(v) else float(v) for v in arr]
                       for key, arr in values.items()},
                })
    meshes = [mesh_case(name, preset, window) for name, preset, window in MESH_CASES]
    return {"cases": cases, "meshes": meshes}


def main() -> int:
    FIXTURE.parent.mkdir(parents=True, exist_ok=True)
    FIXTURE.write_text(json.dumps(build(), indent=1) + "\n", encoding="utf-8")
    print(f"wrote {FIXTURE}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
