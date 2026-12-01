"""
Line-by-line Python transliteration of ``MATLAB_Updated/``.

PURPOSE
    An *independent* reference for the parity tests in
    ``test_matlab_updated_parity.py``. It deliberately shares no code with
    ``calculations/`` — no caching, no hoisting, no helpers — so that a
    mistake in the production port cannot be mirrored here. Each function
    names the ``.m`` file it copies, and keeps the MATLAB loop structure,
    variable names and operation order.

    MATLAB → Python mapping used throughout:
        besseli(n, z) → scipy.special.iv(n, z)
        besselk(n, z) → scipy.special.kv(n, z)
        mod(atan2(y, x) + 2*pi, 2*pi) → np.mod(np.arctan2(y, x) + 2*np.pi, 2*np.pi)
        1i → 1j;  x^(3/2) of a possibly negative real → complex power, as MATLAB does.

    Do not "tidy" this file. If the MATLAB changes, re-transliterate.
"""

from __future__ import annotations

import numpy as np
from scipy.special import iv, kv

MU0 = 4 * np.pi * 1e-7


# ── sheath_reduction_factor.m ────────────────────────────────────────────────

def sheath_reduction_factor(R_s, d_s, s, f):
    X_s = 2 * 2 * np.pi * f * 10 ** (-7) * np.log(2 * s / d_s)
    return R_s / (R_s + 1j * X_s)


# ── main_code_field_plots.m lines 433-434: equivalent armour thickness ───────

def equivalent_thickness(N, d_f, d_A, p_A):
    r_A = d_A / 2
    s_f = np.pi * d_A / (N * np.sqrt(1 + (2 * np.pi * r_A / p_A) ** 2))
    return (-0.8375 * (d_f / s_f) ** 2 + 1.7125 * (d_f / s_f)) * d_f


# ── armour_reduction_factor_n.m ──────────────────────────────────────────────

def armour_reduction_factor_n(N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, mu0, n, Omega):
    r_A = d_A / 2
    l_A = np.sqrt(1 + (np.pi * d_A / p_A) ** 2)
    s_f = (np.pi * d_A) / (N * l_A)
    k = np.sqrt(1j * 2 * np.pi * f * mu_r * mu0 * sigma)

    ratio = d_f / s_f
    a = 0.4525
    b = 0.3253
    c = -0.3033
    e = 0.8489
    d = -1.4357
    f = 1.2946  # noqa: F841  (MATLAB shadows the frequency here; k is already formed)
    f_fit = 1.2946
    g = 0.0291

    X = complex(1 / ratio - 1)
    mu_t = 1 + (d_f / t) * (1 / (
        a * np.sqrt(X)
        + b * X
        + c * X ** (3 / 2)
        + (d * np.sqrt(X) + e * X + f_fit + g / np.sqrt(X)) / mu_r
    ) - 1)

    area_factor = (np.pi * (d_f / 2) ** 2) / (t * s_f)
    mu_l_o = (4 * mu_r * iv(1, k * d_f / 2)) / (k * d_f * iv(0, k * d_f / 2))
    mu_l = (mu_l_o - 1) * area_factor + 1

    beta_a = np.arctan(np.pi * d_A / p_A) + lay_factor * np.arctan(np.pi * d_A / p_c)
    mu = mu_t * np.cos(beta_a) ** 2 + mu_l * np.sin(beta_a) ** 2
    mu_A = mu * (1 + (np.pi * d_A / p_c) ** 2)

    K_derivative_out = -0.5 * n * Omega * (kv(n - 1, n * (r_A + t / 2) * Omega) + kv(n + 1, n * (r_A + t / 2) * Omega))
    K_out = kv(n, n * (r_A + t / 2) * Omega)
    P_armour = (mu_A * t) / (r_A / n)
    P_outside = abs((1 * (r_A + t / 2) / n) / (K_out / K_derivative_out))
    P_total = P_armour + P_outside

    K_derivative = -0.5 * (kv(n - 1, n * (r_A - t / 2) * Omega) + kv(n + 1, n * (r_A - t / 2) * Omega))
    I_derivative = 0.5 * (iv(n - 1, n * (r_A - t / 2) * Omega) + iv(n + 1, n * (r_A - t / 2) * Omega))
    a_n = ((r_A - t / 2) * Omega * K_derivative + P_total * kv(n, n * (r_A - t / 2) * Omega)) / (
        (r_A - t / 2) * Omega * I_derivative + P_total * iv(n, n * (r_A - t / 2) * Omega))
    psi_in = kv(n, n * (r_A - t / 2) * Omega) - iv(n, n * (r_A - t / 2) * Omega) * a_n
    return psi_in / kv(n, n * (r_A + t / 2) * Omega)


# ── Non-magnetic: B (Br/Bphi/Bz_three_helices.m) ─────────────────────────────

def _cyl(x, y):
    r = np.sqrt(x ** 2 + y ** 2)
    phi = np.mod(np.arctan2(y, x) + 2 * np.pi, 2 * np.pi)
    return r, phi


def B_three_helices(x, y, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc):
    r, phi = _cyl(x, y)
    mu0 = MU0
    s = 0
    for n in range(1, N_calc + 1):
        Ia = 0.5 * (iv(n - 1, n * a * Omega) + iv(n + 1, n * a * Omega))
        Kd = -0.5 * (kv(n - 1, n * r * Omega) + kv(n + 1, n * r * Omega))
        s = s + I1 * n * Ia * Kd * np.sin(n * (phi01 - phi + Omega * z)) \
              + I2 * n * Ia * Kd * np.sin(n * (phi02 - phi + Omega * z)) \
              + I3 * n * Ia * Kd * np.sin(n * (phi03 - phi + Omega * z))
    Br = -(mu0 * a * Omega ** 2 / np.pi) * s

    first = I1 / 2 + I2 / 2 + I3 / 2
    s = 0
    for n in range(1, N_calc + 1):
        Ia = 0.5 * (iv(n - 1, n * a * Omega) + iv(n + 1, n * a * Omega))
        s = s + I1 * a * Omega * n * Ia * kv(n, n * r * Omega) * np.cos(n * (phi01 - phi + Omega * z)) \
              + I2 * a * Omega * n * Ia * kv(n, n * r * Omega) * np.cos(n * (phi02 - phi + Omega * z)) \
              + I3 * a * Omega * n * Ia * kv(n, n * r * Omega) * np.cos(n * (phi03 - phi + Omega * z))
    Bphi = (mu0 / (np.pi * r)) * (first + s)

    s = 0
    for n in range(1, N_calc + 1):
        Ia = 0.5 * (iv(n - 1, n * a * Omega) + iv(n + 1, n * a * Omega))
        s = s + I1 * n * Ia * kv(n, n * r * Omega) * np.cos(n * (phi01 - phi + Omega * z)) \
              + I2 * n * Ia * kv(n, n * r * Omega) * np.cos(n * (phi02 - phi + Omega * z)) \
              + I3 * n * Ia * kv(n, n * r * Omega) * np.cos(n * (phi03 - phi + Omega * z))
    Bz = -(mu0 / np.pi) * a * Omega ** 2 * s

    return Br, Bphi, Bz, np.sqrt(np.abs(Br) ** 2 + np.abs(Bphi) ** 2 + np.abs(Bz) ** 2)


# ── Non-magnetic: A (Ar/Aphi/Az_three_helices.m) ─────────────────────────────

def _Ar(r, phi, z, a, Omega, ph, I, N_calc):
    first = sum(Ik * iv(0, a * Omega) * kv(0, r * Omega) * np.sin(p0 - phi + Omega * z) for p0, Ik in zip(ph, I, strict=True))
    second = sum(Ik * iv(1, 2 * a * Omega) * kv(1, 2 * r * Omega) * np.sin(2 * (p0 - phi + Omega * z)) for p0, Ik in zip(ph, I, strict=True))
    s = 0
    for n in range(2, N_calc + 1):
        for p0, Ik in zip(ph, I, strict=True):
            s = s + Ik * iv(n, (n + 1) * a * Omega) * kv(n, (n + 1) * r * Omega) * np.sin((n + 1) * (p0 - phi + Omega * z)) \
                  - Ik * iv(n, (n - 1) * a * Omega) * kv(n, (n - 1) * r * Omega) * np.sin((n - 1) * (p0 - phi + Omega * z))
    return -(MU0 * a * Omega / (2 * np.pi)) * (first + second + s)


def _Aphi(r, phi, z, a, Omega, ph, I, N_calc):
    first = sum(Ik * a / (2 * r) for Ik in I)
    second = sum(Ik * iv(0, a * Omega) * kv(0, r * Omega) * np.cos(p0 - phi + Omega * z) for p0, Ik in zip(ph, I, strict=True))
    third = sum(Ik * iv(1, 2 * a * Omega) * kv(1, 2 * r * Omega) * np.cos(2 * (p0 - phi + Omega * z)) for p0, Ik in zip(ph, I, strict=True))
    s = 0
    for n in range(2, N_calc + 1):
        for p0, Ik in zip(ph, I, strict=True):
            s = s + Ik * iv(n, (n + 1) * a * Omega) * kv(n, (n + 1) * r * Omega) * np.cos((n + 1) * (p0 - phi + Omega * z)) \
                  + Ik * iv(n, (n - 1) * a * Omega) * kv(n, (n - 1) * r * Omega) * np.cos((n - 1) * (p0 - phi + Omega * z))
    return (MU0 * a * Omega / (2 * np.pi)) * (first + second + third + s)


def _Az(r, phi, z, a, Omega, ph, I, N_calc):
    s = 0
    for n in range(1, N_calc + 1):
        for p0, Ik in zip(ph, I, strict=True):
            s = s + 2 * Ik * iv(n, n * a * Omega) * kv(n, n * r * Omega) * np.cos(n * (p0 - phi + Omega * z))
    return (MU0 / (2 * np.pi)) * (0 + s)


# ── Non-magnetic: E (E_three_helices_nonmag.m, V*_nonmag.m, a_n_nonmag.m) ────

def a_n_nonmag(f, I, a, n, r_AC, Omega):
    omega = 2 * np.pi * f
    dA_part = 1j * omega * ((MU0 * I) / (2 * np.pi)) * a * (
        iv(n - 1, n * a * Omega) * kv(n - 1, n * r_AC * Omega) - iv(n + 1, n * a * Omega) * kv(n + 1, n * r_AC * Omega))
    dV_part = -n * 0.5 * (kv(n - 1, n * r_AC * Omega) + kv(n + 1, n * r_AC * Omega))
    return dA_part / dV_part


def _V(r, phi, z, Omega, ph, a_ns, N_calc):
    """Vr, Vphi, Vz given a_ns[k][n] — the shared body of V*_three_helices_*.m."""
    Vr = 0
    Vphi = 0
    Vz = 0
    for n in range(1, N_calc + 1):
        for k, p0 in enumerate(ph):
            an = a_ns[k][n]
            Vr = Vr + an * n * Omega * 0.5 * (kv(n - 1, n * r * Omega) + kv(n + 1, n * r * Omega)) * np.sin(n * (p0 - phi + Omega * z))
            Vphi = Vphi + (1 / r) * an * n * kv(n, n * r * Omega) * np.cos(n * (p0 - phi + Omega * z))
            Vz = Vz + -an * n * Omega * kv(n, n * r * Omega) * np.cos(n * (p0 - phi + Omega * z))
    return Vr, Vphi, Vz


def E_three_helices_nonmag(x, y, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC):
    r, phi = _cyl(x, y)
    ph = (phi01, phi02, phi03)
    I = (I1, I2, I3)
    a_ns = [{n: a_n_nonmag(f, Ik, a, n, r_AC, Omega) for n in range(1, N_calc + 1)} for Ik in I]
    Vr, Vphi, Vz = _V(r, phi, z, Omega, ph, a_ns, N_calc)
    m = 1j * 2 * np.pi * f
    Er = Vr - m * _Ar(r, phi, z, a, Omega, ph, I, N_calc)
    Ephi = Vphi - m * _Aphi(r, phi, z, a, Omega, ph, I, N_calc)
    Ez = Vz - m * _Az(r, phi, z, a, Omega, ph, I, N_calc)
    return Er, Ephi, Ez, np.sqrt(np.abs(Er) ** 2 + np.abs(Ephi) ** 2 + np.abs(Ez) ** 2)


# ── Magnetic armour: B (B*_three_helices_armour.m) ───────────────────────────

def _armour_ns(armour, N_calc, Omega):
    N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma = armour
    return {n: armour_reduction_factor_n(N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, MU0, n, Omega)
            for n in range(1, N_calc + 1)}


def B_three_helices_armour(x, y, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma):
    r, phi = _cyl(x, y)
    ph = (phi01, phi02, phi03)
    I = (I1, I2, I3)
    arm = _armour_ns((N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma), N_calc, Omega)
    sr = 0
    sphi = 0
    sz = 0
    for n in range(1, N_calc + 1):
        Ia = 0.5 * (iv(n - 1, n * a * Omega) + iv(n + 1, n * a * Omega))
        Kd = -0.5 * (kv(n - 1, n * r * Omega) + kv(n + 1, n * r * Omega))
        for p0, Ik in zip(ph, I, strict=True):
            sr = sr + arm[n] * (Ik * n * Ia * Kd * np.sin(n * (p0 - phi + Omega * z)))
            sphi = sphi + arm[n] * (Ik * a * Omega * n * Ia * kv(n, n * r * Omega) * np.cos(n * (p0 - phi + Omega * z)))
            sz = sz + arm[n] * (Ik * n * Ia * kv(n, n * r * Omega) * np.cos(n * (p0 - phi + Omega * z)))
    Br = -(MU0 * a * Omega ** 2 / np.pi) * sr
    Bphi = (MU0 / (np.pi * r)) * (I1 / 2 + I2 / 2 + I3 / 2 + sphi)
    Bz = -(MU0 / np.pi) * a * Omega ** 2 * sz
    return Br, Bphi, Bz, np.sqrt(np.abs(Br) ** 2 + np.abs(Bphi) ** 2 + np.abs(Bz) ** 2)


# ── Magnetic armour: E (E/A*/V*_three_helices_armour.m, a_n.m) ──────────────

def a_n(f, I, a, n, r_AC, Omega, N, d_f, d_A, p_A, p_c, t, lay_factor, mu_r, sigma):
    omega = 2 * np.pi * f
    arm = armour_reduction_factor_n(N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, MU0, n, Omega)
    dA_part = arm * 1j * omega * ((MU0 * I) / (2 * np.pi)) * a * (
        iv(n - 1, n * a * Omega) * kv(n - 1, n * r_AC * Omega) - iv(n + 1, n * a * Omega) * kv(n + 1, n * r_AC * Omega))
    dV_part = -n * 0.5 * (kv(n - 1, n * r_AC * Omega) + kv(n + 1, n * r_AC * Omega))
    return dA_part / dV_part


def E_three_helices_armour(x, y, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, r_AC):
    r, phi = _cyl(x, y)
    ph = (phi01, phi02, phi03)
    I = (I1, I2, I3)
    arm = _armour_ns((N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma), N_calc, Omega)
    a_ns = [{n: a_n(f, Ik, a, n, r_AC, Omega, N, d_f, d_A, p_A, p_c, t, lay_factor, mu_r, sigma)
             for n in range(1, N_calc + 1)} for Ik in I]
    Vr, Vphi, Vz = _V(r, phi, z, Omega, ph, a_ns, N_calc)

    sr = 0
    sphi = 0
    sz = 0
    for n in range(1, N_calc + 1):
        for p0, Ik in zip(ph, I, strict=True):
            sr = sr + arm[n] * (Ik * iv(n - 1, n * a * Omega) * kv(n - 1, n * r * Omega) * np.sin(n * (p0 - phi + Omega * z))) \
                    - arm[n] * (Ik * iv(n + 1, n * a * Omega) * kv(n + 1, n * r * Omega) * np.sin(n * (p0 - phi + Omega * z)))
            sphi = sphi + arm[n] * (Ik * iv(n - 1, n * a * Omega) * kv(n - 1, n * r * Omega) * np.cos(n * (p0 - phi + Omega * z))
                                    + Ik * iv(n + 1, n * a * Omega) * kv(n + 1, n * r * Omega) * np.cos(n * (p0 - phi + Omega * z)))
            sz = sz + arm[n] * (2 * Ik * iv(n, n * a * Omega) * kv(n, n * r * Omega) * np.cos(n * (p0 - phi + Omega * z)))
    Ar = -(MU0 * a * Omega / (2 * np.pi)) * sr
    Aphi = (MU0 * a * Omega / (2 * np.pi)) * (sum(Ik * a / (2 * r) for Ik in I) + sphi)
    Az = (MU0 / (2 * np.pi)) * (0 + sz)

    m = 1j * 2 * np.pi * f
    Er = Vr - m * Ar
    Ephi = Vphi - m * Aphi
    Ez = Vz - m * Az
    return Er, Ephi, Ez, np.sqrt(np.abs(Er) ** 2 + np.abs(Ephi) ** 2 + np.abs(Ez) ** 2)


# ── DC (main_code_field_plots.m, "DC cables" section) ───────────────────────

def earth_in_cable_frame(B_earth_X, B_earth_Y, B_earth_Z, cable_angle, cable_slope):
    """Lines 748-757. Inputs in tesla and radians."""
    x_hat = np.array([-np.sin(cable_angle), np.cos(cable_angle), 0])
    y_hat = np.array([-np.cos(cable_angle) * np.sin(cable_slope), -np.sin(cable_angle) * np.sin(cable_slope), -np.cos(cable_slope)])
    z_hat = np.array([np.cos(cable_angle) * np.cos(cable_slope), np.sin(cable_angle) * np.cos(cable_slope), -np.sin(cable_slope)])
    B = np.array([B_earth_X, B_earth_Y, B_earth_Z])
    return x_hat @ B, y_hat @ B, z_hat @ B


def dc_bipole_B(x, y, I, r_DC):
    """Lines 770-775 (cables touching at x = ±r_DC, +I on the left)."""
    y_cable_1 = 0
    y_cable_2 = 0
    x_cable_1 = -r_DC
    x_cable_2 = r_DC
    r1 = np.sqrt((x - x_cable_1) ** 2 + (y - y_cable_1) ** 2)
    r2 = np.sqrt((x - x_cable_2) ** 2 + (y - y_cable_2) ** 2)
    B_x = (MU0 * I / (2 * np.pi)) * ((y_cable_1 - y) / (r1 ** 2)) - (MU0 * I / (2 * np.pi)) * ((y_cable_2 - y) / (r2 ** 2))
    B_y = (MU0 * I / (2 * np.pi)) * ((x - x_cable_1) / (r1 ** 2)) - (MU0 * I / (2 * np.pi)) * ((x - x_cable_2) / (r2 ** 2))
    return B_x, B_y


def dc_monopole_B(x, y, I):
    """Lines 972-976."""
    y_cable = 0
    x_cable = 0
    r1 = np.sqrt((x - x_cable) ** 2 + (y - y_cable) ** 2)
    B_x = (MU0 * I / (2 * np.pi)) * ((y_cable - y) / (r1 ** 2))
    B_y = (MU0 * I / (2 * np.pi)) * ((x - x_cable) / (r1 ** 2))
    return B_x, B_y


def dc_perturbation(B_x, B_y, Bce):
    """Lines 816-819 and 888-890: log10 magnitude ratio and angle (degrees)."""
    B_earth_cable_x, B_earth_cable_y, B_earth_cable_z = Bce
    B_earth = np.sqrt(B_earth_cable_x ** 2 + B_earth_cable_y ** 2 + B_earth_cable_z ** 2)
    B_x_per = B_x + B_earth_cable_x
    B_y_per = B_y + B_earth_cable_y
    B_z_per = B_earth_cable_z
    Bnorm_per = np.sqrt(B_x_per ** 2 + B_y_per ** 2 + B_z_per ** 2)
    log_ratio = np.log10(np.abs(Bnorm_per / B_earth))
    angle = (180 / np.pi) * np.arccos(
        (B_x_per * B_earth_cable_x + B_y_per * B_earth_cable_y + B_z_per * B_earth_cable_z) / (B_earth * Bnorm_per))
    return log_ratio, angle
