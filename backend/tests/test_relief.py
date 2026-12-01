"""The relief (bathymetry) reader: tile encoding, sampling, wrapping, patches."""

import numpy as np
import pytest

from calculations.relief import (
    ArrayRelief,
    GridSpec,
    TiledRelief,
    decode_tile,
    encode_tile,
    write_tiled,
)


def test_tile_round_trip_is_exact_including_extremes():
    rng = np.random.default_rng(7)
    tile = rng.integers(-32767, 32768, size=(37, 53)).astype(np.int16)
    tile[0, 0] = -32768
    tile[5, :] = 32767  # differences overflow int16 and must wrap back
    tile[6, :] = -32767
    assert np.array_equal(decode_tile(encode_tile(tile), 37, 53), tile)


def _linear_global(tmp_path, tile=16):
    """A 1-degree global grid where z = 3 * col - 2 * row (exact under bilinear)."""
    spec = GridSpec(lon0=-179.5, lat0=-89.5, dlon=1.0, dlat=1.0, nx=360, ny=180, wrap=True)
    rows, cols = np.mgrid[0:180, 0:360]
    z = (3 * cols - 2 * rows).astype(np.int16)
    path = tmp_path / "linear.emr"
    write_tiled(path, spec, lambda r0, r1: z[r0:r1], {"name": "Linear test grid"}, tile=tile)
    return TiledRelief(path, cache_tiles=4), spec, z


def test_tiled_file_samples_nodes_and_interpolates(tmp_path):
    relief, spec, z = _linear_global(tmp_path)
    # Every node comes back exactly.
    rng = np.random.default_rng(1)
    r = rng.integers(0, spec.ny, 200)
    c = rng.integers(0, spec.nx, 200)
    lon = spec.lon0 + c * spec.dlon
    lat = spec.lat0 + r * spec.dlat
    assert np.array_equal(relief.sample(lon, lat), z[r, c].astype(float))
    # Between nodes (away from the wrap column) bilinear of a linear field is exact.
    lon = rng.uniform(-179.0, 178.0, 500)
    lat = rng.uniform(-89.0, 89.0, 500)
    expected = 3 * (lon - spec.lon0) - 2 * (lat - spec.lat0)
    assert np.allclose(relief.sample(lon, lat), expected, atol=1e-9)


def test_global_grid_wraps_across_the_antimeridian(tmp_path):
    relief, spec, z = _linear_global(tmp_path)
    # Halfway between the last column (179.5) and the first (-179.5 = 180.5).
    at_seam = float(relief.sample(180.0, 0.5))
    row = round((0.5 - spec.lat0) / spec.dlat)
    assert at_seam == pytest.approx(0.5 * (z[row, -1] + z[row, 0]))
    assert float(relief.sample(-180.0, 0.5)) == pytest.approx(at_seam)
    assert float(relief.sample(540.0, 0.5)) == pytest.approx(at_seam)


def test_global_grid_holds_the_edge_rows_beyond_the_poles(tmp_path):
    relief, spec, z = _linear_global(tmp_path)
    assert float(relief.sample(spec.lon0, 90.0)) == z[-1, 0]
    assert float(relief.sample(spec.lon0, -90.0)) == z[0, 0]


def test_regional_grid_is_nan_outside_and_next_to_missing_nodes():
    spec = GridSpec(lon0=0.0, lat0=50.0, dlon=0.5, dlat=0.5, nx=5, ny=4)
    z = np.arange(20, dtype=float).reshape(4, 5)
    z[2, 2] = np.nan
    relief = ArrayRelief(spec, z, {"name": "Regional"})
    assert np.isnan(relief.sample(-0.1, 50.5))
    assert np.isnan(relief.sample(1.0, 51.6))
    assert np.isnan(relief.sample(1.1, 51.1))  # cell touches the missing node
    assert float(relief.sample(0.0, 50.0)) == 0.0
    assert float(relief.sample(2.0, 51.5)) == 19.0  # the far corner node itself
    assert float(relief.sample(0.25, 50.0)) == pytest.approx(0.5)


def test_tiled_file_marks_nodata_as_nan(tmp_path):
    spec = GridSpec(lon0=0.0, lat0=0.0, dlon=1.0, dlat=1.0, nx=8, ny=8)
    z = np.full((8, 8), -100, dtype=np.int16)
    z[3, 3] = -32768
    path = tmp_path / "gap.emr"
    write_tiled(path, spec, lambda r0, r1: z[r0:r1], {"name": "Gap"}, tile=4)
    relief = TiledRelief(path)
    assert float(relief.sample(1.0, 1.0)) == -100.0
    assert np.isnan(relief.sample(3.0, 3.0))
    assert np.isnan(relief.sample(2.5, 2.5))


def test_patch_is_capped_and_samples_the_grid(tmp_path):
    relief, spec, _z = _linear_global(tmp_path)
    patch = relief.patch(-10.0, 10.0, 40.0, 60.0, max_nodes=8)
    assert patch["lons"].size == 8 and patch["lats"].size == 8
    assert patch["z"].shape == (8, 8)
    expected = 3 * (patch["lons"][None, :] - spec.lon0) - 2 * (patch["lats"][:, None] - spec.lat0)
    assert np.allclose(patch["z"], expected)
    small = relief.patch(0.0, 3.0, 0.0, 2.0, max_nodes=256)
    assert small["lons"].size == 4 and small["lats"].size == 3


def test_describe_reports_resolution_and_source(tmp_path):
    relief, _spec, _z = _linear_global(tmp_path)
    info = relief.describe()
    assert info["name"] == "Linear test grid"
    assert info["resolution_arcsec"] == 3600.0
    assert info["global"] is True


def test_reader_rejects_a_file_that_is_not_relief(tmp_path):
    bogus = tmp_path / "bogus.emr"
    bogus.write_bytes(b"not a relief file at all")
    with pytest.raises(ValueError):
        TiledRelief(bogus)
