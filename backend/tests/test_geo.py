"""Guards on `calculations.geo` — the backend's single spherical-distance code.

Why this file exists: converting degrees to metres with a flat factor
(``* 111000``) and no ``cos(latitude)`` overstates an east-west leg at 51 N by
about 59 % in a number the user exports. `calculations/geo.py` is the one
implementation that gets this right, and `api/batch_generation.py`'s haversine
is a thin wrapper around it; the alias test below holds the two together so
the same maths cannot exist twice and drift.

These are plain spherical geometry, not part of the MATLAB port: unlike the
golden physics fixtures, the numbers here can be checked against any chart.
"""

import math

import numpy as np
import pytest

from api import batch_generation
from calculations import geo

# ── Known separations ───────────────────────────────────────────────

def test_a_published_city_pair_comes_out_at_the_charted_distance() -> None:
    """London (51.5074 N, 0.1278 W) to Paris (48.8566 N, 2.3522 E).

    The great-circle separation of these two coordinate pairs is ~343.6 km.
    Tolerance 0.5 % — comfortably inside the spherical-Earth approximation's
    own error (a few parts in a thousand) and far tighter than any plausible
    formula or radius mistake.
    """
    km = geo.haversine_km(51.5074, -0.1278, 48.8566, 2.3522)
    assert km == pytest.approx(343.6, rel=5e-3)


def test_a_degenerate_pair_is_exactly_zero() -> None:
    """Identical points give 0, not a tiny negative or a NaN.

    The clip inside `haversine_m` exists for this: floating-point round-off can
    push the half-chord term a hair outside [0, 1], and `arcsin` of 1.0000001
    is NaN — which would then poison a whole cumulative route.
    """
    assert geo.haversine_m(51.0, 1.0, 51.0, 1.0) == 0.0
    assert geo.haversine_km(-33.8688, 151.2093, -33.8688, 151.2093) == 0.0
    assert float(geo.cumulative_distance_m([1.0], [51.0])[0]) == 0.0


def test_an_east_west_leg_at_51n_is_not_the_naive_flat_factor() -> None:
    """The error this module exists to prevent.

    One degree of longitude spans ~111.2 km at the equator but only ~70.0 km at
    51 N, because the parallels shrink by cos(latitude). A flat factor applies
    111 km/degree everywhere. Assert both the correct value and the fact that
    the flat answer is ~59 % too long, so a future edit that quietly drops the
    cosine fails here with an explanation rather than a bare number mismatch.
    """
    naive_flat_km = 111.0
    at_51 = geo.haversine_km(51.0, 0.0, 51.0, 1.0)
    at_equator = geo.haversine_km(0.0, 0.0, 0.0, 1.0)

    assert at_51 == pytest.approx(69.98, rel=1e-3)
    assert at_equator == pytest.approx(111.195, rel=1e-3)
    assert at_51 == pytest.approx(at_equator * math.cos(math.radians(51.0)), rel=2e-3)

    overstatement = naive_flat_km / at_51 - 1.0
    assert overstatement == pytest.approx(0.586, abs=0.01)


def test_north_south_legs_do_not_shrink_with_latitude() -> None:
    """The cosine applies to longitude only — a degree of latitude is ~111.2 km
    everywhere. A cosine applied to the wrong term would pass the test above
    and fail here."""
    near_equator = geo.haversine_km(0.0, 0.0, 1.0, 0.0)
    far_north = geo.haversine_km(51.0, 0.0, 52.0, 0.0)
    assert near_equator == pytest.approx(111.195, rel=1e-3)
    assert far_north == pytest.approx(near_equator, rel=1e-6)


# ── Extremes ────────────────────────────────────────────────────────

def test_antipodal_and_pole_to_pole_are_half_the_circumference() -> None:
    """Half a great circle is pi * R, ~20015 km. This is where the naive
    law-of-cosines form loses precision and where an unclipped arcsin returns
    NaN, so it is worth pinning exactly."""
    half_circumference = math.pi * geo.EARTH_RADIUS_KM

    assert geo.haversine_km(0.0, 0.0, 0.0, 180.0) == pytest.approx(half_circumference, rel=1e-9)
    assert geo.haversine_km(-90.0, 0.0, 90.0, 0.0) == pytest.approx(half_circumference, rel=1e-9)
    assert math.isfinite(geo.haversine_km(0.0, 0.0, 0.0, 180.0))


def test_a_metre_scale_leg_survives_the_haversine() -> None:
    """A 100 m route step is the shortest leg this tool takes. The haversine
    form is used rather than the spherical law of cosines precisely so legs
    this short do not collapse to zero."""
    one_metre_of_latitude = 1.0 / (geo.EARTH_RADIUS_M * math.pi / 180.0)
    metres = geo.haversine_m(51.0, 0.0, 51.0 + one_metre_of_latitude, 0.0)
    assert metres == pytest.approx(1.0, rel=1e-6)


# ── The two unit forms, and the one remaining alias ─────────────────

@pytest.mark.parametrize(
    "pair",
    [
        (51.5074, -0.1278, 48.8566, 2.3522),     # London - Paris
        (0.0, 0.0, 0.0, 1.0),                    # equatorial east-west
        (51.0, 0.0, 51.0, 1.0),                  # the 51 N east-west leg
        (-33.8688, 151.2093, 40.7128, -74.0060),  # Sydney - New York
        (89.9, 0.0, 89.9, 180.0),                # over the pole
    ],
)
def test_the_metre_and_kilometre_forms_agree_exactly(pair) -> None:
    """One implementation, two unit views: km must be m / 1000 to the last bit
    that matters. A second implementation would show up here first."""
    metres = float(geo.haversine_m(*pair))
    km = float(geo.haversine_km(*pair))
    assert km == pytest.approx(metres / 1000.0, rel=1e-12, abs=1e-12)


def test_the_radius_constants_are_one_constant_in_two_units() -> None:
    assert geo.EARTH_RADIUS_KM == geo.EARTH_RADIUS_M / 1000.0


def test_batch_generation_no_longer_carries_its_own_haversine() -> None:
    """`api/batch_generation._haversine_km` is a thin alias.

    A separate copy with its own radius (6371.0 km against 6371.0088) and the
    atan2 form disagrees at the 1.4e-6 level, and nothing would catch a larger
    divergence. This is the test that keeps them one function.
    """
    for lat1, lon1, lat2, lon2 in [
        (51.5074, -0.1278, 48.8566, 2.3522),
        (51.0, 0.0, 51.0, 1.0),
        (0.0, 0.0, 0.0, 0.0),
    ]:
        alias = batch_generation._haversine_km(lat1, lon1, lat2, lon2)
        assert isinstance(alias, float), "call sites feed this to np.interp as a plain float"
        assert alias == pytest.approx(geo.haversine_km(lat1, lon1, lat2, lon2), rel=1e-12)


# ── Vectorised behaviour (the route calculators rely on it) ─────────

def test_haversine_broadcasts_and_cumulative_distance_matches_leg_by_leg() -> None:
    lats = np.array([51.0, 51.0, 51.5, 51.5])
    lons = np.array([0.0, 1.0, 1.0, 2.0])

    legs = geo.haversine_m(lats[:-1], lons[:-1], lats[1:], lons[1:])
    assert legs.shape == (3,)

    cum = geo.cumulative_distance_m(lons, lats)
    assert cum.shape == (4,)
    assert cum[0] == 0.0
    assert cum[-1] == pytest.approx(float(np.sum(legs)), rel=1e-12)
    assert np.all(np.diff(cum) > 0.0)
