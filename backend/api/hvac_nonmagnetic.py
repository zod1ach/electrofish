"""HVAC cable without magnetic armour (sheaths + line currents).

Field functions are the MATLAB_Updated ports in ``calculations/fields.py``:
``B_three_helices`` and ``E_three_helices_nonmag`` (E = -grad V - jωA; the
scalar-potential term is new in MATLAB_Updated). Plots and results are built by
``hvac_common.compute_cross_section`` — see there for the plot set.
"""

import numpy as np
from fastapi import APIRouter

from calculations.fields import (
    B_three_helices,
    B_three_helices_rphi,
    E_three_helices_nonmag,
    E_three_helices_nonmag_rphi,
)

from .hvac_common import PHI0, HvacBaseParams, compute_cross_section
from .hvac_common import (
    add_component_surfaces as _add_component_surfaces,  # noqa: F401  (kept importable)
)

router = APIRouter()


class HvacNonmagParams(HvacBaseParams):
    """All parameters are the shared HVAC ones; see ``HvacBaseParams``."""


def field_functions(p: HvacNonmagParams):
    """``(B_fn, E_fn, B_rphi, E_rphi)`` for this cable — see ``hvac_common``."""
    Omega = 2 * np.pi / p.p_c

    def B_fn(x, y, z, currents):
        return B_three_helices(x, y, z, p.R_h, Omega, *PHI0, *currents, p.N_calc)

    def E_fn(x, y, z, currents):
        return E_three_helices_nonmag(x, y, z, p.R_h, Omega, *PHI0, *currents, p.N_calc, p.f, p.r_AC)

    def B_rphi(r, phi, z, currents):
        return B_three_helices_rphi(r, phi, z, p.R_h, Omega, *PHI0, *currents, p.N_calc)

    def E_rphi(r, phi, z, currents):
        return E_three_helices_nonmag_rphi(r, phi, z, p.R_h, Omega, *PHI0, *currents, p.N_calc, p.f, p.r_AC)

    return B_fn, E_fn, B_rphi, E_rphi


def compute(p: HvacNonmagParams) -> dict:
    """Pure calculation — shared by the HTTP route and the run engine."""
    B_fn, E_fn, B_rphi, E_rphi = field_functions(p)
    return compute_cross_section(
        p, B_fn, E_fn, B_rphi=B_rphi, E_rphi=E_rphi,
        model_title="HVAC, non-magnetic armour",
    )


@router.post("/calculate")
def calculate(p: HvacNonmagParams):
    return compute(p)
