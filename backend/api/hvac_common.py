"""
Shared cross-section builder for both HVAC cable models.

``hvac_nonmagnetic`` and ``hvac_magnetic`` differ only in their field
functions (plain three-helix series vs. the armour-screened series). Every
plot and every derived number is built here from those functions, so the two
models cannot drift apart. The plot set follows ``main_code_field_plots.m``
(MATLAB_Updated):

* surface maps of |B| and |E| over the cross-section at one axial plane z;
* |B| and |E| against distance from the cable surface, both sides of the
  cable (phi = pi to the left, phi = 0 to the right), one curve per current;
* |B| and |E| against azimuthal angle on a circle (default: the cable surface);
* |B| and |E| along the cable, z from 0 to one lay length, at the cable
  surface (phi = 0);

plus what the app adds on top: the one-lay-length envelope, the polarisation
ellipse, distance-to-level, and — when the cable is buried — the seabed line
and |B|/|E| along the seabed. Exposure over one whole lay length: the
furthest the field reaches each level in any direction, the width of seabed
at or above each level, and |B| and |E| straight up from the seabed to the
sea surface (or the profile range).

Fixed choices: the harmonic count is always ``HARMONICS``
(10, as in the MATLAB) and the frequency is 50 or 60 Hz.
"""

from __future__ import annotations

from collections.abc import Callable
from typing import ClassVar

import numpy as np
from pydantic import BaseModel, Field, field_validator

from calculations import field_analysis as fa
from calculations import mesh as mesh_mod
from calculations.armour import sheath_reduction_factor

from .plot_helpers import (
    multi_line_plot,
    polar_multi_plot,
    polar_surface_plot,
    sea_surface_shapes,
)

#: Number of harmonics in every series. Fixed (N_calc = 10 in the MATLAB);
#: the form does not offer it.
HARMONICS = 10

#: The only supply frequencies the app models.
FREQUENCIES = (50.0, 60.0)

PHI0 = (0.0, 2 * np.pi / 3, 4 * np.pi / 3)

#: Samples along each profile line.
PROFILE_SAMPLES = 400

#: How far from the cable axis (m) the worst-case reach and the seabed widths
#: are searched. The field of the twisted three-core cable falls off
#: exponentially: at 100 m it is rounding noise.
SEARCH_LIMIT = 100.0

#: Geometric steps past the profile range (or the plotted seabed line) in
#: that search.
SEARCH_TAIL = 120

#: Heights sampled on the line straight up from the seabed.
COLUMN_SAMPLES = 200

#: Positions across the seabed searched within the plotted half-width when no
#: seabed profile is drawn (a surface-laid cable); the crossings are resampled.
SEABED_SEARCH_SAMPLES = 101

#: Every this-many radius of the radial profile starts the worst-case search;
#: its crossings are resampled, so a coarser start loses nothing.
REACH_STRIDE = 4

#: Colour of the max-over-one-lay-length curves.
ENVELOPE_COLOUR = "#f59e0b"


def helix_radius(s: float) -> float:
    """Helix radius (m) of the three power cores: a = s / sqrt(3) = (sqrt(3) / 3) s.

    The cores' axes form an equilateral triangle of side ``s`` (the conductor
    spacing) about the cable axis, so each lies ``s / sqrt(3)`` from it.
    """
    return (np.sqrt(3.0) / 3.0) * float(s)


class HvacBaseParams(BaseModel):
    """The inputs of one HVAC cross-section.

    The defaults are CIGRE case 8, a 220 kV export cable. There is no helix
    radius input: ``R_h`` is derived from the conductor spacing ``s``
    (``helix_radius``), and a value sent for it is ignored, as are ``t`` and
    any ``N_calc`` other than 10.
    """

    p_c: float = Field(2.750, description="Conductor lay length (m)")
    r_AC: float = Field(0.1225, description="Cable radius (m)")
    d_s: float = Field(0.0958, description="Sheath diameter (m)")
    R_s: float = Field(2.3981512577e-4, description="Sheath resistance (Ω/m)")
    f: float = Field(50, description="Frequency (Hz): 50 or 60")
    I_AC: float = Field(1135, description="Current (A)")
    N_calc: int = Field(
        HARMONICS,
        description="Number of harmonics. Fixed at 10; any value sent is replaced.",
    )
    s: float = Field(
        0.1046,
        description="Conductor spacing (m): the distance between the axes of adjacent "
                    "cores. Sets the helix radius s / sqrt(3) and the sheath reduction factor.",
    )
    grid_size: int = Field(
        400,
        description="Ignored: the maps use a graded polar mesh (see `mesh`).",
    )
    mesh: str = Field(
        mesh_mod.DEFAULT_PRESET,
        description="Map mesh: 'standard', 'fine' (default) or 'ultra'. Rings are finest "
                    "at the cable surface and grow with distance (calculations/mesh.py).",
    )
    x_min: float = Field(-1, description="X-axis min (m)")
    x_max: float = Field(1, description="X-axis max (m)")
    y_min: float = Field(-1, description="Y-axis min (m)")
    y_max: float = Field(1, description="Y-axis max (m)")
    r_max: float = Field(3, description="Radial profile max distance from the cable axis (m)")
    z_pos: float | None = Field(
        None,
        description="Axial position z (m) used for the surfaces and the radial "
                    "and azimuthal profiles. Default (null) is p_c/2.",
    )
    r_azimuthal: float | None = Field(
        None,
        description="Radius (m) of the azimuthal profile circle. Default (null) "
                    "is the cable surface r_AC, as in main_code_field_plots.m.",
    )
    profile_currents: str | list[float] | None = Field(
        None,
        description="Currents (A) to draw one profile curve each for, e.g. "
                    "'600, 800, 1000'. Null or blank: the cable's own current.",
    )
    buried: bool = Field(False, description="Cable buried below the seabed")
    burial_depth: float = Field(
        1.0, description="Depth from the seabed down to the cable centre (m)",
    )
    levels_uT: str | list[float] | None = Field(
        None,
        description="Field levels in µT to report a distance for, e.g. "
                    "'1, 10, 100'. Null uses 1/10/100; '' disables.",
    )
    levels_uVm: str | list[float] | None = Field(
        None,
        description="|E| levels in µV/m for the worst-case reach, the seabed widths and "
                    "the heights above the cable, e.g. '0.5, 5'. Null or blank: none.",
    )
    water_depth: float | None = Field(
        None,
        description="Water depth (m) from the seabed to the sea surface. Null: the "
                    "field above the cable runs up to r_max from the cable axis.",
    )
    field_output: str = Field(
        "resultant",
        description="'resultant' (default), 'components' (adds |Bx|,|By|,|Bz| "
                    "surfaces) or 'ellipse' (adds polarisation axis surfaces).",
    )
    dpi: int = Field(150, description="Plot DPI (72-600)")

    #: Values computed from the inputs, recorded with them in a run's provenance.
    DERIVED_INPUTS: ClassVar[tuple[str, ...]] = ("R_h",)

    @property
    def R_h(self) -> float:
        """Helix radius (m), derived from the conductor spacing."""
        return helix_radius(self.s)

    @field_validator("water_depth")
    @classmethod
    def _water(cls, value: float | None) -> float | None:
        if value is None:
            return None
        if not np.isfinite(value) or value <= 0:
            raise ValueError("Water depth must be greater than 0 m")
        return float(value)

    @field_validator("f")
    @classmethod
    def _frequency(cls, value: float) -> float:
        if float(value) not in FREQUENCIES:
            raise ValueError(f"Frequency must be 50 Hz or 60 Hz (got {value:g} Hz)")
        return float(value)

    @field_validator("N_calc")
    @classmethod
    def _harmonics(cls, _value: int) -> int:
        return HARMONICS

    @field_validator("mesh")
    @classmethod
    def _mesh(cls, value: str) -> str:
        return mesh_mod.preset_of(value)[0]

    @field_validator("burial_depth")
    @classmethod
    def _depth(cls, value: float) -> float:
        if not np.isfinite(value) or value <= 0:
            raise ValueError("Burial depth must be greater than 0 m")
        return float(value)


# A field function takes (x, y, z, (I1, I2, I3)) and returns
# (component_1, component_2, component_3, norm), all complex phasors. Its polar
# twin takes (r, phi, z, (I1, I2, I3)) with broadcastable r and phi.
FieldFn = Callable[..., tuple]


def phase_currents(p: HvacBaseParams, current: float):
    """The three phase currents for ``current`` after the sheath reduction."""
    sheath = sheath_reduction_factor(p.R_s, p.d_s, p.s, p.f)
    return tuple(sheath * current * np.exp(1j * phase) for phase in PHI0)


def _signed_profile(fn: FieldFn, r_from_axis, z_val, currents, r_AC, scale):
    """|field| along phi = pi (left, negative distances) and phi = 0 (right).

    ``main_code_field_plots.m`` plots ``[-r, NaN, r]`` against
    ``[B(phi=pi), NaN, B(phi=0)]`` and relabels the ticks as distance from the
    cable surface. Here the x values *are* that distance, signed, with a
    ``None`` break across the cable itself.
    """
    d = (r_from_axis - r_AC)
    zs = np.full_like(r_from_axis, z_val)
    left = np.abs(fn(-r_from_axis, np.zeros_like(r_from_axis), zs, currents)[3]) * scale
    right = np.abs(fn(r_from_axis, np.zeros_like(r_from_axis), zs, currents)[3]) * scale
    x = (-d[::-1]).tolist() + [None] + d.tolist()
    y = left[::-1].tolist() + [None] + right.tolist()
    return x, y, right


def lay_length_max(fn_rphi: FieldFn, radii, z_val, currents, r_AC, scale=1.0):
    """The largest |field| a point at each radius sees over one lay length, and where.

    Every term of the solution carries n(phi0 - phi + Omega z), so moving the
    plane by dz turns the whole pattern by Omega dz about the axis: over one
    lay length a point at radius r passes every value on the ring of radius r
    at any one plane. The ring is searched at the plane ``z_val``
    (``fa.ring_max``), which stands for all of them. Returns ``(peak, phi)``,
    ``phi`` being the direction of the peak at the plane ``z_val`` (at plane
    z it is turned by Omega (z - z_val)); NaN inside the cable.
    """
    r = np.asarray(radii, dtype=float)
    peak = np.full(r.shape, np.nan)
    phi = np.full(r.shape, np.nan)
    ok = np.isfinite(r) & (r >= r_AC)
    if ok.any():
        # Each radius once: a line across the cable meets most of them twice.
        radii_ok, back = np.unique(r[ok], return_inverse=True)
        ring, angle = fa.ring_max(
            lambda rr, pp: np.abs(fn_rphi(rr, pp, z_val, currents)[3]) * scale, radii_ok)
        peak[ok], phi[ok] = ring[back], angle[back]
    return peak, phi


def _listed(values) -> list:
    """A float list for a plot, with None where there is no value."""
    return [float(v) if np.isfinite(v) else None for v in np.asarray(values, dtype=float)]


def compute_cross_section(
    p: HvacBaseParams,
    B_fn: FieldFn,
    E_fn: FieldFn,
    *,
    B_rphi: FieldFn,
    E_rphi: FieldFn,
    model_title: str,
    extra_results: dict | None = None,
) -> dict:
    """Every plot and result for one HVAC cable. Pure; no I/O.

    The maps are evaluated on a graded polar mesh about the cable axis
    (``calculations/mesh.py``): the first ring is the cable surface itself and
    the rings are finest there, so the surface field and its contours are
    resolved to a fraction of a millimetre while the far field stays light.
    The polar twins ``B_rphi`` / ``E_rphi`` evaluate each Bessel term once per
    ring and each trig term once per angle.
    """
    dpi = min(max(p.dpi, 72), 600)
    own = phase_currents(p, p.I_AC)
    sheath = sheath_reduction_factor(p.R_s, p.d_s, p.s, p.f)

    # The seabed: the burial depth above the cable centre, or the cable's base
    # when it lies on the seabed (as the route profile takes it).
    seabed_y = float(p.burial_depth) if p.buried else -float(p.r_AC)
    if p.water_depth is not None and seabed_y + p.water_depth <= p.r_AC:
        return {
            "status": "error",
            "message": (
                f"Water depth {p.water_depth:g} m leaves the top of the cable above the sea "
                f"surface: it must exceed {p.r_AC - seabed_y:.3g} m."
            ),
        }

    # A buried cable's seabed line has to be on the map: stretch the window up
    # to it rather than silently drawing nothing.
    y_max = p.y_max
    if p.buried and p.burial_depth >= y_max:
        y_max = p.burial_depth * 1.25
    window = (p.x_min, p.x_max, p.y_min, y_max)
    mesh = mesh_mod.ac_mesh(p.r_AC, window, p.mesh)
    rr, ph = mesh.rphi()
    outside = ~mesh_mod.inside_window(mesh, window)
    # The maps keep one node of margin beyond the window (beyond_window), so
    # the cells along its edge render; the reported extremes use `outside`.
    drop = mesh_mod.beyond_window(mesh, window)

    # ── One z for the surfaces and the radial and azimuthal profiles. Every term
    # of the solution carries n*(phi0 - phi + Omega*z) with Omega = 2*pi/p_c,
    # so a profile taken at a different z would sit on the wrong side of the
    # map beside it. They share one plane, stated in every subtitle.
    z_val = (p.p_c / 2) if p.z_pos is None else float(p.z_pos)
    z_label = f"z = {z_val:.4g} m" + (" (p_c/2)" if p.z_pos is None else "")
    Br, Bphi, Bz, Bnorm = B_rphi(rr, ph, z_val, own)
    Er, Ephi, Ez, Enorm = E_rphi(rr, ph, z_val, own)

    # Nodes well beyond the window carry no picture: dropped from the maps.
    mask = drop
    Bnorm_uT = np.abs(Bnorm) * 1e6
    Bnorm_uT[mask] = np.nan
    Enorm_Vm = np.abs(Enorm).copy()
    Enorm_Vm[mask] = np.nan

    def in_window(arr):
        """``arr`` with every node outside the window dropped — for extremes."""
        return np.where(outside, np.nan, arr)

    # The cable outline, the three cores where they cross this plane (they
    # turn with z and sit on the field's main peaks), and the seabed.
    Omega = 2 * np.pi / p.p_c
    shapes = [{"type": "circle", "cx": 0.0, "cy": 0.0, "r": float(p.r_AC)}]
    shapes += fa.ac_core_shapes(p.R_h, p.r_AC, p.s, Omega, z_val)
    if p.buried:
        shapes.append(fa.seabed_shape(p.burial_depth))
    shapes += sea_surface_shapes(seabed_y, p.water_depth, window)
    mesh_note = f"Mesh of {mesh.n_r} × {mesh.n_theta} points"

    plots: dict = {}
    plots["magnetic_surface"] = polar_surface_plot(
        mesh, Bnorm_uT, f"Magnetic field |B| — {model_title}",
        "x (m)", "y (m)", "|B| (µT)", window, shapes=shapes,
        subtitle=f"{z_label}; {mesh_note}", valid=~outside,
    )
    plots["electric_surface"] = polar_surface_plot(
        mesh, Enorm_Vm, f"Electric field |E| — {model_title}",
        "x (m)", "y (m)", "|E| (V/m)", window, cmap="inferno", shapes=shapes,
        subtitle=f"{z_label}; {mesh_note}", valid=~outside,
    )

    # ── Polarisation ellipse. The headline max_bfield_uT is
    # sqrt(|Br|^2+|Bphi|^2+|Bz|^2) over complex phasors, which is
    # sqrt(a^2+b^2) of the ellipse the field traces — up to 41 % above the true
    # instantaneous peak where the field is circularly polarised.
    b_major, b_minor = fa.polarisation_axes(Br, Bphi, Bz)
    b_major = np.where(mask, np.nan, b_major)
    b_minor = np.where(mask, np.nan, b_minor)
    b_ell = fa.ellipse_summary(in_window(b_major), in_window(b_minor), scale=1e6)

    e_major, e_minor = fa.polarisation_axes(Er, Ephi, Ez)
    e_major = np.where(mask, np.nan, e_major)
    e_minor = np.where(mask, np.nan, e_minor)
    e_ell = fa.ellipse_summary(in_window(e_major), in_window(e_minor))

    mode = (p.field_output or "resultant").lower()
    if mode != "resultant":
        add_component_surfaces(
            plots, mode, mesh, window, Br, Bphi, Bz, b_major, b_minor,
            mask, shapes, z_label, valid=~outside,
        )

    currents = fa.parse_currents_A(p.profile_currents, p.I_AC)
    per_current = [(I, phase_currents(p, I)) for I in currents]

    # ── Radial profiles: both sides, from the cable surface (MATLAB §3) ──
    #
    # The main curve of each plot is the envelope: the largest value a point at
    # that distance sees as the cores turn past it over one lay length. It is
    # the same on both sides. The curves at the one plane ``z_val`` follow it
    # as detail: there a core lies towards one side and the gap between two
    # cores towards the other, so their two sides differ.
    r_prof = np.linspace(p.r_AC, max(p.r_max, p.r_AC * 1.01), PROFILE_SAMPLES)
    b_plane, e_plane = [], []
    own_right_uT = None
    for I, Ik in per_current:
        label = f"One plane, {fa.current_label(I)}"
        x, y, right = _signed_profile(B_fn, r_prof, z_val, Ik, p.r_AC, 1e6)
        b_plane.append({"x": x, "y": y, "label": label, "detail": True})
        if I == p.I_AC:
            own_right_uT = right
        x, y, _ = _signed_profile(E_fn, r_prof, z_val, Ik, p.r_AC, 1.0)
        e_plane.append({"x": x, "y": y, "label": label, "detail": True})
    if own_right_uT is None:
        own_right_uT = np.abs(B_fn(r_prof, np.zeros_like(r_prof), np.full_like(r_prof, z_val), own)[3]) * 1e6

    # One-lay-length envelope for the cable's own current, both sides.
    def _b_norm_right(xs, ys, zs):
        return B_fn(xs, ys, zs, own)[3]

    def _b_norm_left(xs, ys, zs):
        return B_fn(-xs, -ys, zs, own)[3]

    env_right, env_r, env_z = fa.radial_envelope(_b_norm_right, r_prof, p.p_c, z_val)
    env_left, _, _ = fa.radial_envelope(_b_norm_left, r_prof, p.p_c, z_val)
    env_right = env_right * 1e6
    env_left = env_left * 1e6

    def _e_norm_right(xs, ys, zs):
        return E_fn(xs, ys, zs, own)[3]

    def _e_norm_left(xs, ys, zs):
        return E_fn(-xs, -ys, zs, own)[3]

    e_env_right, _, _ = fa.radial_envelope(_e_norm_right, r_prof, p.p_c, z_val)
    e_env_left, _, _ = fa.radial_envelope(_e_norm_left, r_prof, p.p_c, z_val)

    d = r_prof - p.r_AC
    signed_d = (-d[::-1]).tolist() + [None] + d.tolist()

    def _envelope_series(left, right):
        return {
            "x": signed_d,
            "y": left[::-1].tolist() + [None] + right.tolist(),
            "label": "Largest over one lay length",
        }

    envelope_note = (
        f"Largest value at each distance as the cores turn past, over one lay "
        f"length p_c = {p.p_c:.4g} m"
    )
    plane_note = f"Curves at one plane: {z_label}, left: φ = 180°, right: φ = 0°"
    plots["radial_profile"] = multi_line_plot(
        [_envelope_series(env_left, env_right), *b_plane],
        "|B| against distance from the cable",
        "Distance from the surface (m)", "|B| (µT)", dpi=dpi,
        subtitle=f"{envelope_note}; {plane_note}",
        legacy_xy=True,
    )
    plots["radial_profile_e"] = multi_line_plot(
        [_envelope_series(e_env_left, e_env_right), *e_plane],
        "|E| against distance from the cable",
        "Distance from the surface (m)", "|E| (V/m)", dpi=dpi,
        subtitle=f"{envelope_note}; {plane_note}",
        legacy_xy=True,
    )

    # ── Azimuthal profiles (MATLAB §2: on the cable surface by default) ──
    r_az = p.r_AC if p.r_azimuthal is None else float(p.r_azimuthal)
    r_az = max(r_az, p.r_AC)
    at_surface = abs(r_az - p.r_AC) < 1e-12
    theta = np.linspace(0, 2 * np.pi, 361)
    ring = (r_az * np.cos(theta), r_az * np.sin(theta), np.full_like(theta, z_val))
    az_b = [{"r": np.abs(B_fn(*ring, Ik)[3]) * 1e6, "label": fa.current_label(I)} for I, Ik in per_current]
    az_e = [{"r": np.abs(E_fn(*ring, Ik)[3]), "label": fa.current_label(I)} for I, Ik in per_current]
    where = "on the cable surface" if at_surface else f"at r = {r_az:.4g} m"
    az_sub = f"r = {r_az:.4g} m from the cable axis{' (cable surface)' if at_surface else ''}; {z_label}"
    plots["azimuthal_profile"] = polar_multi_plot(theta, az_b, f"|B| around the cable, {where}", "|B| (µT)", subtitle=az_sub)
    plots["azimuthal_profile_e"] = polar_multi_plot(theta, az_e, f"|E| around the cable, {where}", "|E| (V/m)", subtitle=az_sub)

    # ── Along the cable (MATLAB §4): z over one lay length, cable surface, phi = 0 ──
    z_line = np.linspace(0.0, p.p_c, PROFILE_SAMPLES)
    on_surface = (np.full_like(z_line, p.r_AC), np.zeros_like(z_line), z_line)
    plots["axial_profile"] = multi_line_plot(
        [{"x": z_line.tolist(), "y": (np.abs(B_fn(*on_surface, Ik)[3]) * 1e6).tolist(), "label": fa.current_label(I)}
         for I, Ik in per_current],
        "|B| along the cable", "z (m)", "|B| (µT)", dpi=dpi,
        subtitle=f"cable surface (r = {p.r_AC:.4g} m), φ = 0°; one lay length",
        legacy_xy=True,
    )
    plots["axial_profile_e"] = multi_line_plot(
        [{"x": z_line.tolist(), "y": np.abs(E_fn(*on_surface, Ik)[3]).tolist(), "label": fa.current_label(I)}
         for I, Ik in per_current],
        "|E| along the cable", "z (m)", "|E| (V/m)", dpi=dpi,
        subtitle=f"cable surface (r = {p.r_AC:.4g} m), φ = 0°; one lay length",
        legacy_xy=True,
    )

    levels = fa.parse_levels_uT(p.levels_uT)
    levels_e = fa.parse_levels_uT(p.levels_uVm, default=())

    def lay_max(fn, radii, scale):
        return lay_length_max(fn, radii, z_val, own, p.r_AC, scale)

    # ── The seabed over one lay length: the largest |B| and |E| each point of
    # the seabed sees as the cable turns, searched past the plotted line.
    half = fa.seabed_half_width(p.burial_depth if p.buried else p.r_AC, (p.x_min, p.x_max))
    near = PROFILE_SAMPLES if p.buried else SEABED_SEARCH_SAMPLES
    sb_line = fa.search_line(half, max(SEARCH_LIMIT, half), near, SEARCH_TAIL)
    shown = np.searchsorted(sb_line, np.linspace(-half, half, PROFILE_SAMPLES)) if p.buried else None
    sb_radii = np.hypot(sb_line, seabed_y)
    sb_lay_b, _ = lay_max(B_rphi, sb_radii, 1e6)
    sb_lay_e = lay_max(E_rphi, sb_radii, 1e6)[0] if (levels_e or p.buried) else None

    def on_seabed(fn):
        return lambda xs: lay_max(fn, np.hypot(xs, seabed_y), 1e6)[0]

    seabed_groups = [fa.line_exposure("B", "|B|", "µT", sb_line, sb_lay_b, levels,
                                      on_seabed(B_rphi))]
    if levels_e:
        seabed_groups.append(fa.line_exposure("E", "|E|", "µV/m", sb_line, sb_lay_e, levels_e,
                                              on_seabed(E_rphi)))

    # ── Along the seabed ──
    seabed: dict = {}
    if p.buried:
        xs = np.linspace(-half, half, PROFILE_SAMPLES)
        line = (xs, np.full_like(xs, p.burial_depth), np.full_like(xs, z_val))
        sb_b = [{"x": xs.tolist(), "y": (np.abs(B_fn(*line, Ik)[3]) * 1e6).tolist(), "label": fa.current_label(I)}
                for I, Ik in per_current]
        sb_e = [{"x": xs.tolist(), "y": np.abs(E_fn(*line, Ik)[3]).tolist(), "label": fa.current_label(I)}
                for I, Ik in per_current]
        sb_b.append({"x": xs.tolist(), "y": _listed(sb_lay_b[shown]),
                     "label": "max over one lay length", "color": ENVELOPE_COLOUR})
        sb_e.append({"x": xs.tolist(), "y": _listed(sb_lay_e[shown] * 1e-6),
                     "label": "max over one lay length", "color": ENVELOPE_COLOUR})
        sb_sub = f"along the seabed, {p.burial_depth:.4g} m above the cable centre; {z_label}"
        plots["seabed_profile"] = multi_line_plot(
            sb_b, "|B| along the seabed", "x (m)", "|B| (µT)", dpi=dpi, subtitle=sb_sub, legacy_xy=True)
        plots["seabed_profile"]["shapes"] = fa.level_lines(levels, "µT")
        plots["seabed_profile_e"] = multi_line_plot(
            sb_e, "|E| along the seabed", "x (m)", "|E| (V/m)", dpi=dpi, subtitle=sb_sub, legacy_xy=True)
        plots["seabed_profile_e"]["shapes"] = fa.level_lines(levels_e, "µV/m", 1e-6)
        own_b = np.abs(B_fn(*line, own)[3]) * 1e6
        own_e = np.abs(E_fn(*line, own)[3])
        seabed = {
            "burial_depth_m": float(p.burial_depth),
            "max_bfield_seabed_uT": float(np.nanmax(own_b)),
            "max_efield_seabed_Vm": float(np.nanmax(own_e)),
        }

    # ── Straight up from the seabed over the cable, to the sea surface (or the
    # profile range), over one lay length.
    surface = p.water_depth
    column_top = float(surface) if surface is not None else float(r_prof[-1]) - seabed_y
    if column_top <= 0:
        column_top = float(r_prof[-1])
    heights = fa.column_heights(column_top, COLUMN_SAMPLES)
    column_radii = np.abs(seabed_y + heights)

    def above_seabed(fn):
        return lambda hs: lay_max(fn, np.abs(seabed_y + hs), 1e6)[0]

    col_b, _ = lay_max(B_rphi, column_radii, 1e6)
    col_e, _ = lay_max(E_rphi, column_radii, 1e6)
    seabed_note = (f"seabed {p.burial_depth:.4g} m above the cable centre" if p.buried
                   else "seabed at the cable's base")
    top_note = (f"sea surface {column_top:.4g} m above the seabed" if surface is not None
                else f"up to {float(r_prof[-1]):.4g} m from the cable axis (r max)")
    col_sub = f"straight up from the seabed over the cable; max over one lay length; {seabed_note}; {top_note}"
    plots["field_above"] = multi_line_plot(
        [{"x": heights.tolist(), "y": _listed(col_b), "label": "max over one lay length",
          "color": ENVELOPE_COLOUR}],
        "|B| above the cable", "Height above the seabed (m)", "|B| (µT)", dpi=dpi, subtitle=col_sub)
    plots["field_above"]["shapes"] = fa.level_lines(levels, "µT")
    plots["field_above_e"] = multi_line_plot(
        [{"x": heights.tolist(), "y": _listed(col_e * 1e-6), "label": "max over one lay length",
          "color": ENVELOPE_COLOUR}],
        "|E| above the cable", "Height above the seabed (m)", "|E| (V/m)", dpi=dpi, subtitle=col_sub)
    plots["field_above_e"]["shapes"] = fa.level_lines(levels_e, "µV/m", 1e-6)

    # ── The furthest each level reaches, in any direction and anywhere along
    # one lay length: the ring maximum at each radius, searched past r_max.
    r_start = np.unique(np.append(r_prof[::REACH_STRIDE], r_prof[-1]))
    r_search = fa.extend_radii(r_start, max(SEARCH_LIMIT, float(r_prof[-1])), SEARCH_TAIL)

    def reach(fn, lvls):
        ring, direction = lay_max(fn, r_search, 1e6)
        return fa.reach_to_levels(r_search, ring, direction, lvls,
                                  lambda radii: lay_max(fn, radii, 1e6)[0])

    distances, directions = reach(B_rphi, levels)
    worst = {
        "worst_distance_to_level_uT": fa.no_shorter_than(
            distances, fa.distance_to_levels(r_prof, own_right_uT, levels)),
        "worst_direction_to_level_uT": directions,
        "worst_search_m": float(r_search[-1]),
    }
    if levels_e:
        distances, directions = reach(E_rphi, levels_e)
        worst["worst_distance_to_level_uVm"] = distances
        worst["worst_direction_to_level_uVm"] = directions

    exposure = {
        **worst,
        "seabed_width_uT": fa.widths_by_level(seabed_groups[0]["rows"]),
        **({"seabed_width_uVm": fa.widths_by_level(seabed_groups[1]["rows"])} if levels_e else {}),
        "seabed_exposure": {
            "seabed_y_m": seabed_y,
            "surface_laid": not p.buried,
            "half_width_m": float(sb_line[-1]),
            "basis": "lay_length",
            "groups": seabed_groups,
        },
        "water_column": {
            "seabed_y_m": seabed_y,
            "height_m": column_top,
            "to_surface": surface is not None,
            "basis": "lay_length",
            "groups": [
                fa.column_exposure("B", "|B|", "µT", heights, col_b, levels, surface,
                                   fn=above_seabed(B_rphi)),
                fa.column_exposure("E", "|E|", "µV/m", heights, col_e, levels_e, surface,
                                   fn=above_seabed(E_rphi)),
            ],
        },
    }
    if surface is not None:
        exposure["water_depth_m"] = float(surface)

    results = {
        "max_bfield_uT": float(np.nanmax(in_window(Bnorm_uT))),
        "min_bfield_uT": float(np.nanmin(in_window(Bnorm_uT))),
        "max_efield_Vm": float(np.nanmax(in_window(Enorm_Vm))),
        "min_efield_Vm": float(np.nanmin(in_window(Enorm_Vm))),
        # |R_s / (R_s + jX_s)|: the magnitude, which is the only part any
        # reported field depends on (it scales all three phases alike).
        "sheath_reduction": float(abs(sheath)),
        "sheath_reduction_phase_deg": float(np.degrees(np.angle(sheath))),
        "harmonics": HARMONICS,
        "mesh_preset": mesh.preset,
        "mesh_nodes": mesh.nodes,
        "mesh_surface_step_m": float(mesh.r[1] - mesh.r[0]),
        "z_pos_m": float(z_val),
        "max_bfield_envelope_uT": float(np.nanmax(np.concatenate([env_left, env_right]))),
        "envelope_r_at_max_m": env_r,
        "envelope_z_at_max_m": env_z,
        # The radial distance the distance-to-level search actually reached,
        # so the UI can say "not reached within 3 m" instead of "within r_max".
        "r_max_m": float(r_prof[-1]),
        "distance_to_level_uT": fa.distance_to_levels(r_prof, own_right_uT, levels),
        "max_b_instantaneous_uT": b_ell["max"],
        "min_b_instantaneous_uT": b_ell["min"],
        "ellipticity": b_ell["ellipticity"],
        "max_e_instantaneous_Vm": e_ell["max"],
        "min_e_instantaneous_Vm": e_ell["min"],
        "e_ellipticity": e_ell["ellipticity"],
        "b_norm_definition": fa.B_NORM_DEFINITION,
        **seabed,
        **exposure,
        **(extra_results or {}),
    }
    return {"status": "success", "plots": plots, "results": results}


def add_component_surfaces(plots, mode, mesh, window, Br, Bphi, Bz,
                           b_major, b_minor, mask, shapes, subtitle, valid=None):
    """Extra B surfaces for `field_output` 'components' or 'ellipse'.

    The solver works in cylindrical components; users reading a cross-section
    want cartesian ones, so Br/Bphi are rotated by the local phi.
    """
    if mode == "ellipse":
        plots["b_major_surface"] = polar_surface_plot(
            mesh, np.asarray(b_major) * 1e6,
            "Polarisation semi-major axis |B|", "x (m)", "y (m)",
            "a (µT)", window, shapes=shapes, subtitle=subtitle, valid=valid)
        plots["b_minor_surface"] = polar_surface_plot(
            mesh, np.asarray(b_minor) * 1e6,
            "Polarisation semi-minor axis |B|", "x (m)", "y (m)",
            "b (µT)", window, cmap="magma", shapes=shapes, subtitle=subtitle, valid=valid)
        return

    phi = mesh.theta[:, None]
    cos_phi = np.cos(phi)
    sin_phi = np.sin(phi)
    Bx = Br * cos_phi - Bphi * sin_phi
    By = Br * sin_phi + Bphi * cos_phi
    for key, arr, title in (
        ("bx_surface", Bx, "|Bx| — Cartesian component"),
        ("by_surface", By, "|By| — Cartesian component"),
        ("bz_surface", Bz, "|Bz| — axial component"),
    ):
        data = np.abs(arr) * 1e6 * np.ones_like(mask, dtype=float)
        plots[key] = polar_surface_plot(
            mesh, np.where(mask, np.nan, data),
            title, "x (m)", "y (m)", "|B| (µT)", window,
            shapes=shapes, subtitle=subtitle, valid=valid)


def line_values(p: HvacBaseParams, B_fn: FieldFn, E_fn: FieldFn, xs, ys) -> list[dict]:
    """Field at arbitrary points of the cross-section plane, computed exactly.

    For "extract along a line": the same solver as the maps, at each point,
    not an interpolation of the map. Points inside the cable come back null
    (the model does not compute the field inside the conductor bundle).
    Returns columns ``{key, label, unit, values}``.
    """
    xs = np.asarray(xs, dtype=float)
    ys = np.asarray(ys, dtype=float)
    z_val = (p.p_c / 2) if p.z_pos is None else float(p.z_pos)
    own = phase_currents(p, p.I_AC)
    Br, Bphi, Bz, Bnorm = B_fn(xs, ys, np.full_like(xs, z_val), own)
    _, _, _, Enorm = E_fn(xs, ys, np.full_like(xs, z_val), own)
    phi = np.arctan2(ys, xs)
    Bx = Br * np.cos(phi) - Bphi * np.sin(phi)
    By = Br * np.sin(phi) + Bphi * np.cos(phi)
    b_major, _ = fa.polarisation_axes(Br, Bphi, Bz)
    inside = np.hypot(xs, ys) < p.r_AC

    def col(key, label, unit, arr, scale=1.0):
        values = np.where(inside, np.nan, np.abs(np.asarray(arr)) * scale)
        return {"key": key, "label": label, "unit": unit,
                "values": [None if not np.isfinite(v) else float(v) for v in values]}

    return [
        col("B", "|B|", "µT", Bnorm, 1e6),
        col("B_peak", "Max instantaneous |B|", "µT", b_major, 1e6),
        col("Bx", "|Bx|", "µT", Bx, 1e6),
        col("By", "|By|", "µT", By, 1e6),
        col("Bz", "|Bz|", "µT", Bz, 1e6),
        col("E", "|E|", "V/m", Enorm),
    ]
