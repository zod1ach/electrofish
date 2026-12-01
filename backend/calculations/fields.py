"""
Field solutions for the three-helix cable model.

Direct port of the MATLAB routines (``B_three_helices.m``, ``A_three_helices.m``,
``E_three_helices_armour.m`` and friends). The formulae are NOT to be simplified.

PERFORMANCE NOTE
    Every component series below evaluates the *same* modified Bessel functions
    and the *same* ``sin``/``cos`` of ``n*(phi0k - phi + Omega*z)`` repeatedly:
    once per current, once per component, and once per call. On a 200x200 grid
    with N_calc = 10 the armoured E field alone cost ~190 array-sized ``kv``
    evaluations.

    ``_HelixTerms`` (and its armoured subclass) memoises those per-harmonic
    invariants for the duration of one top-level call, and the top-level
    ``B_/A_/E_`` entry points build one cache and share it across the three
    components.

    It is a pure cache, not a rewrite: every argument expression is formed
    exactly as in the direct port (``m * r * Omega`` with the same ``m``,
    ``m * (phi0k - phi + Omega*z)`` with the same ``m``) and every product is
    formed in the same order, so the returned floats are bit-for-bit what
    un-memoised code produces. The golden fixtures in
    ``backend/tests/test_physics_golden.py`` are the proof — a failure there
    means a change altered the physics and must be fixed, not regenerated.

MATLAB_UPDATED
    The port follows the group's updated MATLAB set (``MATLAB_Updated/``),
    including the non-magnetic electric field E = -grad V - jωA
    (``E_three_helices_nonmag``, ``V*_three_helices_nonmag``, ``a_n_nonmag``);
    the armour model lives in ``armour.py``. Every component is checked against an independent
    transliteration of the .m files by ``tests/test_matlab_updated_parity.py``.
"""

import numpy as np
from scipy.special import iv, kv

from .armour import armour_reduction_factor_n

# Constants
mu0 = 4 * np.pi * 1e-7


# ── Per-call memo of the per-harmonic invariants ───────────────────────────

class _HelixTerms:
    """Cache of the terms the three vector components share, for one call.

    Nothing here changes a formula. ``iv_min(order, m)`` returns exactly
    ``iv(order, m * r_min * Omega)``, ``sin(k, m)`` returns exactly
    ``np.sin(m * (phi0k - phi + Omega * z))``, and so on. Multiplying by the
    literal ``1`` where the original expression had no multiplier is exact in
    IEEE-754, so ``iv_min(0, 1)`` is bit-identical to ``iv(0, r_min * Omega)``.
    """

    __slots__ = (
        "r", "phi", "z", "a", "Omega", "r_min", "r_max", "_phi0",
        "_base", "_sin", "_cos",
        "_iv_min", "_kv_max", "_iv_a", "_kv_r", "_iv_sum_min", "_iv_sum_a",
    )

    def __init__(self, r, phi, z, a, Omega, phi01, phi02, phi03):
        self.r = r
        self.phi = phi
        self.z = z
        self.a = a
        self.Omega = Omega
        self.r_min = np.minimum(r, a)
        self.r_max = np.maximum(r, a)
        self._phi0 = (phi01, phi02, phi03)
        self._base = {}
        self._sin = {}
        self._cos = {}
        self._iv_min = {}
        self._kv_max = {}
        self._iv_a = {}
        self._kv_r = {}
        self._iv_sum_min = {}
        self._iv_sum_a = {}

    # -- phase: m * (phi0k - phi + Omega*z) --------------------------------

    def _phase(self, k):
        if k not in self._base:
            self._base[k] = self._phi0[k] - self.phi + self.Omega * self.z
        return self._base[k]

    def sin(self, k, m):
        """``np.sin(m * (phi0k - phi + Omega * z))`` for current index k."""
        key = (k, m)
        if key not in self._sin:
            self._sin[key] = np.sin(m * self._phase(k))
        return self._sin[key]

    def cos(self, k, m):
        """``np.cos(m * (phi0k - phi + Omega * z))`` for current index k."""
        key = (k, m)
        if key not in self._cos:
            self._cos[key] = np.cos(m * self._phase(k))
        return self._cos[key]

    # -- Bessel functions ---------------------------------------------------

    def iv_min(self, order, m):
        """``iv(order, m * r_min * Omega)``"""
        key = (order, m)
        if key not in self._iv_min:
            self._iv_min[key] = iv(order, m * self.r_min * self.Omega)
        return self._iv_min[key]

    def kv_max(self, order, m):
        """``kv(order, m * r_max * Omega)``"""
        key = (order, m)
        if key not in self._kv_max:
            self._kv_max[key] = kv(order, m * self.r_max * self.Omega)
        return self._kv_max[key]

    def iv_a(self, order, m):
        """``iv(order, m * a * Omega)`` — the helix radius, always a scalar."""
        key = (order, m)
        if key not in self._iv_a:
            self._iv_a[key] = iv(order, m * self.a * self.Omega)
        return self._iv_a[key]

    def kv_r(self, order, m):
        """``kv(order, m * r * Omega)`` — the field point, no min/max clamp."""
        key = (order, m)
        if key not in self._kv_r:
            self._kv_r[key] = kv(order, m * self.r * self.Omega)
        return self._kv_r[key]

    # -- the recurring 0.5*(I_{n-1} + I_{n+1}) combination -------------------

    def iv_sum_min(self, n):
        """``0.5 * (iv(n-1, n*r_min*Omega) + iv(n+1, n*r_min*Omega))``"""
        if n not in self._iv_sum_min:
            self._iv_sum_min[n] = 0.5 * (self.iv_min(n - 1, n) + self.iv_min(n + 1, n))
        return self._iv_sum_min[n]

    def iv_sum_a(self, n):
        """``0.5 * (iv(n-1, n*a*Omega) + iv(n+1, n*a*Omega))``"""
        if n not in self._iv_sum_a:
            self._iv_sum_a[n] = 0.5 * (self.iv_a(n - 1, n) + self.iv_a(n + 1, n))
        return self._iv_sum_a[n]


class _ArmourTerms(_HelixTerms):
    """``_HelixTerms`` plus the armour reduction factor and the ``a_n`` coefficients.

    ``armour_reduction_factor_n`` is a scalar function of ``n`` alone (given
    the armour geometry), yet the un-hoisted code called it once per harmonic
    in each of the six armoured component series, and three more times per
    harmonic inside each of the three ``V`` series via ``a_n``.
    """

    __slots__ = ("_armour_args", "_armour", "_a_n")

    def __init__(self, r, phi, z, a, Omega, phi01, phi02, phi03,
                 N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma):
        super().__init__(r, phi, z, a, Omega, phi01, phi02, phi03)
        self._armour_args = (N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma)
        self._armour = {}
        self._a_n = {}

    def armour(self, n):
        """``armour_reduction_factor_n(..., n, Omega)`` — scalar, memoised on n."""
        if n not in self._armour:
            N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma = self._armour_args
            self._armour[n] = armour_reduction_factor_n(
                N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, mu0, n, self.Omega
            )
        return self._armour[n]

    def a_n(self, k, n, I, f, r_AC):
        """``a_n(f, I_k, a, n, r_AC, Omega, ...)`` — memoised on (current, harmonic)."""
        key = (k, n)
        if key not in self._a_n:
            N, d_f, d_A, p_A, p_c, t, lay_factor, f_a, mu_r, sigma = self._armour_args
            self._a_n[key] = a_n(
                f, I, self.a, n, r_AC, self.Omega,
                N, d_f, d_A, p_A, p_c, t, lay_factor, mu_r, sigma,
                armour_reduction_n=self.armour(n),
            )
        return self._a_n[key]


def a_n(f, I, a, n, r_AC, Omega, N, d_f, d_A, p_A, p_c, t, lay_factor, mu_r, sigma,
        armour_reduction_n=None):
    """
    Calculate coefficient a_n.
    Port of a_n.m

    ``armour_reduction_n`` is an optional pre-computed value for this harmonic;
    when omitted it is computed here, exactly as a_n.m does.
    """
    omega = 2 * np.pi * f

    if armour_reduction_n is None:
        armour_reduction_n = armour_reduction_factor_n(N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, mu0, n, Omega)

    kv_minus = kv(n - 1, n * r_AC * Omega)
    kv_plus = kv(n + 1, n * r_AC * Omega)

    dA_part = armour_reduction_n * 1j * omega * ((mu0 * I) / (2 * np.pi)) * a * (
        iv(n - 1, n * a * Omega) * kv_minus -
        iv(n + 1, n * a * Omega) * kv_plus
    )

    dV_part = -n * 0.5 * (kv_minus + kv_plus)

    a_n_val = dA_part / dV_part
    return a_n_val

def B_three_helices(x, y, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc):
    """
    Calculate Magnetic Field (B) for three helices.
    Port of B_three_helices.m
    """
    r = np.sqrt(x**2 + y**2)
    phi = np.mod(np.arctan2(y, x) + 2 * np.pi, 2 * np.pi)
    return B_three_helices_rphi(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc)


def B_three_helices_rphi(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc):
    """``B_three_helices`` from cylindrical coordinates.

    ``r`` and ``phi`` may be any broadcastable shapes: a polar mesh passes
    ``(1, n_r)`` and ``(n_theta, 1)`` so every Bessel function is evaluated
    once per ring and every trig term once per angle. The arithmetic per node
    is exactly that of the Cartesian entry point.
    """

    terms = _HelixTerms(r, phi, z, a, Omega, phi01, phi02, phi03)

    Br = _Br_three_helices(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, terms)
    Bphi = _Bphi_three_helices(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, terms)
    Bz = _Bz_three_helices(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, terms)

    B_norm = np.sqrt(np.abs(Br)**2 + np.abs(Bphi)**2 + np.abs(Bz)**2)
    return Br, Bphi, Bz, B_norm

def _Br_three_helices(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, terms=None):
    """Port of Br_three_helices.m"""
    if terms is None:
        terms = _HelixTerms(r, phi, z, a, Omega, phi01, phi02, phi03)

    infinite_sum_term = 0

    for n in range(1, N_calc + 1):
        besseli_term = terms.iv_sum_min(n)
        besselk_term = -0.5 * (terms.kv_max(n - 1, n) + terms.kv_max(n + 1, n))

        term1 = I1 * n * besseli_term * besselk_term * terms.sin(0, n)
        term2 = I2 * n * besseli_term * besselk_term * terms.sin(1, n)
        term3 = I3 * n * besseli_term * besselk_term * terms.sin(2, n)

        infinite_sum_term += term1 + term2 + term3

    Br = -(mu0 * a * Omega**2 / np.pi) * infinite_sum_term
    return Br

def _Bphi_three_helices(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, terms=None):
    """Port of Bphi_three_helices.m"""
    if terms is None:
        terms = _HelixTerms(r, phi, z, a, Omega, phi01, phi02, phi03)

    first_term = I1 / 2 + I2 / 2 + I3 / 2
    infinite_sum_term = 0

    for n in range(1, N_calc + 1):
        besseli_term = terms.iv_sum_min(n)
        besselk_term = terms.kv_max(n, n)

        term1 = I1 * a * Omega * n * besseli_term * besselk_term * terms.cos(0, n)
        term2 = I2 * a * Omega * n * besseli_term * besselk_term * terms.cos(1, n)
        term3 = I3 * a * Omega * n * besseli_term * besselk_term * terms.cos(2, n)

        infinite_sum_term += term1 + term2 + term3

    # Handle r=0 case to avoid division by zero (though typically r > r_AC)
    # With iv(r_min), the infinite_sum_term should be proportional to r for n=1, so sum/r is finite.
    # But we need to be careful with 1/r.
    with np.errstate(divide='ignore', invalid='ignore'):
        Bphi = (mu0 / (np.pi * r)) * (first_term + infinite_sum_term)
        Bphi = np.nan_to_num(Bphi, posinf=0, neginf=0) # Replace infinity at r=0 with 0 (or appropriate limit)

    return Bphi

def _Bz_three_helices(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, terms=None):
    """Port of Bz_three_helices.m"""
    if terms is None:
        terms = _HelixTerms(r, phi, z, a, Omega, phi01, phi02, phi03)

    infinite_sum_term = 0

    for n in range(1, N_calc + 1):
        besseli_term = terms.iv_sum_min(n)
        besselk_term = terms.kv_max(n, n)

        term1 = I1 * n * besseli_term * besselk_term * terms.cos(0, n)
        term2 = I2 * n * besseli_term * besselk_term * terms.cos(1, n)
        term3 = I3 * n * besseli_term * besselk_term * terms.cos(2, n)

        infinite_sum_term += term1 + term2 + term3

    Bz = -(mu0 / np.pi) * a * Omega**2 * infinite_sum_term
    return Bz

def A_three_helices(x, y, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc):
    """
    Calculate Vector Potential (A) for three helices.
    Port of A_three_helices.m
    """
    r = np.sqrt(x**2 + y**2)
    phi = np.mod(np.arctan2(y, x) + 2 * np.pi, 2 * np.pi)

    terms = _HelixTerms(r, phi, z, a, Omega, phi01, phi02, phi03)

    Ar = _Ar_three_helices(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, terms)
    Aphi = _Aphi_three_helices(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, terms)
    Az = _Az_three_helices(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, terms)

    A_norm = np.sqrt(np.abs(Ar)**2 + np.abs(Aphi)**2 + np.abs(Az)**2)
    return Ar, Aphi, Az, A_norm

def _Ar_three_helices(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, terms=None):
    """Port of Ar_three_helices.m"""
    if terms is None:
        terms = _HelixTerms(r, phi, z, a, Omega, phi01, phi02, phi03)

    # n = 0 term. The Bessel pair takes (r_min, r_max), not (a, r): I_0 must be
    # evaluated at the smaller radius and K_0 at the larger one for the series
    # to converge on both sides of the helix radius a.
    iv0, kv0 = terms.iv_min(0, 1), terms.kv_max(0, 1)
    first_term = (
        I1 * iv0 * kv0 * terms.sin(0, 1) +
        I2 * iv0 * kv0 * terms.sin(1, 1) +
        I3 * iv0 * kv0 * terms.sin(2, 1)
    )

    iv1, kv1 = terms.iv_min(1, 2), terms.kv_max(1, 2)
    second_term = (
        I1 * iv1 * kv1 * terms.sin(0, 2) +
        I2 * iv1 * kv1 * terms.sin(1, 2) +
        I3 * iv1 * kv1 * terms.sin(2, 2)
    )

    infinite_sum_term = 0
    for n in range(2, N_calc + 1):
        iv_up, kv_up = terms.iv_min(n, n + 1), terms.kv_max(n, n + 1)
        iv_dn, kv_dn = terms.iv_min(n, n - 1), terms.kv_max(n, n - 1)
        term1 = (
            I1 * iv_up * kv_up * terms.sin(0, n + 1) -
            I1 * iv_dn * kv_dn * terms.sin(0, n - 1)
        )
        term2 = (
            I2 * iv_up * kv_up * terms.sin(1, n + 1) -
            I2 * iv_dn * kv_dn * terms.sin(1, n - 1)
        )
        term3 = (
            I3 * iv_up * kv_up * terms.sin(2, n + 1) -
            I3 * iv_dn * kv_dn * terms.sin(2, n - 1)
        )
        infinite_sum_term += term1 + term2 + term3

    Ar = -(mu0 * a * Omega / (2 * np.pi)) * (first_term + second_term + infinite_sum_term)
    return Ar

def _Aphi_three_helices(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, terms=None):
    """Port of Aphi_three_helices.m"""
    if terms is None:
        terms = _HelixTerms(r, phi, z, a, Omega, phi01, phi02, phi03)

    first_term = I1 * a / (2 * r) + I2 * a / (2 * r) + I3 * a / (2 * r)

    iv0, kv0 = terms.iv_min(0, 1), terms.kv_max(0, 1)
    second_term = (
        I1 * iv0 * kv0 * terms.cos(0, 1) +
        I2 * iv0 * kv0 * terms.cos(1, 1) +
        I3 * iv0 * kv0 * terms.cos(2, 1)
    )

    iv1, kv1 = terms.iv_min(1, 2), terms.kv_max(1, 2)
    third_term = (
        I1 * iv1 * kv1 * terms.cos(0, 2) +
        I2 * iv1 * kv1 * terms.cos(1, 2) +
        I3 * iv1 * kv1 * terms.cos(2, 2)
    )

    infinite_sum_term = 0
    for n in range(2, N_calc + 1):
        iv_up, kv_up = terms.iv_min(n, n + 1), terms.kv_max(n, n + 1)
        iv_dn, kv_dn = terms.iv_min(n, n - 1), terms.kv_max(n, n - 1)
        term1 = (
            I1 * iv_up * kv_up * terms.cos(0, n + 1) +
            I1 * iv_dn * kv_dn * terms.cos(0, n - 1)
        )
        term2 = (
            I2 * iv_up * kv_up * terms.cos(1, n + 1) +
            I2 * iv_dn * kv_dn * terms.cos(1, n - 1)
        )
        term3 = (
            I3 * iv_up * kv_up * terms.cos(2, n + 1) +
            I3 * iv_dn * kv_dn * terms.cos(2, n - 1)
        )
        infinite_sum_term += term1 + term2 + term3

    # Handle 1/r singularity in first_term if needed, but usually sum(I)=0
    with np.errstate(divide='ignore', invalid='ignore'):
        Aphi = (mu0 * a * Omega / (2 * np.pi)) * (first_term + second_term + third_term + infinite_sum_term)
        Aphi = np.nan_to_num(Aphi, posinf=0, neginf=0)

    return Aphi

def _Az_three_helices(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, terms=None):
    """Port of Az_three_helices.m"""
    if terms is None:
        terms = _HelixTerms(r, phi, z, a, Omega, phi01, phi02, phi03)

    bessel_function_term = 0 # As per MATLAB code

    infinite_sum_term = 0
    for n in range(1, N_calc + 1):
        iv_n, kv_n = terms.iv_min(n, n), terms.kv_max(n, n)
        term1 = 2 * I1 * iv_n * kv_n * terms.cos(0, n)
        term2 = 2 * I2 * iv_n * kv_n * terms.cos(1, n)
        term3 = 2 * I3 * iv_n * kv_n * terms.cos(2, n)

        infinite_sum_term += term1 + term2 + term3

    Az = (mu0 / (2 * np.pi)) * (bessel_function_term + infinite_sum_term)
    return Az


# ── Non-magnetic electric field (MATLAB_Updated) ────────────────────────────
#
# E = -grad V - jωA. Besides -jωA, the field carries the gradient of a scalar
# potential V whose coefficients a_n are fixed at the cable surface r_AC
# (a_n_nonmag.m), exactly as for the armoured E field. With -jωA alone (the
# earlier MATLAB set) the non-magnetic |E| reads ~7 % high at the default
# cable (see docs/models.md §1).

class _NonmagTerms(_HelixTerms):
    """``_HelixTerms`` plus the non-magnetic ``a_n`` coefficients, memoised."""

    __slots__ = ("_a_n",)

    def __init__(self, r, phi, z, a, Omega, phi01, phi02, phi03):
        super().__init__(r, phi, z, a, Omega, phi01, phi02, phi03)
        self._a_n = {}

    def a_n(self, k, n, I, f, r_AC):
        """``a_n_nonmag(f, I_k, a, n, r_AC, Omega)`` — memoised on (current, harmonic)."""
        key = (k, n)
        if key not in self._a_n:
            self._a_n[key] = a_n_nonmag(f, I, self.a, n, r_AC, self.Omega)
        return self._a_n[key]


def a_n_nonmag(f, I, a, n, r_AC, Omega):
    """
    Scalar-potential coefficient a_n for the non-magnetic cable.
    Port of a_n_nonmag.m
    """
    omega = 2 * np.pi * f

    kv_minus = kv(n - 1, n * r_AC * Omega)
    kv_plus = kv(n + 1, n * r_AC * Omega)

    # MATLAB: dA_part = 1i*omega*((mu0*I)/(2*pi))*a*(besseli(n-1,n*a*Omega)*besselk(n-1, n*r_AC*Omega)
    #                   - besseli(n+1,n*a*Omega)*besselk(n+1,n*r_AC*Omega));
    dA_part = 1j * omega * ((mu0 * I) / (2 * np.pi)) * a * (
        iv(n - 1, n * a * Omega) * kv_minus -
        iv(n + 1, n * a * Omega) * kv_plus
    )

    # MATLAB: dV_part = -n*0.5*(besselk(n-1, n*r_AC*Omega)+besselk(n+1, n*r_AC*Omega));
    dV_part = -n * 0.5 * (kv_minus + kv_plus)

    return dA_part / dV_part


def _nonmag_terms(terms, r, phi, z, a, Omega, phi01, phi02, phi03):
    """Return the shared cache, building a private one if none was passed in."""
    if terms is None:
        return _NonmagTerms(r, phi, z, a, Omega, phi01, phi02, phi03)
    return terms


def Vr_three_helices_nonmag(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC, terms=None):
    """Port of Vr_three_helices_nonmag.m"""
    terms = _nonmag_terms(terms, r, phi, z, a, Omega, phi01, phi02, phi03)

    infinite_sum_term = 0
    for n in range(1, N_calc + 1):
        a_n_1 = terms.a_n(0, n, I1, f, r_AC)
        a_n_2 = terms.a_n(1, n, I2, f, r_AC)
        a_n_3 = terms.a_n(2, n, I3, f, r_AC)

        bessel_term = 0.5 * (terms.kv_r(n - 1, n) + terms.kv_r(n + 1, n))

        term1 = a_n_1 * n * Omega * bessel_term * terms.sin(0, n)
        term2 = a_n_2 * n * Omega * bessel_term * terms.sin(1, n)
        term3 = a_n_3 * n * Omega * bessel_term * terms.sin(2, n)

        infinite_sum_term += term1 + term2 + term3

    # the minus sign from the derivative of besselk is already included
    Vr = infinite_sum_term
    return Vr


def Vphi_three_helices_nonmag(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC, terms=None):
    """Port of Vphi_three_helices_nonmag.m"""
    terms = _nonmag_terms(terms, r, phi, z, a, Omega, phi01, phi02, phi03)

    infinite_sum_term = 0
    for n in range(1, N_calc + 1):
        a_n_1 = terms.a_n(0, n, I1, f, r_AC)
        a_n_2 = terms.a_n(1, n, I2, f, r_AC)
        a_n_3 = terms.a_n(2, n, I3, f, r_AC)

        bessel_term = terms.kv_r(n, n)

        term1 = (1 / r) * a_n_1 * n * bessel_term * terms.cos(0, n)
        term2 = (1 / r) * a_n_2 * n * bessel_term * terms.cos(1, n)
        term3 = (1 / r) * a_n_3 * n * bessel_term * terms.cos(2, n)

        infinite_sum_term += term1 + term2 + term3

    Vphi = infinite_sum_term
    return Vphi


def Vz_three_helices_nonmag(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC, terms=None):
    """Port of Vz_three_helices_nonmag.m"""
    terms = _nonmag_terms(terms, r, phi, z, a, Omega, phi01, phi02, phi03)

    infinite_sum_term = 0
    for n in range(1, N_calc + 1):
        a_n_1 = terms.a_n(0, n, I1, f, r_AC)
        a_n_2 = terms.a_n(1, n, I2, f, r_AC)
        a_n_3 = terms.a_n(2, n, I3, f, r_AC)

        bessel_term = terms.kv_r(n, n)

        term1 = -a_n_1 * n * Omega * bessel_term * terms.cos(0, n)
        term2 = -a_n_2 * n * Omega * bessel_term * terms.cos(1, n)
        term3 = -a_n_3 * n * Omega * bessel_term * terms.cos(2, n)

        infinite_sum_term += term1 + term2 + term3

    Vz = infinite_sum_term
    return Vz


def E_three_helices_nonmag(x, y, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC):
    """
    Electric field (E) for three helices without magnetic armour.
    Port of E_three_helices_nonmag.m:  E = -grad V - jωA.
    """
    r = np.sqrt(x**2 + y**2)
    phi = np.mod(np.arctan2(y, x) + 2 * np.pi, 2 * np.pi)
    return E_three_helices_nonmag_rphi(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC)


def E_three_helices_nonmag_rphi(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC):
    """``E_three_helices_nonmag`` from cylindrical coordinates.

    ``r`` and ``phi`` may be any broadcastable shapes: a polar mesh passes
    ``(1, n_r)`` and ``(n_theta, 1)`` so every Bessel function is evaluated
    once per ring and every trig term once per angle. The arithmetic per node
    is exactly that of the Cartesian entry point.
    """

    # One cache for all six series: V and A share every Bessel and trig term.
    terms = _NonmagTerms(r, phi, z, a, Omega, phi01, phi02, phi03)

    Vr = Vr_three_helices_nonmag(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC, terms)
    Ar = _Ar_three_helices(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, terms)
    Er = Vr - 1j * 2 * np.pi * f * Ar

    Vphi = Vphi_three_helices_nonmag(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC, terms)
    Aphi = _Aphi_three_helices(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, terms)
    Ephi = Vphi - 1j * 2 * np.pi * f * Aphi

    Vz = Vz_three_helices_nonmag(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC, terms)
    Az = _Az_three_helices(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, terms)
    Ez = Vz - 1j * 2 * np.pi * f * Az

    E_norm = np.sqrt(np.abs(Er)**2 + np.abs(Ephi)**2 + np.abs(Ez)**2)
    return Er, Ephi, Ez, E_norm


def B_three_helices_armour(x, y, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma):
    """
    Calculate Magnetic Field (B) for three helices with armour.
    Port of B_three_helices_armour.m
    """
    r = np.sqrt(x**2 + y**2)
    phi = np.mod(np.arctan2(y, x) + 2 * np.pi, 2 * np.pi)
    return B_three_helices_armour_rphi(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma)


def B_three_helices_armour_rphi(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma):
    """``B_three_helices_armour`` from cylindrical coordinates.

    ``r`` and ``phi`` may be any broadcastable shapes: a polar mesh passes
    ``(1, n_r)`` and ``(n_theta, 1)`` so every Bessel function is evaluated
    once per ring and every trig term once per angle. The arithmetic per node
    is exactly that of the Cartesian entry point.
    """

    terms = _ArmourTerms(r, phi, z, a, Omega, phi01, phi02, phi03,
                         N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma)

    Br = _Br_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, terms)
    Bphi = _Bphi_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, terms)
    Bz = _Bz_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, terms)

    B_norm = np.sqrt(np.abs(Br)**2 + np.abs(Bphi)**2 + np.abs(Bz)**2)
    return Br, Bphi, Bz, B_norm


def _armour_terms(terms, r, phi, z, a, Omega, phi01, phi02, phi03,
                  N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma):
    """Return the shared cache, building a private one if none was passed in."""
    if terms is None:
        return _ArmourTerms(r, phi, z, a, Omega, phi01, phi02, phi03,
                            N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma)
    return terms


def _Br_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, terms=None):
    """Port of Br_three_helices_armour.m"""
    terms = _armour_terms(terms, r, phi, z, a, Omega, phi01, phi02, phi03,
                          N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma)

    infinite_sum_term = 0
    for n in range(1, N_calc + 1):
        armour_reduction_n = terms.armour(n)

        besseli_term = terms.iv_sum_a(n)
        besselk_term = -0.5 * (terms.kv_r(n - 1, n) + terms.kv_r(n + 1, n))

        term1 = armour_reduction_n * (I1 * n * besseli_term * besselk_term * terms.sin(0, n))
        term2 = armour_reduction_n * (I2 * n * besseli_term * besselk_term * terms.sin(1, n))
        term3 = armour_reduction_n * (I3 * n * besseli_term * besselk_term * terms.sin(2, n))

        infinite_sum_term += term1 + term2 + term3

    Br = -(mu0 * a * Omega**2 / np.pi) * infinite_sum_term
    return Br

def _Bphi_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, terms=None):
    """Port of Bphi_three_helices_armour.m"""
    terms = _armour_terms(terms, r, phi, z, a, Omega, phi01, phi02, phi03,
                          N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma)

    first_term = I1 / 2 + I2 / 2 + I3 / 2
    infinite_sum_term = 0

    for n in range(1, N_calc + 1):
        armour_reduction_n = terms.armour(n)

        besseli_term = terms.iv_sum_a(n)
        besselk_term = terms.kv_r(n, n)

        term1 = armour_reduction_n * (I1 * a * Omega * n * besseli_term * besselk_term * terms.cos(0, n))
        term2 = armour_reduction_n * (I2 * a * Omega * n * besseli_term * besselk_term * terms.cos(1, n))
        term3 = armour_reduction_n * (I3 * a * Omega * n * besseli_term * besselk_term * terms.cos(2, n))

        infinite_sum_term += term1 + term2 + term3

    Bphi = (mu0 / (np.pi * r)) * (first_term + infinite_sum_term)
    return Bphi

def _Bz_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, terms=None):
    """Port of Bz_three_helices_armour.m"""
    terms = _armour_terms(terms, r, phi, z, a, Omega, phi01, phi02, phi03,
                          N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma)

    infinite_sum_term = 0
    for n in range(1, N_calc + 1):
        armour_reduction_n = terms.armour(n)

        besseli_term = terms.iv_sum_a(n)
        besselk_term = terms.kv_r(n, n)

        term1 = armour_reduction_n * (I1 * n * besseli_term * besselk_term * terms.cos(0, n))
        term2 = armour_reduction_n * (I2 * n * besseli_term * besselk_term * terms.cos(1, n))
        term3 = armour_reduction_n * (I3 * n * besseli_term * besselk_term * terms.cos(2, n))

        infinite_sum_term += term1 + term2 + term3

    Bz = -(mu0 / np.pi) * a * Omega**2 * infinite_sum_term
    return Bz

def A_three_helices_armour(x, y, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma):
    """
    Calculate Vector Potential (A) for three helices with armour.
    Port of A_three_helices_armour.m
    """
    r = np.sqrt(x**2 + y**2)
    phi = np.mod(np.arctan2(y, x) + 2 * np.pi, 2 * np.pi)

    terms = _ArmourTerms(r, phi, z, a, Omega, phi01, phi02, phi03,
                         N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma)

    Ar = _Ar_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, terms)
    Aphi = _Aphi_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, terms)
    Az = _Az_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, terms)

    A_norm = np.sqrt(np.abs(Ar)**2 + np.abs(Aphi)**2 + np.abs(Az)**2)
    return Ar, Aphi, Az, A_norm

def _Ar_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, terms=None):
    """Port of Ar_three_helices_armour.m"""
    terms = _armour_terms(terms, r, phi, z, a, Omega, phi01, phi02, phi03,
                          N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma)

    infinite_sum_term = 0
    for n in range(1, N_calc + 1):
        armour_reduction_n = terms.armour(n)

        iv_dn, kv_dn = terms.iv_a(n - 1, n), terms.kv_r(n - 1, n)
        iv_up, kv_up = terms.iv_a(n + 1, n), terms.kv_r(n + 1, n)
        sin1, sin2, sin3 = terms.sin(0, n), terms.sin(1, n), terms.sin(2, n)

        term1 = armour_reduction_n * (I1 * iv_dn * kv_dn * sin1)
        term2 = -armour_reduction_n * (I1 * iv_up * kv_up * sin1)

        term3 = armour_reduction_n * (I2 * iv_dn * kv_dn * sin2)
        term4 = -armour_reduction_n * (I2 * iv_up * kv_up * sin2)

        term5 = armour_reduction_n * (I3 * iv_dn * kv_dn * sin3)
        term6 = -armour_reduction_n * (I3 * iv_up * kv_up * sin3)

        infinite_sum_term += term1 + term2 + term3 + term4 + term5 + term6

    Ar = -(mu0 * a * Omega / (2 * np.pi)) * infinite_sum_term
    return Ar

def _Aphi_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, terms=None):
    """Port of Aphi_three_helices_armour.m"""
    terms = _armour_terms(terms, r, phi, z, a, Omega, phi01, phi02, phi03,
                          N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma)

    first_term = I1 * a / (2 * r) + I2 * a / (2 * r) + I3 * a / (2 * r)

    infinite_sum_term = 0
    for n in range(1, N_calc + 1):
        armour_reduction_n = terms.armour(n)

        iv_dn, kv_dn = terms.iv_a(n - 1, n), terms.kv_r(n - 1, n)
        iv_up, kv_up = terms.iv_a(n + 1, n), terms.kv_r(n + 1, n)
        cos1, cos2, cos3 = terms.cos(0, n), terms.cos(1, n), terms.cos(2, n)

        term1 = armour_reduction_n * (I1 * iv_dn * kv_dn * cos1)
        term2 = armour_reduction_n * (I1 * iv_up * kv_up * cos1)

        term3 = armour_reduction_n * (I2 * iv_dn * kv_dn * cos2)
        term4 = armour_reduction_n * (I2 * iv_up * kv_up * cos2)

        term5 = armour_reduction_n * (I3 * iv_dn * kv_dn * cos3)
        term6 = armour_reduction_n * (I3 * iv_up * kv_up * cos3)

        infinite_sum_term += term1 + term2 + term3 + term4 + term5 + term6

    Aphi = (mu0 * a * Omega / (2 * np.pi)) * (first_term + infinite_sum_term)
    return Aphi

def _Az_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, terms=None):
    """Port of Az_three_helices_armour.m"""
    terms = _armour_terms(terms, r, phi, z, a, Omega, phi01, phi02, phi03,
                          N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma)

    bessel_function_term = 0

    infinite_sum_term = 0
    for n in range(1, N_calc + 1):
        armour_reduction_n = terms.armour(n)

        iv_n, kv_n = terms.iv_a(n, n), terms.kv_r(n, n)

        term1 = armour_reduction_n * (2 * I1 * iv_n * kv_n * terms.cos(0, n))
        term2 = armour_reduction_n * (2 * I2 * iv_n * kv_n * terms.cos(1, n))
        term3 = armour_reduction_n * (2 * I3 * iv_n * kv_n * terms.cos(2, n))

        infinite_sum_term += term1 + term2 + term3

    Az = (mu0 / (2 * np.pi)) * (bessel_function_term + infinite_sum_term)
    return Az

def Vr_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC, N, d_f, d_A, p_A, p_c, t, lay_factor, mu_r, sigma, terms=None):
    """Port of Vr_three_helices_armour.m"""
    terms = _armour_terms(terms, r, phi, z, a, Omega, phi01, phi02, phi03,
                          N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma)

    infinite_sum_term = 0
    for n in range(1, N_calc + 1):
        a_n_1 = terms.a_n(0, n, I1, f, r_AC)
        a_n_2 = terms.a_n(1, n, I2, f, r_AC)
        a_n_3 = terms.a_n(2, n, I3, f, r_AC)

        bessel_term = 0.5 * (terms.kv_r(n - 1, n) + terms.kv_r(n + 1, n))

        term1 = a_n_1 * n * Omega * bessel_term * terms.sin(0, n)
        term2 = a_n_2 * n * Omega * bessel_term * terms.sin(1, n)
        term3 = a_n_3 * n * Omega * bessel_term * terms.sin(2, n)

        infinite_sum_term += term1 + term2 + term3

    Vr = infinite_sum_term
    return Vr

def Vphi_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC, N, d_f, d_A, p_A, p_c, t, lay_factor, mu_r, sigma, terms=None):
    """Port of Vphi_three_helices_armour.m"""
    terms = _armour_terms(terms, r, phi, z, a, Omega, phi01, phi02, phi03,
                          N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma)

    infinite_sum_term = 0
    for n in range(1, N_calc + 1):
        a_n_1 = terms.a_n(0, n, I1, f, r_AC)
        a_n_2 = terms.a_n(1, n, I2, f, r_AC)
        a_n_3 = terms.a_n(2, n, I3, f, r_AC)

        bessel_term = terms.kv_r(n, n)

        term1 = (1 / r) * a_n_1 * n * bessel_term * terms.cos(0, n)
        term2 = (1 / r) * a_n_2 * n * bessel_term * terms.cos(1, n)
        term3 = (1 / r) * a_n_3 * n * bessel_term * terms.cos(2, n)

        infinite_sum_term += term1 + term2 + term3

    Vphi = infinite_sum_term
    return Vphi

def Vz_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC, N, d_f, d_A, p_A, p_c, t, lay_factor, mu_r, sigma, terms=None):
    """Port of Vz_three_helices_armour.m"""
    terms = _armour_terms(terms, r, phi, z, a, Omega, phi01, phi02, phi03,
                          N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma)

    infinite_sum_term = 0
    for n in range(1, N_calc + 1):
        a_n_1 = terms.a_n(0, n, I1, f, r_AC)
        a_n_2 = terms.a_n(1, n, I2, f, r_AC)
        a_n_3 = terms.a_n(2, n, I3, f, r_AC)

        bessel_term = terms.kv_r(n, n)

        term1 = -a_n_1 * n * Omega * bessel_term * terms.cos(0, n)
        term2 = -a_n_2 * n * Omega * bessel_term * terms.cos(1, n)
        term3 = -a_n_3 * n * Omega * bessel_term * terms.cos(2, n)

        infinite_sum_term += term1 + term2 + term3

    Vz = infinite_sum_term
    return Vz

def E_three_helices_armour(x, y, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, r_AC):
    """
    Calculate Electric Field (E) for three helices with armour.
    Port of E_three_helices_armour.m
    """
    r = np.sqrt(x**2 + y**2)
    phi = np.mod(np.arctan2(y, x) + 2 * np.pi, 2 * np.pi)
    return E_three_helices_armour_rphi(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, r_AC)


def E_three_helices_armour_rphi(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, r_AC):
    """``E_three_helices_armour`` from cylindrical coordinates.

    ``r`` and ``phi`` may be any broadcastable shapes: a polar mesh passes
    ``(1, n_r)`` and ``(n_theta, 1)`` so every Bessel function is evaluated
    once per ring and every trig term once per angle. The arithmetic per node
    is exactly that of the Cartesian entry point.
    """

    # One cache for all six series: V and A share every Bessel and trig term.
    terms = _ArmourTerms(r, phi, z, a, Omega, phi01, phi02, phi03,
                         N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma)

    Vr = Vr_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC, N, d_f, d_A, p_A, p_c, t, lay_factor, mu_r, sigma, terms)
    Ar = _Ar_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, terms)
    Er = Vr - 1j * 2 * np.pi * f * Ar

    Vphi = Vphi_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC, N, d_f, d_A, p_A, p_c, t, lay_factor, mu_r, sigma, terms)
    Aphi = _Aphi_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, terms)
    Ephi = Vphi - 1j * 2 * np.pi * f * Aphi

    Vz = Vz_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, f, r_AC, N, d_f, d_A, p_A, p_c, t, lay_factor, mu_r, sigma, terms)
    Az = _Az_three_helices_armour(r, phi, z, a, Omega, phi01, phi02, phi03, I1, I2, I3, N_calc, N, d_f, d_A, p_A, p_c, t, lay_factor, f, mu_r, sigma, terms)
    Ez = Vz - 1j * 2 * np.pi * f * Az

    E_norm = np.sqrt(np.abs(Er)**2 + np.abs(Ephi)**2 + np.abs(Ez)**2)
    return Er, Ephi, Ez, E_norm
