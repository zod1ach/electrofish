"""
The golden physics cases and the snapshot shape they freeze.

Shared by ``test_physics_golden.py`` (compare) and ``regen_fixtures.py``
(rewrite) so there is exactly one definition of what a fixture contains.

A snapshot is deliberately *not* the whole result payload — a full grid-100
heatmap is ~2 MB of JSON and would make every diff unreadable. It captures:

* ``results``       — every headline scalar, compared at rel tol 1e-9;
* ``plot_shape``    — each plot's key set and ``type``, so a plot cannot be
                      renamed, dropped or silently change kind;
* ``z_samples``     — a deterministic stride-7 sample of each heatmap's ``z``
                      grid (and, for polar-mesh maps, of the mesh radii and
                      angles) plus the first/last of each line or polar
                      series, compared at rel tol 1e-9.

The maps are on a graded polar mesh, so ``z`` is
``z[i_theta][i_r]``; a stride-7 walk still covers every ring band and spoke.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from api.dc_bipole import DCBipoleParams
from api.dc_bipole import compute as compute_dc_bipole
from api.hvac_magnetic import HvacMagParams
from api.hvac_magnetic import compute as compute_hvac_mag
from api.hvac_nonmagnetic import HvacNonmagParams
from api.hvac_nonmagnetic import compute as compute_hvac_nonmag

# `tests/__init__.py` must have redirected EM_DATA_DIR before these land.
from . import TEST_DATA_DIR  # noqa: F401

# ── Provenance stamped into every fixture ───────────────────────────────

PROVENANCE = {
    "frozen": "MATLAB_Updated 2026-10, graded polar mesh",
    "note": (
        "re-baselined 2026-10-06 (second time that day) when the maps moved from "
        "uniform Cartesian grids to the graded polar mesh of calculations/mesh.py. "
        "The field functions did not change: before re-baselining, the exact line "
        "evaluator reproduced every map sample of the previous fixtures at its "
        "(x, y) point with zero difference, and those samples are kept in "
        "cartesian_points_2026-10.json with a test that holds that link. Map-derived "
        "scalars (max/min over the map) moved because the mesh samples the cable "
        "surface itself. The port is pinned line by line to the MATLAB by "
        "test_matlab_updated_parity.py."
    ),
}

#: The HVAC cases' provenance: the same block plus what moved their numbers last.
HVAC_PROVENANCE = {
    **PROVENANCE,
    "hvac_defaults": (
        "re-baselined when the HVAC defaults became CIGRE case 8 (220 kV export cable: "
        "I_AC 1135 A, s 0.1046 m, R_s 2.3981512577e-4 ohm/m) and the helix radius "
        "became s / sqrt(3) instead of an input. The geometry is the same to 5e-6 "
        "(0.1046 / sqrt(3) = 0.0603907 m against 0.060391 m); the fields scale with the "
        "current times the sheath reduction factor. No field function changed."
    ),
}

# Sampling stride for the heatmap grids.
SAMPLE_STRIDE = 7

# Relative tolerance for every frozen float.
REL_TOL = 1e-9


# ── Cases ───────────────────────────────────────────────────────────────

class Case:
    """One frozen calculation: a name, a params model and a compute function."""

    def __init__(
        self,
        name: str,
        model: Callable[..., Any],
        compute: Callable[[Any], dict],
        params: dict,
        provenance: dict | None = None,
    ) -> None:
        self.name = name
        self._model = model
        self._compute = compute
        self.params = params
        self.provenance = provenance if provenance is not None else PROVENANCE

    @property
    def fixture_file(self) -> str:
        return f"{self.name}.json"

    def run(self) -> dict:
        return self._compute(self._model(**self.params))


# The mesh preset is the only thing varied: everything else is the model's own
# documented default, so a default change shows up as a fixture diff.
CASES: list[Case] = [
    Case("hvac_nonmagnetic_standard", HvacNonmagParams, compute_hvac_nonmag, {"mesh": "standard"},
         HVAC_PROVENANCE),
    # "fine" (the app's default) for the non-magnetic model only — enough to
    # catch a mesh-dependent regression without doubling the suite's runtime.
    Case("hvac_nonmagnetic_fine", HvacNonmagParams, compute_hvac_nonmag, {"mesh": "fine"},
         HVAC_PROVENANCE),
    Case("hvac_magnetic_standard", HvacMagParams, compute_hvac_mag, {"mesh": "standard"},
         HVAC_PROVENANCE),
    Case("dc_bipole_standard", DCBipoleParams, compute_dc_bipole, {"mesh": "standard"}),
]

CASES_BY_NAME = {case.name: case for case in CASES}


# ── Snapshot extraction ─────────────────────────────────────────────────

def _sample_grid(z: list, stride: int = SAMPLE_STRIDE) -> list:
    """Every `stride`-th row and column of a z grid, flattened. Nulls kept."""
    out: list = []
    for row in z[::stride]:
        if not isinstance(row, list):
            continue
        out.extend(row[::stride])
    return out


def _sample_series(values: list, stride: int = SAMPLE_STRIDE) -> list:
    """Stride sample of a 1-D series, always including the last point."""
    if not values:
        return []
    out = list(values[::stride])
    if (len(values) - 1) % stride != 0:
        out.append(values[-1])
    return out


def plot_shape(plots: dict) -> dict:
    """`{plot_key: {"type": ..., "keys": [...]}}` — the plot contract."""
    shape: dict = {}
    for key in sorted(plots):
        plot = plots[key]
        if not isinstance(plot, dict):
            shape[key] = {"type": None, "keys": []}
            continue
        shape[key] = {"type": plot.get("type"), "keys": sorted(plot.keys())}
    return shape


def z_samples(plots: dict) -> dict:
    """Deterministic numeric sample of every plot's data arrays."""
    samples: dict = {}
    for key in sorted(plots):
        plot = plots[key]
        if not isinstance(plot, dict):
            continue
        entry: dict = {"stride": SAMPLE_STRIDE}
        z = plot.get("z")
        if isinstance(z, list) and z and isinstance(z[0], list):
            entry["shape"] = [len(z), len(z[0])]
            entry["z"] = _sample_grid(z)
        for field in ("x", "y", "theta", "r", "contour_levels"):
            values = plot.get(field)
            if isinstance(values, list) and values and not isinstance(values[0], list):
                entry[field] = _sample_series(values)
        for field in ("zmin", "zmax", "z_ref"):
            if field in plot:
                entry[field] = plot[field]
        mesh = plot.get("polar_mesh")
        if isinstance(mesh, dict):
            entry["mesh_center"] = mesh.get("center")
            entry["mesh_r"] = _sample_series(mesh.get("r") or [])
            entry["mesh_theta"] = _sample_series(mesh.get("theta") or [])
        samples[key] = entry
    return samples


def snapshot(case: Case) -> dict:
    """Run a case and reduce it to its frozen form."""
    result = case.run()
    plots = result.get("plots") or {}
    return {
        "provenance": dict(case.provenance),
        "case": case.name,
        "params": dict(case.params),
        "status": result.get("status"),
        "results": dict(result.get("results") or {}),
        "plot_shape": plot_shape(plots),
        "z_samples": z_samples(plots),
    }
