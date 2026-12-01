"""
Sheath and armour reduction factors.

Port of ``MATLAB_Updated/``: ``sheath_reduction_factor.m``,
``armour_reduction_factor_n.m`` and the equivalent-thickness lines of
``main_code_field_plots.m``. Checked line by line against the independent
transliteration in ``backend/tests/matlab_updated_ref.py`` by
``backend/tests/test_matlab_updated_parity.py``. The formulae are NOT to be
simplified.

Model notes (see ``docs/models.md``, section 1b):

* the sheath factor is the complex ``R_s / (R_s + jX_s)``. Its magnitude is
  exactly the earlier real factor ``sqrt(1 - 1/(1 + (R_s/X_s)^2))``, and it
  scales all three phase currents alike, so every reported magnitude is the same;
* the armour's transverse permeability is a fitted curve in the wire filling
  ratio, and the longitudinal permeability is diluted by the wire area factor;
* the armour thickness ``t`` is not an input: it is the *equivalent*
  thickness derived from the wire geometry (``equivalent_armour_thickness``).
"""

import numpy as np
from scipy.special import iv, kv


def sheath_reduction_factor(R_s, d_s, s, f):
    """
    Reduction factor applied to the phase currents for the sheath reactances.
    Port of sheath_reduction_factor.m

    Complex, as in MATLAB_Updated. ``abs()`` of it is the earlier real factor.
    """
    # MATLAB: X_s = 2*2*pi*f*10^(-7)*log(2*s/d_s);
    X_s = 2 * 2 * np.pi * f * 1e-7 * np.log(2 * s / d_s)

    # MATLAB: sheath_reduction = R_s/(R_s+1i*X_s);
    sheath_reduction = R_s / (R_s + 1j * X_s)

    return sheath_reduction


def equivalent_armour_thickness(N, d_f, d_A, p_A):
    """
    Equivalent thickness ``t`` of the armour layer (m).
    Port of main_code_field_plots.m lines 433-434.

    ``s_f`` is the distance between armour wire centres along the layer, and
    ``t`` the thickness of a solid layer with the same magnetic behaviour as
    the ring of round wires. With the default armour (110 wires of 5.6 mm on a
    205.6 mm mean diameter, 3.084 m pitch) it is 4.89 mm.
    """
    r_A = d_A / 2
    # MATLAB: s_f = pi*d_A/(N*sqrt(1+(2*pi*r_A/p_A)^2));
    s_f = np.pi * d_A / (N * np.sqrt(1 + (2 * np.pi * r_A / p_A) ** 2))
    # MATLAB: t=(-0.8375*(d_f/s_f)^2+1.7125*(d_f/s_f))*d_f;
    t = (-0.8375 * (d_f / s_f) ** 2 + 1.7125 * (d_f / s_f)) * d_f
    return t


# Fitted-curve coefficients of the transverse permeability
# (armour_reduction_factor_n.m, "Method 2 based on Kevin's work").
_FIT_A = 0.4525
_FIT_B = 0.3253
_FIT_C = -0.3033
_FIT_E = 0.8489
_FIT_D = -1.4357
_FIT_F = 1.2946
_FIT_G = 0.0291


def armour_reduction_factor_n(N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, mu0, n, Omega):
    """
    Armour reduction factor for harmonic n.
    Port of armour_reduction_factor_n.m (MATLAB_Updated).
    """
    # Parameters of the armour
    r_A = d_A / 2

    # MATLAB: l_A = sqrt(1+(pi*d_A/p_A)^2);
    l_A = np.sqrt(1 + (np.pi * d_A / p_A) ** 2)
    # MATLAB: s_f = (pi*d_A)/(N*l_A);
    s_f = (np.pi * d_A) / (N * l_A)
    # MATLAB: k = sqrt(1i*2*pi*f*mu_r*mu0*sigma);
    k = np.sqrt(1j * 2 * np.pi * f * mu_r * mu0 * sigma)

    # ── Transverse permeability: fitted curve ─────────────────────────────
    # MATLAB: ratio = d_f/s_f;  X = 1./ratio - 1;
    ratio = d_f / s_f
    # X is negative when the wires overlap (d_f > s_f); MATLAB then takes
    # complex roots, so X is made complex to do the same rather than NaN.
    X = complex(1 / ratio - 1)

    # NOTE: the MATLAB names the sixth fit coefficient ``f``, shadowing the
    # frequency. ``k`` is formed above, before the shadowing line, so the
    # frequency is used where it should be. The constant is _FIT_F here.
    #
    # MATLAB: mu_t = 1 + (d_f/t).*(1./(a*sqrt(X) + b.*(X) + c.*(X)^(3/2)
    #                  + (d.*sqrt(X) + e.*(X) + f + g./sqrt(X))./mu_r) - 1);
    mu_t = 1 + (d_f / t) * (1 / (
        _FIT_A * np.sqrt(X)
        + _FIT_B * X
        + _FIT_C * X ** (3 / 2)
        + (_FIT_D * np.sqrt(X) + _FIT_E * X + _FIT_F + _FIT_G / np.sqrt(X)) / mu_r
    ) - 1)

    # ── Longitudinal permeability, diluted by the wire area factor ────────
    # MATLAB: area_factor = (pi*(d_f/2)^2)/(t*s_f);
    area_factor = (np.pi * (d_f / 2) ** 2) / (t * s_f)
    # MATLAB: mu_l_o = (4*mu_r*besseli(1,k*d_f/2))/(k*d_f*besseli(0,k*d_f/2));
    mu_l_o = (4 * mu_r * iv(1, k * d_f / 2)) / (k * d_f * iv(0, k * d_f / 2))
    # MATLAB: mu_l = (mu_l_o-1)*area_factor+1;
    mu_l = (mu_l_o - 1) * area_factor + 1

    # Calculate Beta — the angle between the H-field and the transverse direction
    # MATLAB: beta_a = atan(pi*d_A/p_A) + lay_factor*atan(pi*d_A/p_c);
    #
    # The sign of the lay_factor term was an open question while the older
    # MATLAB set carried two functions that disagreed on it. In MATLAB_Updated
    # both armour_reduction_factor_n.m and sheath_armour_reduction_factor.m
    # use '+', which is what this port has always used. lay_factor = -1 is
    # unilay and +1 counterlay (main_code_field_plots.m line 65).
    beta_a = np.arctan(np.pi * d_A / p_A) + lay_factor * np.arctan(np.pi * d_A / p_c)

    # Calculate the permeability
    # MATLAB: mu = mu_t*cos(beta_a)^2 + mu_l*sin(beta_a)^2;
    mu = mu_t * np.cos(beta_a) ** 2 + mu_l * np.sin(beta_a) ** 2

    # MATLAB: mu_A = mu*(1+(pi*d_A/p_c)^2);
    mu_A = mu * (1 + (np.pi * d_A / p_c) ** 2)

    # Calculate total permeance

    # MATLAB: K_derivative_out = -0.5.*n*Omega*(besselk(n-1,n*(r_A+t/2)*Omega)+besselk(n+1,n*(r_A+t/2)*Omega));
    K_derivative_out = -0.5 * n * Omega * (kv(n - 1, n * (r_A + t / 2) * Omega) + kv(n + 1, n * (r_A + t / 2) * Omega))

    # MATLAB: K_out = besselk(n,n*(r_A+t/2)*Omega);
    K_out = kv(n, n * (r_A + t / 2) * Omega)

    # MATLAB: P_armour = (mu_A*t)/(r_A/n);
    P_armour = (mu_A * t) / (r_A / n)

    # MATLAB: P_outside = abs((1*(r_A+t/2)/n)/(K_out/K_derivative_out));
    P_outside = np.abs((1 * (r_A + t / 2) / n) / (K_out / K_derivative_out))

    # MATLAB: P_total = (P_armour+P_outside);
    P_total = P_armour + P_outside

    # Calculate a_n

    # MATLAB: K_derivative = -0.5.*(besselk(n-1,n*(r_A-t/2)*Omega)+besselk(n+1,n*(r_A-t/2)*Omega));
    K_derivative = -0.5 * (kv(n - 1, n * (r_A - t / 2) * Omega) + kv(n + 1, n * (r_A - t / 2) * Omega))

    # MATLAB: I_derivative = 0.5.*(besseli(n-1,n*(r_A-t/2)*Omega)+besseli(n+1,n*(r_A-t/2)*Omega));
    I_derivative = 0.5 * (iv(n - 1, n * (r_A - t / 2) * Omega) + iv(n + 1, n * (r_A - t / 2) * Omega))

    # MATLAB: a_n = ((r_A-t/2)*Omega*K_derivative+P_total*besselk(n,n*(r_A-t/2)*Omega))./((r_A-t/2)*Omega*I_derivative+P_total*besseli(n,n*(r_A-t/2)*Omega));
    a_n_val = ((r_A - t / 2) * Omega * K_derivative + P_total * kv(n, n * (r_A - t / 2) * Omega)) / \
              ((r_A - t / 2) * Omega * I_derivative + P_total * iv(n, n * (r_A - t / 2) * Omega))

    # Calculate the potential in the armour
    # MATLAB: psi_in = besselk(n,n*(r_A-t/2)*Omega)-besseli(n,n*(r_A-t/2)*Omega).*a_n;
    psi_in = kv(n, n * (r_A - t / 2) * Omega) - iv(n, n * (r_A - t / 2) * Omega) * a_n_val

    # Calculate the reduction factor
    # MATLAB: armour_reduction_n = psi_in./(besselk(n,n*(r_A+t/2)*Omega));
    armour_reduction_n = psi_in / (kv(n, n * (r_A + t / 2) * Omega))

    return armour_reduction_n
