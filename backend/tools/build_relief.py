"""
Build the app's world relief file from NOAA's ETOPO 2022 global relief model.

The app samples seabed depth along cable routes from a compact tiled file
(see ``calculations/relief.py``). This script converts the 60 arc-second
ETOPO 2022 surface-elevation grid into that file:

1. Download ``ETOPO_2022_v1_60s_N90W180_surface.nc`` (about 480 MB, public
   domain) from NOAA NCEI:
   https://www.ncei.noaa.gov/products/etopo-global-relief-model
2. Install the HDF5 reader, which is only needed here, not by the app::

       .venv/Scripts/python.exe -m pip install -r requirements-data.txt

3. Convert it (a few minutes)::

       .venv/Scripts/python.exe tools/build_relief.py path/to/ETOPO_2022_v1_60s_N90W180_surface.nc

   The output goes to ``data/relief/etopo2022_60s.emr``, where the backend and
   the PyInstaller spec look for it. ``--stride 2`` writes a 2 arc-minute file
   a quarter of the size.

Elevations are rounded to whole metres; the model's own vertical uncertainty
is metres on the shelf and tens of metres in the deep ocean.
"""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

import numpy as np

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))

from calculations.relief import GridSpec, TiledRelief, write_tiled  # noqa: E402

DEFAULT_OUT = BACKEND / "data" / "relief" / "etopo2022_60s.emr"

ETOPO_HEADER = {
    "name": "ETOPO 2022",
    "source": "NOAA National Centers for Environmental Information, "
              "ETOPO 2022 Global Relief Model, 60 arc-second surface elevation",
    "citation": "NOAA National Centers for Environmental Information. 2022: "
                "ETOPO 2022 15 Arc-Second Global Relief Model. NOAA National Centers "
                "for Environmental Information. https://doi.org/10.25921/fd45-gt74",
    "doi": "10.25921/fd45-gt74",
    "license": "Public domain (U.S. Government work)",
    "url": "https://www.ncei.noaa.gov/products/etopo-global-relief-model",
    "unit": "m",
    "datum": "EGM2008 geoid (mean sea level)",
}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("source", help="ETOPO 2022 netCDF file")
    parser.add_argument("--out", default=str(DEFAULT_OUT), help="Output relief file")
    parser.add_argument("--stride", type=int, default=1,
                        help="Keep every n-th node (2 gives a 2 arc-minute grid)")
    parser.add_argument("--tile", type=int, default=256, help="Tile size in nodes")
    args = parser.parse_args(argv)

    import h5py  # only needed to build the file

    stride = max(1, int(args.stride))
    with h5py.File(args.source, "r") as nc:
        lat = np.asarray(nc["lat"][:], dtype=float)
        lon = np.asarray(nc["lon"][:], dtype=float)
        z = nc["z"]
        if z.shape != (lat.size, lon.size):
            raise SystemExit(f"Unexpected grid: z {z.shape}, lat {lat.size}, lon {lon.size}")
        flip = lat[0] > lat[-1]  # rows must run south to north
        dlon = float(np.median(np.diff(lon)))
        dlat = float(abs(np.median(np.diff(lat))))
        lat_south = float(lat.min())
        rows_all = np.arange(lat.size)[::-1] if flip else np.arange(lat.size)
        rows_kept = rows_all[::stride]
        cols_kept = np.arange(lon.size)[::stride]
        spec = GridSpec(
            lon0=float(lon[0]), lat0=lat_south,
            dlon=dlon * stride, dlat=dlat * stride,
            nx=int(cols_kept.size), ny=int(rows_kept.size),
            wrap=bool(abs((lon[-1] - lon[0]) + dlon - 360.0) < 1e-6),
        )
        print(f"grid {lon.size} x {lat.size} -> {spec.nx} x {spec.ny}, "
              f"{spec.dlon * 3600:.0f} arc-seconds, wrap={spec.wrap}")

        fill = z.attrs.get("_FillValue")
        fill = float(np.asarray(fill).ravel()[0]) if fill is not None else None
        # The netCDF is compressed in chunks of many rows; reading whole chunk
        # bands once (rather than re-reading a band per tile row) keeps the
        # conversion to a few minutes.
        chunk_rows = (z.chunks or (1024,))[0]
        band = {"lo": -1, "hi": -1, "data": None}

        def raw_rows(lo: int, hi: int) -> np.ndarray:
            if not (band["lo"] <= lo and hi <= band["hi"]):
                start = lo // chunk_rows * chunk_rows
                stop = min(lat.size, max(hi, start + chunk_rows))
                stop = -(-stop // chunk_rows) * chunk_rows
                stop = min(lat.size, stop)
                band.update(lo=start, hi=stop, data=np.asarray(z[start:stop, :], dtype=np.float32))
            return band["data"][lo - band["lo"]:hi - band["lo"]]

        def read_rows(r0: int, r1: int) -> np.ndarray:
            wanted = rows_kept[r0:r1]
            lo, hi = int(wanted.min()), int(wanted.max()) + 1
            block = raw_rows(lo, hi)[wanted - lo][:, cols_kept].astype(np.float64)
            missing = ~np.isfinite(block)
            if fill is not None:
                missing |= block <= fill + 0.5
            out = np.rint(np.where(missing, 0.0, block))
            out = np.clip(out, -32767, 32767).astype(np.int16)
            out[missing] = -32768
            return out

        header = dict(ETOPO_HEADER)
        header["resolution_arcsec"] = round(spec.dlon * 3600.0, 3)
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        started = time.perf_counter()
        stats = write_tiled(out, spec, read_rows, header, tile=args.tile)
    took = time.perf_counter() - started
    print(f"wrote {out} ({stats['bytes'] / 1e6:.1f} MB, {stats['tiles']} tiles) in {took:.0f} s")

    relief = TiledRelief(out)
    for name, lon_, lat_ in (("North Sea", 3.0, 55.0), ("Mariana Trench", 142.2, 11.35),
                             ("Mount Everest", 86.925, 27.988)):
        print(f"  {name}: {float(relief.sample(lon_, lat_)):.0f} m")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
