"""
Geographic helpers for route-based calculators.

Converting a difference in degrees to metres with a flat factor
(``* 111000``) and no ``cos(latitude)`` overstates an east-west leg at 51 N
by about 59 %, in a number the user exports. The route calculators
(``api/cable_3d.py``, ``api/wmm_geomag.py``) therefore measure distance with
the great-circle functions here.

Nothing here is part of the MATLAB port; it is plain spherical geometry.
The Earth is treated as a sphere of the IUGG mean radius, which is accurate
to a few parts in a thousand for the cable-route lengths this tool handles —
far better than a flat factor, and enough that the quoted kilometres agree
with a chart.

This module is the **single** spherical-distance implementation for the
backend. ``api/batch_generation.py``'s ``_haversine_km`` is a thin wrapper
around :func:`haversine_km` here, so the call sites cannot drift apart.
Anything new that needs a distance should import from here rather than
writing the formula again.
"""

from __future__ import annotations

import numpy as np

# IUGG mean Earth radius. One constant, two unit views — never redefine either
# of these in a caller.
EARTH_RADIUS_M = 6371008.8
EARTH_RADIUS_KM = EARTH_RADIUS_M / 1000.0


def haversine_m(lat1, lon1, lat2, lon2):
    """Great-circle distance in metres between two points given in degrees.

    Scalars or numpy arrays; broadcasting applies. The haversine form is used
    (rather than the spherical law of cosines) because it stays accurate for
    the very short legs a 100 m route step produces.
    """
    p1 = np.radians(np.asarray(lat1, dtype=float))
    p2 = np.radians(np.asarray(lat2, dtype=float))
    dphi = p2 - p1
    dlam = np.radians(np.asarray(lon2, dtype=float) - np.asarray(lon1, dtype=float))
    a = np.sin(dphi / 2.0) ** 2 + np.cos(p1) * np.cos(p2) * np.sin(dlam / 2.0) ** 2
    return 2.0 * EARTH_RADIUS_M * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0)))


def haversine_km(lat1, lon1, lat2, lon2):
    """Great-circle distance in kilometres — :func:`haversine_m` / 1000.

    Provided so callers that quote kilometres (batch location transects, the
    route summaries the UI prints) do not reimplement the formula with their
    own radius constant.
    """
    return haversine_m(lat1, lon1, lat2, lon2) / 1000.0


def cumulative_distance_m(lons, lats):
    """Cumulative along-route distance in metres, starting at 0.

    Returns an array the same length as the inputs: ``[0, d01, d01+d12, ...]``.
    """
    lons = np.asarray(lons, dtype=float)
    lats = np.asarray(lats, dtype=float)
    if lons.size < 2:
        return np.zeros(lons.size, dtype=float)
    seg = haversine_m(lats[:-1], lons[:-1], lats[1:], lons[1:])
    return np.concatenate([[0.0], np.cumsum(seg)])


def local_offsets_m(lat1, lon1, lat2, lon2):
    """Local north/east offsets in metres between two points given in degrees.

    A tangent-plane approximation taken at the mid-latitude of the pair. Used
    only to form a bearing, where the approximation is excellent for legs far
    shorter than the Earth's radius.
    """
    lat1 = np.asarray(lat1, dtype=float)
    lat2 = np.asarray(lat2, dtype=float)
    lon1 = np.asarray(lon1, dtype=float)
    lon2 = np.asarray(lon2, dtype=float)
    mid = np.radians((lat1 + lat2) / 2.0)
    d_north = np.radians(lat2 - lat1) * EARTH_RADIUS_M
    d_east = np.radians(lon2 - lon1) * EARTH_RADIUS_M * np.cos(mid)
    return d_north, d_east


def bearing_rad(lat1, lon1, lat2, lon2):
    """Bearing from point 1 to point 2, radians clockwise from north.

    ``atan2(dEast, dNorth)``, matching the cable-frame convention used by the
    DC calculators: ``z_hat = [cos(angle), sin(angle), 0]`` in north/east/down,
    so ``angle`` is a bearing measured from north towards east.
    """
    d_north, d_east = local_offsets_m(lat1, lon1, lat2, lon2)
    return np.arctan2(d_east, d_north)


def per_sample_bearing_rad(lons, lats, fallback_rad):
    """Local route bearing at every sample, radians clockwise from north.

    Central differences in the interior (sample ``i`` looks from ``i-1`` to
    ``i+1``, which smooths the staircase a linear interpolation leaves behind)
    and one-sided differences at the two ends. Any sample whose neighbours
    coincide — a degenerate or zero-length leg — keeps ``fallback_rad``, which
    callers set to the user's fixed cable angle.
    """
    lons = np.asarray(lons, dtype=float)
    lats = np.asarray(lats, dtype=float)
    n = lons.size
    out = np.full(n, float(fallback_rad), dtype=float)
    if n < 2:
        return out

    lo = np.maximum(np.arange(n) - 1, 0)
    hi = np.minimum(np.arange(n) + 1, n - 1)
    d_north, d_east = local_offsets_m(lats[lo], lons[lo], lats[hi], lons[hi])
    moved = (d_north != 0.0) | (d_east != 0.0)
    out[moved] = np.arctan2(d_east[moved], d_north[moved])
    return out
