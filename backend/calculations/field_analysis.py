"""
Derived quantities computed from the field solutions.

Nothing here is part of the MATLAB port — these are post-processing steps on
top of the ported solvers, kept in one place so the HVAC and DC calculators
cannot drift apart.

Among them:

* ``parse_levels_uT`` / ``distance_to_levels`` — the distance at which the
  field first falls below a quoted threshold.
* ``polarisation_axes`` — the semi-axes of the polarisation ellipse traced by
  a set of complex phasor components over one cycle.
* ``dc_conductors`` — the conductor layout of a DC bipole with a settable
  pole spacing and an optional second circuit.
* ``ring_max`` / ``line_widths`` / ``last_at_or_above`` — exposure: the
  largest value round the cable, how wide a stretch of seabed is at or above
  a level, and how high above the seabed a level is still met.
* ``direction_change`` / ``compass_deviation`` / ``scalar_anomaly`` — what the
  cable's field does to the Earth's: its direction, a compass's bearing and the
  total-field intensity a magnetometer reads.
"""

from __future__ import annotations

import math
import re
from collections.abc import Iterable, Sequence

import numpy as np

# ── Distance to a field level ───────────────────────────────────────────────

#: Used when the caller leaves ``levels_uT`` unset. These are the three
#: decades environmental impact assessments quote most often. Pass an empty
#: string to opt out entirely.
DEFAULT_LEVELS_UT = (1.0, 10.0, 100.0)

#: Hard cap: more than this is a mis-typed field, not a request.
MAX_LEVELS = 8

_SPLIT = re.compile(r"[,;\s]+")


def parse_levels_uT(raw, default: Iterable = DEFAULT_LEVELS_UT) -> list[float]:
    """Normalise a ``levels_uT`` option into a sorted list of positive floats.

    Accepts ``None`` (the ``default`` list), a string such as ``"1, 10, 100"``,
    or any iterable of numbers or numeric strings. Blanks and unparseable
    entries are ignored rather than raising, because this option is typed by
    hand into a form. Non-positive and non-finite levels are dropped (the
    distance to "0 uT" is not a meaningful number), duplicates are collapsed,
    and the result is capped at ``MAX_LEVELS`` smallest-first. The other level
    lists (|E| in µV/m, the scalar anomaly in nT) are parsed the same way with
    their own ``default``.
    """
    if raw is None:
        values: Iterable = default
    elif isinstance(raw, str):
        text = raw.strip()
        if not text:
            return []
        values = [part for part in _SPLIT.split(text) if part]
    elif isinstance(raw, (int, float)):
        values = [raw]
    else:
        try:
            values = list(raw)
        except TypeError:
            return []

    out: list[float] = []
    for item in values:
        try:
            level = float(item)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(level) or level <= 0.0:
            continue
        if level not in out:
            out.append(level)
    out.sort()
    return out[:MAX_LEVELS]


def level_key(level: float) -> str:
    """The JSON key a level is reported under: ``1.0``, ``10.0``, ``0.5``."""
    return str(float(level))


def distance_to_levels(r, values, levels: Sequence[float]) -> dict[str, float | None]:
    """Radial distance at which a profile first falls below each level.

    ``r`` is an ascending array of radii in metres and ``values`` the field
    magnitude sampled at those radii, in the same unit as ``levels``. The
    crossing is linearly interpolated between the last sample at or above the
    level and the first sample below it.

    Two edge cases are reported honestly rather than papered over:

    * the field is already below the level at the innermost sample — the
      answer is that innermost radius, which is the cable surface;
    * the field is still at or above the level at the outermost sample — the
      level is never reached inside the sampled range, so the value is
      ``None`` (JSON ``null``) rather than a number off the end of the data.
    """
    if not levels:
        return {}

    r_arr = np.asarray(r, dtype=float)
    v_arr = np.asarray(values, dtype=float)
    ok = np.isfinite(r_arr) & np.isfinite(v_arr)
    r_arr = r_arr[ok]
    v_arr = v_arr[ok]

    out: dict[str, float | None] = {}
    if r_arr.size == 0:
        return {level_key(level): None for level in levels}

    for level in levels:
        key = level_key(level)
        above = v_arr >= level
        if not above.any():
            out[key] = float(r_arr[0])
            continue
        last = int(np.flatnonzero(above)[-1])
        if last >= v_arr.size - 1:
            out[key] = None
            continue
        v0, v1 = float(v_arr[last]), float(v_arr[last + 1])
        r0, r1 = float(r_arr[last]), float(r_arr[last + 1])
        if v0 == v1:
            out[key] = r1
        else:
            out[key] = r0 + (r1 - r0) * (v0 - level) / (v0 - v1)
    return out


# ── Polarisation ellipse ────────────────────────────────────────────────────

def polarisation_axes(*components):
    """Semi-major and semi-minor axes of the polarisation ellipse.

    A set of complex phasor components describes a vector that, over one
    cycle, traces an ellipse. Its semi-axes are

        a^2 = (|B|^2 + |B . B|) / 2
        b^2 = (|B|^2 - |B . B|) / 2

    where ``|B|^2`` is the conjugated sum ``sum |B_i|^2`` and ``B . B`` is the
    *unconjugated* complex dot product ``sum B_i^2``.

    ``a`` is the true instantaneous peak of the resultant. The headline
    ``max_bfield_uT`` reported by the calculators is ``sqrt(|B|^2)``, i.e.
    ``sqrt(a^2 + b^2)``, which for a circularly polarised point (a == b)
    overstates the instantaneous peak by a factor sqrt(2) — about 41 %.

    Returns ``(a, b)`` as real arrays in the same unit as the inputs. ``b^2``
    is clipped at zero: it is non-negative analytically, but the difference of
    two nearly equal large floats can land a few ulps below it for a linearly
    polarised point.
    """
    norm_sq = None
    dot = None
    for comp in components:
        arr = np.asarray(comp)
        term_norm = np.abs(arr) ** 2
        term_dot = arr ** 2
        norm_sq = term_norm if norm_sq is None else norm_sq + term_norm
        dot = term_dot if dot is None else dot + term_dot

    if norm_sq is None:
        raise ValueError("polarisation_axes needs at least one component")

    dot_mag = np.abs(dot)
    a_sq = np.clip((norm_sq + dot_mag) / 2.0, 0.0, None)
    b_sq = np.clip((norm_sq - dot_mag) / 2.0, 0.0, None)
    return np.sqrt(a_sq), np.sqrt(b_sq)


def ellipse_summary(a, b, scale: float = 1.0) -> dict:
    """Headline scalars for a polarisation-ellipse pair.

    ``scale`` converts to the reporting unit (1e6 for tesla to microtesla).
    The ellipticity is ``b / a`` *at the point where a is largest*, not the
    maximum ellipticity anywhere, so it describes the polarisation state of
    the worst-case point the max refers to. 0 is linear, 1 is circular.
    """
    a_arr = np.atleast_1d(np.asarray(a, dtype=float))
    b_arr = np.atleast_1d(np.asarray(b, dtype=float))
    finite = np.isfinite(a_arr)
    if not finite.any():
        return {"max": float("nan"), "min": float("nan"), "ellipticity": float("nan")}

    # argmax over the finite entries only: the masked interior of the cable is
    # NaN, and np.argmax would otherwise return the first NaN it met.
    idx = np.unravel_index(
        int(np.argmax(np.where(finite, a_arr, -np.inf))), a_arr.shape
    )
    peak = float(a_arr[idx])
    minor = float(b_arr[idx])
    return {
        "max": peak * scale,
        "min": float(np.nanmin(a_arr)) * scale,
        "ellipticity": (minor / peak) if peak > 0 else 0.0,
    }


#: The string stored under ``results["b_norm_definition"]`` so the UI can say
#: what the headline number actually is without hard-coding the sentence.
B_NORM_DEFINITION = (
    "phasor RMS-like norm sqrt(|Br|^2+|Bphi|^2+|Bz|^2); "
    "see max_b_instantaneous_uT for the true instantaneous peak"
)


# ── DC conductor layout ─────────────────────────────────────────────────────

def dc_conductors(
    r_DC: float,
    pole_spacing: float | None = None,
    circuit_separation: float = 0.0,
    circuit_polarity: str = "opposite",
) -> list[tuple[float, float, float]]:
    """Conductor positions and current signs for a DC bipole layout.

    Returns ``[(x, y, sign), ...]`` in metres, where ``sign`` multiplies the
    conductor current.

    * ``pole_spacing`` is the centre-to-centre distance between the two poles
      of one circuit. ``None`` means ``2 * r_DC``: the MATLAB layout of two
      touching conductors at ``(-r_DC, 0)`` and ``(+r_DC, 0)`` exactly —
      ``2 * r_DC / 2`` is ``r_DC`` bit-for-bit in IEEE-754, so stored files
      without a spacing give identical results.
    * ``circuit_separation`` of 0 (the default) means a single circuit. A
      positive value places two circuits symmetrically
      about the origin, ``circuit_separation`` apart centre to centre.
    * ``circuit_polarity`` describes the second circuit relative to the first:
      ``"opposite"`` (the default) mirrors the pole order, so the two positive
      poles face away from each other; ``"same"`` repeats the same order.
    """
    half = (2.0 * float(r_DC) if pole_spacing is None else float(pole_spacing)) / 2.0
    sep = float(circuit_separation or 0.0)

    if sep <= 0.0:
        centres = [0.0]
        flips = [1.0]
    else:
        centres = [-sep / 2.0, sep / 2.0]
        flips = [1.0, -1.0 if str(circuit_polarity).lower() != "same" else 1.0]

    out: list[tuple[float, float, float]] = []
    for centre, flip in zip(centres, flips, strict=False):
        out.append((centre - half, 0.0, flip))
        out.append((centre + half, 0.0, -flip))
    return out


def dc_line_field(X, Y, conductors, k):
    """Field of a set of parallel infinite line currents, in the x/y plane.

    ``k`` is ``mu0 * I / (2 * pi)``; each conductor carries ``sign * I``.
    Returns ``(Bx, By, rho_list)`` where ``rho_list`` holds each conductor's
    distance array, for the caller to build the inside-the-conductor mask.

    The two bracket sums are accumulated *before* the single multiplication by
    ``k``, and each distance is formed as ``sqrt(dx^2 + dy^2)`` and then
    squared again, exactly as the two-conductor port expressions do.
    Both details matter: ``k*(A - B)`` is not bit-identical to ``k*A - k*B``,
    and ``sqrt(v)**2`` is not bit-identical to ``v``. Keeping them makes the
    generalised code reproduce the two-conductor results byte for byte.
    """
    acc_x = None
    acc_y = None
    rho_list = []
    for x0, y0, sign in conductors:
        dx = X - x0
        dy = Y - y0
        rho = np.sqrt(dx ** 2 + dy ** 2)
        rho_list.append(rho)
        term_x = -dy / rho ** 2
        term_y = dx / rho ** 2
        if sign < 0:
            term_x = -term_x
            term_y = -term_y
        acc_x = term_x if acc_x is None else acc_x + term_x
        acc_y = term_y if acc_y is None else acc_y + term_y

    return k * acc_x, k * acc_y, rho_list


def dc_conductor_shapes(conductors, r_DC: float) -> list[dict]:
    """Circle descriptors drawn over the DC cross-section plots."""
    return [
        {"type": "circle", "cx": float(x0), "cy": float(y0), "r": float(r_DC * 0.5)}
        for x0, y0, _ in conductors
    ]


def dc_outer_extent(conductors, r_DC: float) -> float:
    """Radius that encloses every conductor centre, at least ``r_DC``."""
    if not conductors:
        return float(r_DC)
    furthest = max(math.hypot(x0, y0) for x0, y0, _ in conductors)
    return max(float(r_DC), float(furthest))


# ── Envelope over one lay length ────────────────────────────────────────────

#: Number of z positions sampled across one lay length for the radial
#: envelope. 24 resolves the 3-fold symmetry of the helix bundle and its
#: harmonics comfortably while costing only ``24 x len(r)`` evaluations —
#: nothing like a second grid pass.
ENVELOPE_SAMPLES = 24


def radial_envelope(b_norm, r_prof, p_c, z0, samples: int = ENVELOPE_SAMPLES):
    """Worst-case |B| along a radial line, over one whole lay length.

    A cross-section at a single z is a slice through a helix: rotate to
    another z within the lay length ``p_c`` and the same radius sees a
    different field. ``b_norm(x, y, z)`` is called once with every
    ``(r, z)`` pair flattened into one array, so the cost is a single solver
    call, not ``samples`` of them.

    Returns ``(envelope, r_at_max, z_at_max)``: the per-radius maximum, and
    the radius and axial position where that maximum is largest.
    """
    r_arr = np.asarray(r_prof, dtype=float)
    z_grid = float(z0) + np.linspace(0.0, float(p_c), int(samples), endpoint=False)

    R, Z = np.meshgrid(r_arr, z_grid)
    flat_r = R.ravel()
    values = np.abs(
        np.asarray(b_norm(flat_r, np.zeros_like(flat_r), Z.ravel()))
    ).reshape(R.shape)

    envelope = np.nanmax(values, axis=0)
    which_z = np.nanargmax(values, axis=0)
    peak = int(np.nanargmax(envelope))
    return envelope, float(r_arr[peak]), float(z_grid[which_z[peak]])


# ── Profile currents, burial, field-to-cable angle ─────────────────────────

#: More curves than this on one profile stop being readable.
MAX_PROFILE_CURRENTS = 6


def parse_currents_A(raw, default: float) -> list[float]:
    """Currents (A) to draw one profile curve each for.

    ``main_code_field_plots.m`` draws its line plots for a list of currents
    (``I_AC_list = [600, 800, 1000]``, ``I_DC_list = [1000, 1500, 2000]``).
    ``None`` or a blank string means just the file's own current. Accepts the
    same comma/semicolon/space list ``parse_levels_uT`` does; non-finite and
    zero entries are dropped, duplicates collapsed, order kept, capped at
    ``MAX_PROFILE_CURRENTS``.
    """
    if raw is None:
        return [float(default)]
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return [float(default)]
        values: Iterable = [part for part in _SPLIT.split(text) if part]
    elif isinstance(raw, (int, float)):
        values = [raw]
    else:
        try:
            values = list(raw)
        except TypeError:
            return [float(default)]

    out: list[float] = []
    for item in values:
        try:
            current = float(item)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(current) or current == 0.0:
            continue
        if current not in out:
            out.append(current)
    return out[:MAX_PROFILE_CURRENTS] or [float(default)]


def current_label(current: float) -> str:
    """Legend label for a profile curve: ``1000 A``, ``1134.8 A``."""
    return f"{current:g} A"


def seabed_shape(depth: float) -> dict:
    """The seabed line drawn over a cross-section map.

    The cable axis is the origin and +y points up (in the DC frame
    ``y_hat_cable`` is ``-Z`` of north-east-down for a level cable), so with
    the burial depth measured from the seabed down to the cable centre the
    seabed is the horizontal line ``y = +depth``.
    """
    return {"type": "hline", "y": float(depth), "label": "Seabed"}


def seabed_half_width(depth: float, window: Sequence[float]) -> float:
    """Half-width of the along-seabed profile: the map window, and at least
    three burial depths either side so the fall-off is visible."""
    reach = max(abs(float(v)) for v in window) if window else 1.0
    return max(reach, 3.0 * float(depth), 1.0)


def field_cable_geometry(B_north: float, B_east: float, B_down: float,
                         cable_angle_deg: float, cable_slope_deg: float) -> dict:
    """Directions of the Earth's field and of the cable, and the angles between them.

    Inputs follow ``main_code_field_plots.m``: field components north, east
    and down (any unit), cable angle from true north towards east and cable
    slope, both in degrees; a positive slope tilts the cable axis up along its
    heading (``z_hat_cable`` has a down component of ``-sin(slope)``).
    Returned angles are degrees.

    * ``declination_deg`` — bearing of the horizontal field, from true north
      towards east (atan2 of east over north).
    * ``inclination_deg`` — dip of the field below the horizontal.
    * ``horizontal_angle_deg`` — bearing of the horizontal field relative to
      the cable heading, wrapped to (-180, 180].
    * ``acute_horizontal_angle_deg`` — the same folded to 0-90 deg, the angle
      between the two *lines* (a cable has no preferred direction for this).
    * ``angle_3d_deg`` — angle between the full field vector and the cable
      axis, 0-180 deg; 90 means the field crosses the cable at right angles.
    * ``parallel_nT`` / ``perpendicular_horizontal_nT`` / ``vertical_nT`` —
      the field resolved in the cable frame of the MATLAB (``z_hat_cable``,
      ``x_hat_cable`` and down = ``-y_hat_cable``, since ``y_hat_cable`` points
      up for a level cable), in the input unit; vertical is positive down,
      like the WMM's Z.
    """
    ca = math.radians(cable_angle_deg)
    cs = math.radians(cable_slope_deg)
    x_hat = (-math.sin(ca), math.cos(ca), 0.0)
    y_hat = (-math.cos(ca) * math.sin(cs), -math.sin(ca) * math.sin(cs), -math.cos(cs))
    z_hat = (math.cos(ca) * math.cos(cs), math.sin(ca) * math.cos(cs), -math.sin(cs))
    B = (B_north, B_east, B_down)

    def dot(u, v):
        return u[0] * v[0] + u[1] * v[1] + u[2] * v[2]

    magnitude = math.sqrt(dot(B, B))
    horizontal = math.hypot(B_north, B_east)
    declination = math.degrees(math.atan2(B_east, B_north))
    inclination = math.degrees(math.atan2(B_down, horizontal))
    relative = (declination - cable_angle_deg + 180.0) % 360.0 - 180.0
    if relative == -180.0:
        relative = 180.0
    acute = abs(relative)
    if acute > 90.0:
        acute = 180.0 - acute

    along = dot(z_hat, B)
    angle_3d = (
        math.degrees(math.acos(max(-1.0, min(1.0, along / magnitude))))
        if magnitude > 0 else None
    )
    return {
        "cable_heading_deg": float(cable_angle_deg),
        "cable_slope_deg": float(cable_slope_deg),
        "declination_deg": declination,
        "inclination_deg": inclination,
        "horizontal_angle_deg": relative,
        "acute_horizontal_angle_deg": acute,
        "angle_3d_deg": angle_3d,
        "field_total_nT": magnitude,
        "field_horizontal_nT": horizontal,
        "parallel_nT": along,
        "perpendicular_horizontal_nT": dot(x_hat, B),
        "vertical_nT": -dot(y_hat, B),
    }


# ── DC cable configurations ────────────────────────────────────────────────

#: Cable configurations the DC calculators model.
DC_CONFIGS = ("bipole", "monopole", "monopole_return")

#: Default radius of a monopole's return cable when none is given (m): half
#: the main cable, i.e. a smaller return cable.
DEFAULT_RETURN_RADIUS_FRACTION = 0.5


def dc_layout(
    config: str,
    r_DC: float,
    pole_spacing: float | None = None,
    circuit_separation: float = 0.0,
    circuit_polarity: str = "opposite",
    return_radius: float | None = None,
    return_spacing: float | None = None,
) -> list[tuple[float, float, float, float]]:
    """Conductors as ``[(x, y, sign, radius), ...]`` for one DC configuration.

    * ``bipole`` — ``dc_conductors`` (MATLAB lines 770-775 at the defaults:
      two touching cables at ``x = ±r_DC``, +I on the left), every pole of
      radius ``r_DC``.
    * ``monopole`` — one cable at the origin carrying +I, the return path
      being the sea or an electrode (MATLAB lines 972-976).
    * ``monopole_return`` — the main cable (radius ``r_DC``, +I) and a
      separate, usually smaller, return cable (``return_radius``, -I), side by
      side and symmetric about the origin, ``return_spacing`` apart centre to
      centre. Null spacing means touching (``r_DC + return_radius``), as the
      MATLAB bipole touches.
    """
    kind = (config or "bipole").lower()
    r_DC = float(r_DC)
    if kind == "monopole":
        return [(0.0, 0.0, 1.0, r_DC)]
    if kind == "monopole_return":
        r_ret = (
            r_DC * DEFAULT_RETURN_RADIUS_FRACTION
            if return_radius is None else float(return_radius)
        )
        spacing = (r_DC + r_ret) if return_spacing is None else float(return_spacing)
        return [(-spacing / 2.0, 0.0, 1.0, r_DC), (spacing / 2.0, 0.0, -1.0, r_ret)]
    return [
        (x0, y0, sign, r_DC)
        for x0, y0, sign in dc_conductors(r_DC, pole_spacing, circuit_separation, circuit_polarity)
    ]


def dc_layout_mask(X, Y, layout) -> np.ndarray:
    """True inside any conductor."""
    inside = np.zeros(np.shape(X), dtype=bool)
    for x0, y0, _sign, radius in layout:
        inside |= np.hypot(np.asarray(X) - x0, np.asarray(Y) - y0) < radius
    return inside


def dc_surface_peak(layout, k: float, window=None, samples: int = 7200) -> float:
    """Largest |B| (T) of the conductor group's own field outside the conductors.

    In 2-D the field of line currents is the gradient of a harmonic potential,
    so |B| has no interior maximum: over the region outside the conductors it
    peaks on a conductor surface. Evaluating each surface circle densely gives
    the peak exactly, whatever mesh the map used (a polar mesh centred on the
    group samples an off-centre surface only at its angular step). Points
    inside another conductor, or outside ``window`` when given, are skipped.
    """
    conductors = [c[:3] for c in layout]
    phi = np.linspace(0.0, 2 * np.pi, samples, endpoint=False)
    best = 0.0
    for i, (x0, y0, _sign, radius) in enumerate(layout):
        rr = radius * (1 + 1e-9)
        X = x0 + rr * np.cos(phi)
        Y = y0 + rr * np.sin(phi)
        # Tolerant test against the *other* conductors, so the point where two
        # touching cables meet (on both surfaces) is kept.
        keep = np.ones(phi.shape, dtype=bool)
        for j, (xj, yj, _s, rj) in enumerate(layout):
            if j != i:
                keep &= np.hypot(X - xj, Y - yj) >= rj * (1 - 1e-6)
        if window is not None:
            x_min, x_max, y_min, y_max = window
            keep &= (X >= x_min) & (X <= x_max) & (Y >= y_min) & (Y <= y_max)
        if not keep.any():
            continue
        bx, by, _ = dc_line_field(X[keep], Y[keep], conductors, k)
        best = max(best, float(np.max(np.hypot(bx, by))))
    return best


def dc_layout_shapes(layout) -> list[dict]:
    """One circle per conductor at its true radius, so a smaller return cable
    is drawn smaller."""
    return [
        {"type": "circle", "cx": float(x0), "cy": float(y0), "r": float(radius)}
        for x0, y0, _sign, radius in layout
    ]


def dc_layout_edges(layout) -> tuple[float, float]:
    """x of the left-most and right-most conductor surfaces along y = 0."""
    left = min(x0 - radius for x0, _y0, _s, radius in layout)
    right = max(x0 + radius for x0, _y0, _s, radius in layout)
    return float(left), float(right)


# ── AC cores where the field says they are ─────────────────────────────────

#: Phase labels for the three cores, in the order of phi0 = 0, 2pi/3, 4pi/3.
CORE_LABELS = ("L1", "L2", "L3")


def ac_core_shapes(R_h: float, r_AC: float, s: float, Omega: float, z: float,
                   phi0=(0.0, 2 * math.pi / 3, 4 * math.pi / 3)) -> list[dict]:
    """The three cores of an AC cable as drawn over a cross-section at plane z.

    Every term of the field carries ``n (phi0_k - phi + Omega z)``, so core
    ``k`` crosses the plane at ``phi = phi0_k + Omega z`` on the helix radius
    ``R_h`` — which is where the field's main peaks sit (checked numerically
    against |B| on a ring just outside the helix: the peaks follow these
    angles at every z). The MATLAB's fixed dots match this only at
    ``z = p_c/2``. The drawn core radius is not a model input: it is the
    largest that fits — half the conductor spacing, within the helix
    triangle and inside the cable.
    """
    radius = min(s / 2.0, R_h * math.sqrt(3) / 2.0 * 0.98, (r_AC - R_h) * 0.95)
    radius = max(radius, R_h * 0.1)
    out = []
    for label, p0 in zip(CORE_LABELS, phi0, strict=True):
        angle = p0 + Omega * z
        out.append({
            "type": "core",
            "cx": float(R_h * math.cos(angle)),
            "cy": float(R_h * math.sin(angle)),
            "r": float(radius),
            "label": label,
        })
    return out


# ── Exposure around, along and above a cable ───────────────────────────────

#: Spokes per turn when a ring about the cable is searched for its largest
#: value (``ring_max``).
RING_SPOKES = 72

#: Angles of the second, local search round the best spoke: one spoke either
#: side of it.
RING_REFINE = 9

#: Relative difference within which two spokes count as equal maxima.
RING_TIE = 1e-9


def ring_max(values, radii, spokes: int = RING_SPOKES):
    """The largest value on each ring about the axis, and the direction of it.

    ``values(r, phi)`` evaluates the quantity for broadcastable ``r`` and
    ``phi`` (radians from +x, counter-clockwise), NaN where it has no value
    (inside a conductor). Every ring is sampled on ``spokes`` angles, searched
    again on ``RING_REFINE`` angles spanning one spoke either side of its best,
    and once more at the vertex of the parabola through the best three of
    those. The value returned is one the quantity takes, at the angle returned
    — never an interpolation — and it is at least every sampled value,
    including the one at ``phi = 0``.

    Returns ``(peak, phi)``, one per radius; NaN for a ring with no value.
    """
    r = np.asarray(radii, dtype=float).ravel()
    cols = np.arange(r.size)
    rr = r[None, :]

    def sample(phi):
        out = np.asarray(values(rr, phi), dtype=float)
        out = np.broadcast_to(out, np.broadcast(rr, phi).shape)
        return np.where(np.isfinite(out), out, -np.inf)

    phi = np.linspace(0.0, 2 * np.pi, int(spokes), endpoint=False)[:, None]
    coarse = sample(phi)
    # A symmetric field (three balanced cores) has equal maxima a third of a
    # turn apart, which rounding alone tells apart. Ties within RING_TIE are
    # settled towards the smallest angle, so the direction reported does not
    # depend on the platform's floating point.
    top_value = np.max(coarse, axis=0)
    tied = coarse >= top_value - RING_TIE * np.abs(top_value)
    best = np.argmax(tied, axis=0)
    angle = phi[best, 0]

    step = 2 * np.pi / int(spokes)
    offsets = np.linspace(-step, step, RING_REFINE)[:, None]
    local_phi = np.mod(angle[None, :] + offsets, 2 * np.pi)
    local = sample(local_phi)
    top = np.argmax(local, axis=0)
    k = np.clip(top, 1, RING_REFINE - 2)
    y0, y1, y2 = local[k - 1, cols], local[k, cols], local[k + 1, cols]
    with np.errstate(invalid="ignore", divide="ignore"):
        curve = y0 - 2.0 * y1 + y2
        shift = np.where(np.isfinite(curve) & (curve < 0), 0.5 * (y0 - y2) / curve, 0.0)
    shift = np.clip(np.nan_to_num(shift), -1.0, 1.0) * (offsets[1, 0] - offsets[0, 0])
    vertex_phi = np.mod(local_phi[k, cols] + shift, 2 * np.pi)
    vertex = sample(vertex_phi[None, :])[0]

    candidates = np.stack([coarse[best, cols], local[top, cols], vertex])
    angles = np.stack([angle, local_phi[top, cols], vertex_phi])
    pick = np.argmax(candidates, axis=0)
    peak = candidates[pick, cols]
    found = np.isfinite(peak)
    return np.where(found, peak, np.nan), np.where(found, angles[pick, cols], np.nan)


def search_line(half: float, limit: float, near: int, far: int) -> np.ndarray:
    """Positions across a cable for a width search, ascending.

    Every point of ``np.linspace(-half, half, near)`` (so a profile plotted on
    that line can be read from it with ``np.searchsorted``) and the point
    straight over the cable, ``x = 0``, then geometric steps out to ``±limit``,
    ``far`` of them each side: a level that is still reached a long way out is
    found without sampling the whole distance finely.
    """
    parts = [np.linspace(-float(half), float(half), int(near)), [0.0]]
    if limit > half and far >= 1:
        tail = np.geomspace(float(half), float(limit), int(far) + 1)[1:]
        parts += [-tail, tail]
    return np.unique(np.concatenate(parts))


#: Points a crossing's bracket is resampled on when the quantity can be
#: evaluated anywhere along the line (``fn``): the crossing is then
#: interpolated over 1/16 of the original step, which cuts the error of a
#: straight line drawn across a curved fall-off some 250 times.
REFINE_POINTS = 17


def _cross(x0: float, v0: float, x1: float, v1: float, level: float, fn=None) -> float:
    """Where the quantity passes ``level`` between two samples.

    Linear between the two samples; with ``fn`` (the quantity at any points of
    the line) the bracket is resampled first and the crossing interpolated
    between the two resampled points either side of it.
    """
    if fn is not None:
        xs = np.linspace(x0, x1, REFINE_POINTS)
        vs = np.asarray(fn(xs), dtype=float)
        flips = np.flatnonzero((vs >= level) != (v0 >= level))
        if flips.size and flips[0] > 0:
            j = int(flips[0])
            if np.isfinite(vs[j - 1]) and np.isfinite(vs[j]):
                x0, v0, x1, v1 = xs[j - 1], vs[j - 1], xs[j], vs[j]
    if v1 == v0:
        return float(x1)
    return float(x0 + (x1 - x0) * (level - v0) / (v1 - v0))


def _finite_sorted(xs, values):
    x = np.asarray(xs, dtype=float).ravel()
    v = np.asarray(values, dtype=float).ravel()
    ok = np.isfinite(x) & np.isfinite(v)
    order = np.argsort(x[ok], kind="stable")
    return x[ok][order], v[ok][order]


def line_widths(xs, values, levels: Sequence[float], fn=None) -> list[dict]:
    """How much of a line a quantity is at or above each level on.

    ``xs`` are positions along the line (m) and ``values`` the quantity there;
    samples without a value (inside a conductor) are left out, so the line is
    taken as continuous across them. Every crossing is interpolated between
    the samples either side of it, after resampling that step when ``fn``
    (the quantity at any positions) is given. One row per level:

    * ``width_m`` — the total length at or above the level (0 when it is not
      reached; null when it is still reached at an end of the line);
    * ``left_m`` / ``right_m`` — the outermost crossings (null on a side where
      the level is still reached at the end of the line, or not at all);
    * ``state`` — ``"below"`` (not reached), ``"crossed"``, or ``"beyond"``
      (still reached at an end of the line).
    """
    x, v = _finite_sorted(xs, values)
    rows: list[dict] = []
    for level in levels:
        row = {"level": float(level), "width_m": 0.0, "left_m": None, "right_m": None,
               "state": "below"}
        above = v >= level
        if not above.any():
            rows.append(row)
            continue
        edges = np.diff(np.concatenate([[0], above.astype(np.int8), [0]]))
        starts = np.flatnonzero(edges == 1)
        ends = np.flatnonzero(edges == -1) - 1
        width = 0.0
        unbounded = False
        lefts: list[float | None] = []
        rights: list[float | None] = []
        for s, e in zip(starts, ends, strict=True):
            left = None if s == 0 else _cross(x[s - 1], v[s - 1], x[s], v[s], level, fn)
            right = None if e == x.size - 1 else _cross(x[e], v[e], x[e + 1], v[e + 1], level, fn)
            if left is None or right is None:
                unbounded = True
            else:
                width += right - left
            lefts.append(left)
            rights.append(right)
        row.update({
            "width_m": None if unbounded else float(width),
            "left_m": lefts[0],
            "right_m": rights[-1],
            "state": "beyond" if unbounded else "crossed",
        })
        rows.append(row)
    return rows


def line_peak(xs, values) -> tuple[float | None, float | None]:
    """``(largest value, where)`` along a line; ``(None, None)`` without a value."""
    x, v = _finite_sorted(xs, values)
    if v.size == 0:
        return None, None
    i = int(np.argmax(v))
    return float(v[i]), float(x[i])


def last_at_or_above(xs, values, levels: Sequence[float], fn=None) -> list[dict]:
    """The furthest position along a line at which a quantity still reaches each level.

    For a line running up from the seabed, the height at which each level is
    last met. One row per level: ``height_m`` interpolated between the last
    sample at or above the level and the next (resampled first with ``fn``,
    as ``line_widths``), with ``state`` ``"crossed"``; or null with
    ``"below"`` (not reached anywhere on the line) or ``"above"`` (still
    reached at its end).
    """
    x, v = _finite_sorted(xs, values)
    rows: list[dict] = []
    for level in levels:
        above = v >= level
        if not above.any():
            rows.append({"level": float(level), "height_m": None, "state": "below"})
            continue
        last = int(np.flatnonzero(above)[-1])
        if last >= v.size - 1:
            rows.append({"level": float(level), "height_m": None, "state": "above"})
            continue
        rows.append({
            "level": float(level),
            "height_m": _cross(x[last], v[last], x[last + 1], v[last + 1], level, fn),
            "state": "crossed",
        })
    return rows


def reach_to_levels(r, peak, phi, levels: Sequence[float], fn=None):
    """How far each level reaches round the cable, and in which direction.

    ``r``, ``peak`` and ``phi`` are ``ring_max`` output over ascending radii.
    The distances follow ``distance_to_levels``: the crossing just past the
    last radius still at or above the level (resampled with ``fn``, the ring
    maximum at any radii, as ``line_widths`` does), the innermost radius when
    the level is reached nowhere, and null when it is still reached at the
    outermost radius. The direction (degrees, 0-360 from +x
    counter-clockwise) is that of the ring maximum at the last radius at or
    above the level: the way the level reaches furthest. Returns
    ``(distances, directions)``, both keyed by ``level_key``.
    """
    r_arr = np.asarray(r, dtype=float)
    v_arr = np.asarray(peak, dtype=float)
    p_arr = np.asarray(phi, dtype=float)
    ok = np.isfinite(r_arr) & np.isfinite(v_arr) & np.isfinite(p_arr)
    r_arr, v_arr, p_arr = r_arr[ok], v_arr[ok], p_arr[ok]
    distances: dict[str, float | None] = {}
    directions: dict[str, float | None] = {}
    for level in levels:
        key = level_key(level)
        if v_arr.size == 0:
            distances[key] = directions[key] = None
            continue
        above = v_arr >= level
        if not above.any():
            distances[key] = float(r_arr[0])
            directions[key] = _bearing(p_arr[0])
            continue
        last = int(np.flatnonzero(above)[-1])
        if last >= v_arr.size - 1:
            distances[key] = directions[key] = None
            continue
        distances[key] = _cross(r_arr[last], v_arr[last], r_arr[last + 1], v_arr[last + 1],
                                level, fn)
        directions[key] = _bearing(p_arr[last])
    return distances, directions


def no_shorter_than(reach: dict, profile: dict) -> dict:
    """``reach`` with each distance raised to at least the one in ``profile``.

    The worst-case reach covers every direction, the profile one of them, so
    the reach is never the shorter of the two. The profile's figure is read
    linearly between its samples, which a convex fall-off overestimates a
    little; where the profile's direction is itself the worst, the resampled
    reach can land that little short of it, and the profile's figure stands.
    """
    out = dict(reach)
    for key, value in profile.items():
        if value is not None and out.get(key) is not None and out[key] < value:
            out[key] = float(value)
    return out


def _bearing(phi: float) -> float:
    """Radians as degrees in [0, 360), to 0.01° (finer than the ring search resolves)."""
    deg = round(float(np.degrees(phi) % 360.0), 2)
    return 0.0 if deg >= 360.0 else deg


# ── The Earth's field round a DC cable ──────────────────────────────────────

def cable_frame(heading_deg, slope_deg):
    """Unit vectors of the cable frame in north-east-down (MATLAB lines 748-757).

    ``x`` is horizontal across the cable (to the right looking along the
    heading), ``y`` up for a level cable and ``z`` along the heading; a
    positive slope tilts ``z`` up. ``heading_deg`` may be an array: each vector
    then has the shape ``heading.shape + (3,)``.
    """
    ca = np.deg2rad(np.asarray(heading_deg, dtype=float))
    cs = np.deg2rad(float(slope_deg))
    zero = np.zeros_like(ca)
    x_hat = np.stack([-np.sin(ca), np.cos(ca), zero], axis=-1)
    y_hat = np.stack([-np.cos(ca) * np.sin(cs), -np.sin(ca) * np.sin(cs), zero - np.cos(cs)], axis=-1)
    z_hat = np.stack([np.cos(ca) * np.cos(cs), np.sin(ca) * np.cos(cs), zero - np.sin(cs)], axis=-1)
    return x_hat, y_hat, z_hat


def direction_change(bx, by, e_x, e_y, e_z, e_norm):
    """Angle (°, 0-180) between the total field and the Earth's field.

    ``bx``, ``by`` are the cable's field and ``e_x``, ``e_y``, ``e_z`` the
    Earth's in the cable frame, ``e_norm`` its magnitude, all in one unit: the
    formula of the DC maps (MATLAB lines 888-890) and of the route profile.
    """
    tx = bx + e_x
    ty = by + e_y
    tz = np.broadcast_to(e_z, np.broadcast(tx, ty).shape)
    total = np.sqrt(tx**2 + ty**2 + tz**2)
    with np.errstate(invalid="ignore", divide="ignore"):
        cos = (tx * e_x + ty * e_y + tz * e_z) / (e_norm * total)
    return np.degrees(np.arccos(np.clip(cos, -1.0, 1.0)))


def compass_deviation(b_ned, x_hat, y_hat, bx, by):
    """Turn (°) of the horizontal field when the cable's field is added; + towards east.

    ``b_ned`` is the Earth's field (north, east, down), ``x_hat`` / ``y_hat``
    the cable frame's vectors (``cable_frame``; arrays of them broadcast) and
    ``bx`` / ``by`` the cable's field in that frame, in the unit of ``b_ned``.
    The total field is taken back to north and east and its bearing compared
    with the Earth's: what a compass sees. The formula of the route profile's
    sea-surface corridor (``cable_3d.section_values``).
    """
    b = np.asarray(b_ned, dtype=float)
    x_hat = np.asarray(x_hat, dtype=float)
    y_hat = np.asarray(y_hat, dtype=float)
    tn = b[0] + bx * x_hat[..., 0] + by * y_hat[..., 0]
    te = b[1] + bx * x_hat[..., 1] + by * y_hat[..., 1]
    return np.degrees(np.arctan2(b[0] * te - b[1] * tn, b[0] * tn + b[1] * te))


def scalar_anomaly(bx, by, e_x, e_y, e_z, e_norm):
    """ΔF = |B_earth + B_cable| − |B_earth|: what a total-field magnetometer reads.

    Signed — negative where the cable's field opposes the Earth's — in the unit
    of the inputs. Formed as ``(2 B_earth·B_cable + |B_cable|²) / (|B_total| +
    |B_earth|)``, which equals the difference exactly but does not lose a small
    anomaly to cancellation between two numbers close to |B_earth|.
    """
    tx = bx + e_x
    ty = by + e_y
    tz = np.broadcast_to(e_z, np.broadcast(tx, ty).shape)
    total = np.sqrt(tx**2 + ty**2 + tz**2)
    return (2.0 * (bx * e_x + by * e_y) + bx**2 + by**2) / (total + e_norm)


def dc_line_field_gradient(X, Y, conductors, k):
    """``(dBx/dx, dBx/dy)`` of ``dc_line_field``, in field units per metre.

    For a line current ``Bx = -k s dy/rho^2`` and ``By = k s dx/rho^2``, so
    ``dBx/dx = 2 k s dx dy/rho^4`` and ``dBx/dy = k s (dy^2 - dx^2)/rho^4``. The
    field outside the conductors is curl- and divergence-free, so the other two
    follow: ``dBy/dx = dBx/dy`` and ``dBy/dy = -dBx/dx``.
    """
    gxx = None
    gxy = None
    for x0, y0, sign in conductors:
        dx = X - x0
        dy = Y - y0
        rho4 = (dx**2 + dy**2) ** 2
        term_xx = 2.0 * dx * dy / rho4
        term_xy = (dy**2 - dx**2) / rho4
        if sign < 0:
            term_xx = -term_xx
            term_xy = -term_xy
        gxx = term_xx if gxx is None else gxx + term_xx
        gxy = term_xy if gxy is None else gxy + term_xy
    return k * gxx, k * gxy


def scalar_anomaly_gradient(bx, by, gxx, gxy, e_x, e_y, e_z):
    """|∇ΔF| in the cross-section plane, from the cable's field and its gradient.

    ``ΔF = |T| - |B_earth|`` with ``T = B_earth + B_cable`` and the Earth's field
    uniform, so ``dΔF/dx = (Tx dBx/dx + Ty dBy/dx) / |T|`` and likewise for y,
    with ``dBy/dx = gxy`` and ``dBy/dy = -gxx`` (``dc_line_field_gradient``).
    The cable is infinitely long, so there is no gradient along it.
    """
    tx = bx + e_x
    ty = by + e_y
    tz = np.broadcast_to(e_z, np.broadcast(tx, ty).shape)
    total = np.sqrt(tx**2 + ty**2 + tz**2)
    d_dx = (tx * gxx + ty * gxy) / total
    d_dy = (tx * gxy - ty * gxx) / total
    return np.hypot(d_dx, d_dy)


def dc_surface_points(layout, window=None, samples: int = 3600):
    """Points just outside every conductor surface, outside the others and in the window.

    A quantity built from the line-current field that peaks on a conductor
    surface (|B| and ΔF do: both are subharmonic away from the conductors)
    is sampled there to find its peak whatever map mesh was used. Returns
    ``(X, Y)``.
    """
    phi = np.linspace(0.0, 2 * np.pi, int(samples), endpoint=False)
    xs: list[np.ndarray] = []
    ys: list[np.ndarray] = []
    for i, (x0, y0, _sign, radius) in enumerate(layout):
        rr = radius * (1 + 1e-9)
        X = x0 + rr * np.cos(phi)
        Y = y0 + rr * np.sin(phi)
        keep = np.ones(phi.shape, dtype=bool)
        for j, (xj, yj, _s, rj) in enumerate(layout):
            if j != i:
                keep &= np.hypot(X - xj, Y - yj) >= rj * (1 - 1e-6)
        if window is not None:
            x_min, x_max, y_min, y_max = window
            keep &= (X >= x_min) & (X <= x_max) & (Y >= y_min) & (Y <= y_max)
        xs.append(X[keep])
        ys.append(Y[keep])
    return np.concatenate(xs), np.concatenate(ys)


# ── Exposure tables ─────────────────────────────────────────────────────────

def extend_radii(radii, limit: float, steps: int) -> np.ndarray:
    """``radii`` followed by ``steps`` geometric steps out to ``limit``."""
    r = np.asarray(radii, dtype=float)
    if not limit > r[-1] or steps < 1:
        return r
    return np.concatenate([r, np.geomspace(r[-1], float(limit), int(steps) + 1)[1:]])


def column_heights(top: float, samples: int) -> np.ndarray:
    """Heights from 0 to ``top`` for a line straight up from the seabed, with 1 m among them."""
    heights = np.linspace(0.0, float(top), int(samples))
    if 0.0 < 1.0 < top:
        heights = np.unique(np.append(heights, 1.0))
    return heights


def value_at(xs, values, x: float | None) -> float | None:
    """The sample at exactly ``x`` along a line, or None (absent, or no value there)."""
    if x is None:
        return None
    hit = np.flatnonzero(np.asarray(xs, dtype=float) == float(x))
    if hit.size == 0:
        return None
    value = float(np.asarray(values, dtype=float)[hit[0]])
    return value if math.isfinite(value) else None


def level_lines(levels: Sequence[float], unit: str, scale: float = 1.0) -> list[dict]:
    """``hline`` shapes at each level, for a profile whose y axis is the quantity.

    ``scale`` converts a level to the axis unit (µV/m levels on a V/m axis);
    each line is labelled with its level in the level's own unit.
    """
    gap = "" if unit == "°" else " "
    return [
        {"type": "hline", "y": float(level) * scale, "label": f"{level:g}{gap}{unit}"}
        for level in levels
    ]


def widths_by_level(rows: list[dict]) -> dict[str, float | None]:
    """``line_widths`` rows as level -> width (m), keyed like ``distance_to_levels``.

    The flat form a batch can chart against its swept parameters.
    """
    return {level_key(row["level"]): row["width_m"] for row in rows}


def line_exposure(key: str, label: str, unit: str, xs, values,
                  levels: Sequence[float], fn=None) -> dict:
    """One quantity along the seabed: its peak, where, and the width at each level."""
    peak, at = line_peak(xs, values)
    return {"key": key, "label": label, "unit": unit, "peak": peak, "peak_x_m": at,
            "rows": line_widths(xs, values, levels, fn)}


def column_exposure(key: str, label: str, unit: str, heights, values,
                    levels: Sequence[float], surface: float | None, readings=None,
                    fn=None) -> dict:
    """One quantity straight up from the seabed.

    The value 1 m above the seabed and at the sea surface (``surface``, the
    water depth, or None without one), and per level the height at which it is
    last met. ``readings`` (default ``values``) are what the two values are
    read from when the levels apply to a magnitude of them, such as |ΔF|.
    """
    shown = values if readings is None else readings
    return {"key": key, "label": label, "unit": unit,
            "at_1m": value_at(heights, shown, 1.0),
            "at_surface": value_at(heights, shown, surface),
            "rows": last_at_or_above(heights, values, levels, fn)}
