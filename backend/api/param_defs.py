"""
Backend mirror of ``frontend/src/lib/shared-param-defs.ts`` plus the physical
constraints the forms cannot express.

Two jobs:

1. **Labels, units and defaults** for every cable parameter, so backend error
   messages name the same thing the form does ("Conductor Spacing", not "s").
2. **Physical-range validation.** The calculators are numeric ports; a lay
   length of 0 or a negative radius does not raise, it quietly produces a
   grid of NaN and the user sees an empty plot. ``check_value`` turns that into
   "Conductor Spacing must be greater than 0".

The two halves of the parameter table (here and in the TS file) are kept in
step by ``backend/tests/test_runs_param_defs.py``, which parses the TS source
and compares key / label / unit / default.

Geometry *inequalities* (e.g. the helix must fit inside the cable) are not
hard failures: the MATLAB port has never enforced them, some legitimate
sensitivity sweeps cross them, and nobody has confirmed the exact conventions.
They are recorded as warnings in the run's provenance instead — see
``geometry_warnings``.
"""

from __future__ import annotations

import math
from collections.abc import Iterable
from typing import Any, NamedTuple


class ParamDef(NamedTuple):
    key: str
    label: str
    unit: str
    default: Any


# ── HVAC ────────────────────────────────────────────────────────────

# "Harmonics" (N_calc) is not a parameter — it is fixed at 10, see
# api/hvac_common.HARMONICS — nor is the helix radius, which is derived from
# the conductor spacing (api/hvac_common.helix_radius); the frequency is 50 or
# 60 Hz only (CHOICES below). The defaults are CIGRE case 8, a 220 kV export
# cable without magnetic armour. Burial depth is measured from the seabed down to the cable
# centre. The optional water depth (seabed to sea surface) is drawn on the
# form's diagram and is the default of a cross-section run's water depth
# option; the calculation itself reads only that option.
HVAC_CORE_PARAMS: tuple[ParamDef, ...] = (
    ParamDef("p_c", "Conductor Lay Length", "m", 2.75),
    ParamDef("r_AC", "Cable Radius", "m", 0.1225),
    ParamDef("d_s", "Sheath Diameter", "m", 0.0958),
    ParamDef("R_s", "Sheath Resistance", "Ω/m", 2.3981512577e-4),
    ParamDef("f", "Frequency", "Hz", 50),
    ParamDef("I_AC", "Current", "A", 1135),
    ParamDef("s", "Conductor Spacing", "m", 0.1046),
    ParamDef("buried", "Buried", "", "false"),
    ParamDef("burial_depth", "Burial Depth", "m", 1),
    ParamDef("water_depth", "Water Depth", "m", ""),
)

HVAC_MAGNETIC_PARAMS: tuple[ParamDef, ...] = (
    ParamDef("N", "Armour Wires", "", 110),
    ParamDef("d_f", "Wire Diameter", "m", 0.0056),
    ParamDef("d_A", "Armour Diameter", "m", 0.2056),
    ParamDef("p_A", "Armour Lay Length", "m", 3.084),
    ParamDef("lay_factor", "Lay Factor", "", -1),
    ParamDef("mu_r_real", "μr (Real)", "", 100),
    ParamDef("mu_r_imag", "μr (Imag)", "", -50),
    ParamDef("sigma", "Armour Electrical Conductivity", "S/m", 4.03e6),
    # There is no "Wire Thickness" (t) parameter: the equivalent armour
    # thickness is derived from N, d_f, d_A and p_A, as the MATLAB does.
)

# ── DC bipole ───────────────────────────────────────────────────────

# Bipole, monopole and monopole-with-return configurations, the bipole pole
# spacing on the cable itself, and burial. Blank optional lengths mean
# "automatic": touching poles (2 x r_DC), a return cable of half r_DC, and a
# return cable touching the main one.
DC_CABLE_PARAMS: tuple[ParamDef, ...] = (
    ParamDef("cable_config", "Cable Configuration", "", "bipole"),
    ParamDef("r_DC", "Cable Radius", "m", 0.0617),
    ParamDef("pole_spacing", "Pole Spacing", "m", ""),
    ParamDef("circuit_separation", "Circuit Separation", "m", ""),
    ParamDef("circuit_polarity", "Second Circuit Polarity", "", "opposite"),
    ParamDef("return_radius", "Return Cable Radius", "m", ""),
    ParamDef("return_spacing", "Return Cable Spacing", "m", ""),
    ParamDef("cable_angle", "Cable Azimuth (α)", "°", 15.119),
    ParamDef("cable_slope", "Cable Inclination (β)", "°", 0),
    ParamDef("I_DC", "Current", "A", 2046),
    ParamDef("buried", "Buried", "", "false"),
    ParamDef("burial_depth", "Burial Depth", "m", 1),
    ParamDef("water_depth", "Water Depth", "m", ""),
    # Off: the cable's own field alone, without the Earth's field, the cable
    # direction or anything that compares the two. A file without the key
    # includes it (``include_earth``).
    ParamDef("include_earth", "Include Background Geomagnetic Field", "", "true"),
)

DC_EARTH_PARAMS: tuple[ParamDef, ...] = (
    ParamDef("B_earth_X", "B_EARTH X", "nT", 9578),
    ParamDef("B_earth_Y", "B_EARTH Y", "nT", 2588),
    ParamDef("B_earth_Z", "B_EARTH Z", "nT", 53601),
    ParamDef("wmm_date", "Date", "DD/MM/YYYY", ""),
)

ALL_HVAC_PARAMS: tuple[ParamDef, ...] = HVAC_CORE_PARAMS + HVAC_MAGNETIC_PARAMS

#: The starting cables of the HVAC form (`HVAC_PRESETS` in shared-param-defs.ts):
#: `{id: (magnetic, values)}`. Case 8 is the table's defaults; a cable without
#: magnetic armour carries the table's armour values.
HVAC_PRESETS: dict[str, tuple[bool, dict[str, float]]] = {
    "cigre_8": (False, {d.key: d.default for d in ALL_HVAC_PARAMS
                        if d.key not in ("buried", "burial_depth", "water_depth")}),
    "cigre_2": (True, {
        "p_c": 2.152, "r_AC": 0.0756, "d_s": 0.0548, "R_s": 6.7338684906e-4,
        "f": 50, "I_AC": 838, "s": 0.0621,
        "N": 71, "d_f": 0.006, "d_A": 0.1433, "p_A": 1.785, "lay_factor": -1,
        "mu_r_real": 600, "mu_r_imag": -350, "sigma": 4.03e6,
    }),
}
ALL_DC_PARAMS: tuple[ParamDef, ...] = DC_CABLE_PARAMS + DC_EARTH_PARAMS

#: Every shared cable parameter, keyed by param key.
PARAM_DEFS: dict[str, ParamDef] = {
    d.key: d for d in (*ALL_HVAC_PARAMS, *ALL_DC_PARAMS)
}

#: Extra keys that are not cable parameters but still appear in snapshots and
#: run options, so their error messages need a human label too.
EXTRA_LABELS: dict[str, str] = {
    "lon0": "Longitude min",
    "lon1": "Longitude max",
    "lat0": "Latitude min",
    "lat1": "Latitude max",
    "n_points": "Interpolation points",
    "resolution": "Resolution",
    "step_size": "Step size",
    "cross_radius": "Cross-section radius",
    "r_max": "Radial profile max distance",
    "grid_size": "Grid size",
    "x_min": "Plot window x min",
    "x_max": "Plot window x max",
    "y_min": "Plot window y min",
    "y_max": "Plot window y max",
    "z_pos": "Z position",
    "eval_distance": "Evaluation distance",
    "circuit_separation": "Circuit separation",
    "r_azimuthal": "Azimuthal profile radius",
    "profile_currents": "Profile currents",
    "levels_uVm": "E-field levels",
    "anomaly_levels_nT": "Anomaly levels",
    "angle_threshold": "Direction-change threshold",
    "date": "Date",
    "wmm_date": "Date",
}


def label(key: str) -> str:
    """Human label for a parameter key, falling back to the key itself."""
    definition = PARAM_DEFS.get(key)
    if definition is not None:
        return definition.label
    return EXTRA_LABELS.get(key, key)


def default(key: str) -> Any:
    definition = PARAM_DEFS.get(key)
    return definition.default if definition is not None else None


# ── Constraints ─────────────────────────────────────────────────────

class Constraint(NamedTuple):
    """A closed/open numeric interval for one parameter.

    ``minimum`` / ``maximum`` are inclusive unless the matching ``*_exclusive``
    flag is set. ``None`` means unbounded on that side.
    """
    minimum: float | None = None
    maximum: float | None = None
    min_exclusive: bool = False
    max_exclusive: bool = False
    integer: bool = False


_POSITIVE = Constraint(minimum=0.0, min_exclusive=True)


def _positive(maximum: float) -> Constraint:
    return Constraint(minimum=0.0, maximum=maximum, min_exclusive=True)


#: Hard limits. A value outside these is a user error, never a physical result.
#: Upper bounds are deliberately generous — they exist to catch a slipped
#: decimal point or a unit mix-up (mm typed as m), not to police engineering.
CONSTRAINTS: dict[str, Constraint] = {
    # HVAC geometry — every length is strictly positive.
    "p_c": _positive(1.0e4),
    "r_AC": _positive(10.0),
    "d_s": _positive(10.0),
    "s": _positive(10.0),
    "R_s": _positive(1.0e6),
    "f": _positive(1.0e6),  # and one of CHOICES["f"]
    "I_AC": Constraint(minimum=-1.0e7, maximum=1.0e7),

    # Armour.
    "N": Constraint(minimum=1, maximum=10_000, integer=True),
    "d_f": _positive(10.0),
    "d_A": _positive(10.0),
    "p_A": _positive(1.0e4),
    "sigma": _positive(1.0e12),
    "lay_factor": Constraint(minimum=-10.0, maximum=10.0),
    "mu_r_real": Constraint(minimum=-1.0e6, maximum=1.0e6),
    "mu_r_imag": Constraint(minimum=-1.0e6, maximum=1.0e6),

    # DC bipole.
    "r_DC": _positive(10.0),
    "I_DC": Constraint(minimum=-1.0e7, maximum=1.0e7),
    "cable_angle": Constraint(minimum=-360.0, maximum=360.0),
    "cable_slope": Constraint(minimum=-90.0, maximum=90.0),
    "B_earth_X": Constraint(minimum=-1.0e7, maximum=1.0e7),
    "B_earth_Y": Constraint(minimum=-1.0e7, maximum=1.0e7),
    "B_earth_Z": Constraint(minimum=-1.0e7, maximum=1.0e7),
    "pole_spacing": _positive(1.0e3),
    "return_radius": _positive(10.0),
    "return_spacing": _positive(1.0e3),
    "burial_depth": _positive(1.0e4),
    "r_azimuthal": _positive(1.0e4),
    "circuit_separation": Constraint(minimum=0.0, maximum=1.0e4),

    # Geographic / sampling.
    "lon0": Constraint(minimum=-180.0, maximum=180.0),
    "lon1": Constraint(minimum=-180.0, maximum=180.0),
    "lat0": Constraint(minimum=-90.0, maximum=90.0),
    "lat1": Constraint(minimum=-90.0, maximum=90.0),
    "resolution": _positive(180.0),
    "n_points": Constraint(minimum=2, maximum=100_000, integer=True),
    "step_size": _positive(1.0e6),
    "cross_radius": _positive(1.0e4),
    "r_max": _positive(1.0e4),
    "eval_distance": Constraint(minimum=0.0, maximum=1.0e4),
    "water_depth": _positive(1.2e4),
    "angle_threshold": Constraint(minimum=0.0, maximum=180.0, min_exclusive=True,
                                  max_exclusive=True),
    "z_pos": Constraint(minimum=-1.0e4, maximum=1.0e4),
}


#: Parameters that may only take one of a few values (the supply frequency is
#: 50 or 60 Hz, nothing in between).
CHOICES: dict[str, tuple[float, ...]] = {
    "f": (50.0, 60.0),
}


def _format(value: float) -> str:
    if value == int(value) and abs(value) < 1e15:
        return str(int(value))
    return f"{value:g}"


def check_value(key: str, value: float) -> None:
    """Raise ``ValueError`` with a form-shaped message if ``value`` is out of range.

    Non-finite values are rejected for *every* key, whether or not it has a
    constraint entry: a NaN propagates silently through numpy and produces an
    entirely blank plot rather than an error.
    """
    name = label(key)
    if value is None:
        return
    try:
        number = float(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{name} is not a number: '{value}'") from exc
    if not math.isfinite(number):
        raise ValueError(
            f"{name} must be a finite number (got '{value}')"
        )

    choices = CHOICES.get(key)
    if choices is not None and number not in choices:
        unit = PARAM_DEFS[key].unit if key in PARAM_DEFS else ""
        options = " or ".join(_format(c) for c in choices)
        raise ValueError(
            f"{name} must be {options}{' ' + unit if unit else ''} (got {_format(number)})"
        )

    constraint = CONSTRAINTS.get(key)
    if constraint is None:
        return

    if constraint.minimum is not None:
        if constraint.min_exclusive:
            if number <= constraint.minimum:
                raise ValueError(
                    f"{name} must be greater than {_format(constraint.minimum)}"
                    f"{' ' + PARAM_DEFS[key].unit if key in PARAM_DEFS and PARAM_DEFS[key].unit else ''}"
                    f" (got {_format(number)})"
                )
        elif number < constraint.minimum:
            raise ValueError(
                f"{name} must be at least {_format(constraint.minimum)} (got {_format(number)})"
            )

    if constraint.maximum is not None:
        if constraint.max_exclusive:
            if number >= constraint.maximum:
                raise ValueError(
                    f"{name} must be less than {_format(constraint.maximum)} (got {_format(number)})"
                )
        elif number > constraint.maximum:
            raise ValueError(
                f"{name} must be at most {_format(constraint.maximum)} (got {_format(number)})"
            )


# ── Geometry warnings (never fatal) ─────────────────────────────────

def geometry_warnings(params: dict) -> list[str]:
    """Soft geometric sanity checks, returned as human-readable strings.

    These express how a real cable is built, not how the port behaves. The
    conventions are not confirmed (in particular whether
    ``d_s``/``d_A`` are diameters of the layer or of the wire pitch circle), so
    crossing one is reported in the run's provenance and nothing more.
    """
    warnings: list[str] = []

    def num(key: str) -> float | None:
        raw = (params or {}).get(key)
        if raw is None or (isinstance(raw, str) and not raw.strip()):
            return None
        try:
            value = float(raw)
        except (TypeError, ValueError):
            return None
        return value if math.isfinite(value) else None

    s, r_AC = num("s"), num("r_AC")
    if s is not None and s > 0 and r_AC is not None:
        # The helix radius is derived from the spacing: a = s / sqrt(3).
        a = s / math.sqrt(3.0)
        if a + s / 2.0 >= r_AC:
            warnings.append(
                f"The helix radius (Conductor Spacing / √3) + half the Conductor Spacing "
                f"({a + s / 2:g} m) reaches or exceeds the Cable Radius ({r_AC:g} m); the "
                "conductors do not fit inside the modelled cable."
            )

    d_s = num("d_s")
    if d_s is not None and r_AC is not None and d_s >= 2 * r_AC:
        warnings.append(
            f"Sheath Diameter ({d_s:g} m) is at least the cable diameter ({2 * r_AC:g} m)."
        )

    d_A = num("d_A")
    if d_A is not None and r_AC is not None and d_A >= 2 * r_AC:
        warnings.append(
            f"Armour Diameter ({d_A:g} m) is at least the cable diameter ({2 * r_AC:g} m)."
        )

    p_A, p_c = num("p_A"), num("p_c")
    if p_A is not None and p_c is not None and p_A <= p_c / 100:
        warnings.append(
            f"Armour Lay Length ({p_A:g} m) is less than 1% of the Conductor Lay Length "
            f"({p_c:g} m); "
            "check the units."
        )

    return warnings


# ── The background geomagnetic field switch ─────────────────────────

#: What a run or a batch says when it needs the background geomagnetic field
#: and the DC cable file has it switched off.
EARTH_FIELD_REQUIRED = (
    "This cable file does not include the background geomagnetic field. Switch it on "
    "in the cable file to run this analysis."
)


def include_earth(params: dict | None) -> bool:
    """Whether a DC cable file adds its field to the background geomagnetic field.

    A file saved before the switch existed has no key and includes it, as
    every file did then; only an explicit "false" (or "0", "no", "off")
    leaves it out.
    """
    value = (params or {}).get("include_earth")
    if isinstance(value, bool):
        return value
    if value is None:
        return True
    text = str(value).strip().lower()
    if not text:
        return True
    return text not in ("false", "0", "no", "off")


def keys() -> Iterable[str]:
    return PARAM_DEFS.keys()
