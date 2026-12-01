"""HVAC cable with magnetic armour (sheaths + line currents + armour screening).

Field functions are the MATLAB_Updated ports in ``calculations/fields.py``
(``B_three_helices_armour``, ``E_three_helices_armour``), with the armour
reduction factor of ``calculations/armour.py``. Plots and results are built by
``hvac_common.compute_cross_section``.

The armour thickness ``t`` is the *equivalent* thickness derived from the wire
geometry (main_code_field_plots.m lines 433-434), not an input. A ``t``
sent by a stored file or an API caller is ignored.
"""

import numpy as np
from fastapi import APIRouter
from pydantic import Field

from calculations.armour import equivalent_armour_thickness
from calculations.fields import (
    B_three_helices_armour,
    B_three_helices_armour_rphi,
    E_three_helices_armour,
    E_three_helices_armour_rphi,
)

from .hvac_common import PHI0, HvacBaseParams, compute_cross_section

router = APIRouter()


class HvacMagParams(HvacBaseParams):
    # Armour parameters
    N: int = Field(110, description="Number of armour wires")
    d_f: float = Field(0.0056, description="Wire diameter (m)")
    d_A: float = Field(0.2056, description="Mean armour diameter (m)")
    p_A: float = Field(3.084, description="Armour pitch (m)")
    lay_factor: float = Field(-1, description="-1 unilay, +1 counterlay")
    mu_r_real: float = Field(100)
    mu_r_imag: float = Field(-50)
    sigma: float = Field(4.03e6, description="Conductivity (S/m)")
    t: float | None = Field(
        None,
        description="Ignored: the equivalent armour thickness is "
                    "computed from N, d_f, d_A and p_A.",
    )

    def armour_thickness(self) -> float:
        """Equivalent armour thickness (m), as main_code_field_plots.m computes it."""
        return float(equivalent_armour_thickness(self.N, self.d_f, self.d_A, self.p_A))


def field_functions(p: HvacMagParams):
    """``(B_fn, E_fn, B_rphi, E_rphi)`` for this cable — see ``hvac_common``."""
    Omega = 2 * np.pi / p.p_c
    mu_r = p.mu_r_real + 1j * p.mu_r_imag
    t = p.armour_thickness()
    armour = (p.N, p.d_f, p.d_A, p.p_A, p.p_c, t, p.lay_factor, p.f, mu_r, p.sigma)

    def B_fn(x, y, z, currents):
        return B_three_helices_armour(x, y, z, p.R_h, Omega, *PHI0, *currents, p.N_calc, *armour)

    def E_fn(x, y, z, currents):
        return E_three_helices_armour(x, y, z, p.R_h, Omega, *PHI0, *currents, p.N_calc, *armour, p.r_AC)

    def B_rphi(r, phi, z, currents):
        return B_three_helices_armour_rphi(r, phi, z, p.R_h, Omega, *PHI0, *currents, p.N_calc, *armour)

    def E_rphi(r, phi, z, currents):
        return E_three_helices_armour_rphi(r, phi, z, p.R_h, Omega, *PHI0, *currents, p.N_calc, *armour, p.r_AC)

    return B_fn, E_fn, B_rphi, E_rphi


def compute(p: HvacMagParams) -> dict:
    """Pure calculation — shared by the HTTP route and the run engine."""
    B_fn, E_fn, B_rphi, E_rphi = field_functions(p)
    return compute_cross_section(
        p, B_fn, E_fn, B_rphi=B_rphi, E_rphi=E_rphi,
        model_title="HVAC, magnetic armour",
        extra_results={"armour_thickness_m": p.armour_thickness()},
    )


@router.post("/calculate")
def calculate(p: HvacMagParams):
    return compute(p)
