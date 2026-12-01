"""
Graded polar meshes for the cross-section maps.

The field of a cable changes fastest at the cable surface and slowly far away,
so a uniform grid either wastes points far out or smears the detail close in
(the "mesh element effect" in the maps, and contours drawn as polygons). These
meshes put their finest rings at the surfaces that matter and let the ring
spacing grow smoothly with distance, the way the MATLAB's polar grids and the
COMSOL mesh behind its DC plots do.

A mesh is a set of radii ``r`` (ascending, non-uniform) and angles ``theta``
(uniform over one turn, endpoint excluded) about a centre. Every node is
``(cx + r cos theta, cy + r sin theta)``. Field values are returned as
``z[i_theta][i_r]``.

The ring spacing at radius ``r`` is

    h(r) = min(h_max, min_t (h0 + (g - 1) * |r - t|))

over the *target* radii ``t`` (the cable surface for an AC cable; the inner
and outer surfaces of every conductor, measured from the centre, for a DC
layout): ``h0`` at a target, growing linearly — i.e. geometrically in the
number of rings — with distance from it, never coarser than ``h_max``.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np

#: Mesh presets offered in the Run Builder. ``h0`` is the ring spacing at a
#: target surface (m), ``growth`` the per-ring growth, ``n_theta`` the number
#: of angles around a full turn, and ``h_max_fraction`` caps the spacing at a
#: fraction of the outer radius so the far field stays smooth too.
MESH_PRESETS: dict[str, dict] = {
    "standard": {"h0": 1.0e-3, "growth": 1.05, "n_theta": 360, "h_max_fraction": 1 / 60},
    "fine": {"h0": 2.5e-4, "growth": 1.03, "n_theta": 720, "h_max_fraction": 1 / 120},
    "ultra": {"h0": 5.0e-5, "growth": 1.02, "n_theta": 1440, "h_max_fraction": 1 / 240},
}

#: DC fields are smooth 1/r fields without the AC helix harmonics, and a DC
#: run carries four maps, so its presets are coarser at the surfaces and in
#: angle: the same three names, about the same number of nodes per run.
DC_MESH_PRESETS: dict[str, dict] = {
    "standard": {"h0": 2.0e-3, "growth": 1.07, "n_theta": 360, "h_max_fraction": 1 / 60},
    "fine": {"h0": 5.0e-4, "growth": 1.05, "n_theta": 480, "h_max_fraction": 1 / 120},
    "ultra": {"h0": 1.0e-4, "growth": 1.04, "n_theta": 720, "h_max_fraction": 1 / 240},
}

DEFAULT_PRESET = "fine"

#: Hard cap on rings so a mis-typed window cannot produce an enormous mesh.
MAX_RINGS = 2000


@dataclass(frozen=True)
class PolarMesh:
    cx: float
    cy: float
    r: np.ndarray        # (n_r,) ascending
    theta: np.ndarray    # (n_theta,) radians, uniform, [0, 2pi)
    preset: str

    @property
    def n_r(self) -> int:
        return int(self.r.size)

    @property
    def n_theta(self) -> int:
        return int(self.theta.size)

    @property
    def nodes(self) -> int:
        return self.n_r * self.n_theta

    def rphi(self):
        """``(r, phi)`` shaped ``(1, n_r)`` and ``(n_theta, 1)`` for broadcasting.

        The three-helix series evaluate every Bessel function on ``r`` alone
        and every trigonometric term on ``phi`` alone, so feeding them these
        shapes costs ``O(n_r + n_theta)`` special functions instead of one per
        node, and returns ``(n_theta, n_r)`` arrays.
        """
        return self.r[None, :], self.theta[:, None]

    def xy(self):
        """Node coordinates, each ``(n_theta, n_r)``, relative to the origin."""
        return (
            self.cx + self.r[None, :] * np.cos(self.theta)[:, None],
            self.cy + self.r[None, :] * np.sin(self.theta)[:, None],
        )


def preset_of(name: str | None, table: dict | None = None) -> tuple[str, dict]:
    table = table or MESH_PRESETS
    key = (name or DEFAULT_PRESET).strip().lower()
    if key not in table:
        raise ValueError(
            f"Mesh must be one of {', '.join(table)} (got '{name}')"
        )
    return key, table[key]


def graded_radii(r_start: float, r_end: float, targets, h0: float, growth: float,
                 h_max: float) -> np.ndarray:
    """Radii from ``r_start`` to ``r_end`` (both included) graded towards ``targets``."""
    r_start = float(r_start)
    r_end = float(r_end)
    if not (math.isfinite(r_start) and math.isfinite(r_end)) or r_end <= r_start:
        raise ValueError("graded_radii needs r_end > r_start")
    ts = [float(t) for t in targets if math.isfinite(float(t))] or [r_start]
    slope = max(growth - 1.0, 1e-6)
    out = [r_start]
    r = r_start
    while r < r_end and len(out) < MAX_RINGS:
        h = min(h_max, min(h0 + slope * abs(r - t) for t in ts))
        r = r + max(h, h0)
        out.append(min(r, r_end))
    if out[-1] < r_end:
        out.append(r_end)
    radii = np.unique(np.asarray(out, dtype=float))
    return radii


def window_reach(cx: float, cy: float, window) -> float:
    """Distance from the centre to the furthest corner of the plot window."""
    x_min, x_max, y_min, y_max = window
    return max(
        math.hypot(x - cx, y - cy)
        for x in (x_min, x_max) for y in (y_min, y_max)
    )


def ac_mesh(r_cable: float, window, preset: str | None = None) -> PolarMesh:
    """Mesh about an AC cable axis: finest at the cable surface, out to the
    window's furthest corner."""
    name, p = preset_of(preset)
    reach = window_reach(0.0, 0.0, window)
    r_end = max(reach, r_cable * 1.05)
    h_max = max(r_end * p["h_max_fraction"], p["h0"])
    r = graded_radii(r_cable, r_end, [r_cable], p["h0"], p["growth"], h_max)
    theta = np.linspace(0.0, 2 * np.pi, p["n_theta"], endpoint=False)
    return PolarMesh(0.0, 0.0, r, theta, name)


def dc_mesh(layout, window, preset: str | None = None) -> PolarMesh:
    """Mesh about the centre of a DC conductor group.

    ``layout`` is ``[(x, y, sign, radius), ...]``. The rings are finest at the
    inner and outer surface of every conductor, measured from the group's
    centre, and start just off the centre so a touching bipole is resolved
    where its two cables meet.
    """
    name, p = preset_of(preset, DC_MESH_PRESETS)
    xs = [c[0] for c in layout]
    ys = [c[1] for c in layout]
    cx = (min(xs) + max(xs)) / 2.0
    cy = (min(ys) + max(ys)) / 2.0
    targets = [0.0]
    for x0, y0, _sign, radius in layout:
        d = math.hypot(x0 - cx, y0 - cy)
        targets += [max(d - radius, 0.0), d + radius]
    reach = window_reach(cx, cy, window)
    r_end = max(reach, max(targets) * 1.05)
    h_max = max(r_end * p["h_max_fraction"], p["h0"])
    r = graded_radii(p["h0"] * 0.5, r_end, targets, p["h0"], p["growth"], h_max)
    theta = np.linspace(0.0, 2 * np.pi, p["n_theta"], endpoint=False)
    return PolarMesh(cx, cy, r, theta, name)


def inside_window(mesh: PolarMesh, window) -> np.ndarray:
    """``(n_theta, n_r)`` mask of the nodes inside the plot window."""
    x, y = mesh.xy()
    x_min, x_max, y_min, y_max = window
    return (x >= x_min) & (x <= x_max) & (y >= y_min) & (y <= y_max)


def grow(mask: np.ndarray) -> np.ndarray:
    """``mask`` plus every node one spoke or one ring away from it (θ wraps)."""
    keep = mask | np.roll(mask, 1, axis=0) | np.roll(mask, -1, axis=0)
    grown = keep.copy()
    grown[:, 1:] |= keep[:, :-1]
    grown[:, :-1] |= keep[:, 1:]
    return grown


def beyond_window(mesh: PolarMesh, window) -> np.ndarray:
    """``(n_theta, n_r)`` mask of the nodes a map can leave out.

    A node outside the window is still needed when a neighbour (one ring or
    one spoke away) is inside it: the cell between them straddles the window
    edge, and without both corners the map would show a saw-tooth there. So
    the window mask is grown by one node each way before inverting. Reported
    extremes use the strict ``inside_window``.
    """
    return ~grow(inside_window(mesh, window))


def deep_inside(mask: np.ndarray) -> np.ndarray:
    """Nodes of ``mask`` with no neighbour outside it.

    The map counterpart of ``beyond_window`` for a hole such as a conductor:
    the nodes just inside its surface keep their values so the cells that
    straddle the surface render up to it (the drawn disc covers the inside),
    instead of a saw-tooth ring of empty cells round the cable.
    """
    return ~grow(~mask)
