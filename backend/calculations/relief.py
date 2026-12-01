"""
Seabed and land elevation from a gridded relief model (bathymetry).

A relief grid is a regular latitude/longitude grid of elevations in metres,
positive above sea level and negative on the seabed. Two kinds are used:

* :class:`TiledRelief` — a whole-world model stored in the compact tiled file
  written by ``tools/build_relief.py`` (the app ships ETOPO 2022 at 60 arc
  seconds this way). Tiles are decompressed on demand and kept in a small LRU
  cache, so sampling a route touches only the tiles it crosses.
* :class:`ArrayRelief` — a grid held in memory: a regional model a user
  imports into a project, or a test grid.

Both sample with bilinear interpolation between the four surrounding nodes. A
global grid wraps in longitude; a regional grid returns NaN outside its
extent, and so does any node without data.

File layout of a tiled relief file (all integers little-endian)::

    8 bytes   magic  b"EMRELIEF"
    u32       format version (1)
    u32       header length in bytes
    ...       header, UTF-8 JSON (grid, tile size, nodata, source, citation)
    ...       zero padding to a multiple of 8
    u64 × (tiles + 1)   absolute offset of each tile blob; the last is the end
    ...       tile blobs, row-major by tile row then tile column

Each tile holds int16 metres. Along every row the values are stored as
differences from the previous column (wrapping int16 arithmetic, so the
round trip is exact), the low bytes of the whole tile before the high bytes,
and the result is zlib-compressed. Elevation varies smoothly along a row, so
the differences are small and the byte planes compress well.
"""

from __future__ import annotations

import json
import math
import struct
import threading
import zlib
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path

import numpy as np

MAGIC = b"EMRELIEF"
FORMAT_VERSION = 1
NODATA_INT16 = -32768


@dataclass(frozen=True)
class GridSpec:
    """Where the nodes of a relief grid are.

    Node ``(row, col)`` sits at longitude ``lon0 + col * dlon`` and latitude
    ``lat0 + row * dlat``; rows run south to north. ``wrap`` means the grid
    spans all longitudes, so the node after the last column is column 0.
    """

    lon0: float
    lat0: float
    dlon: float
    dlat: float
    nx: int
    ny: int
    wrap: bool = False

    @property
    def lon1(self) -> float:
        return self.lon0 + (self.nx - 1) * self.dlon

    @property
    def lat1(self) -> float:
        return self.lat0 + (self.ny - 1) * self.dlat

    def to_dict(self) -> dict:
        return {
            "lon0": float(self.lon0), "lat0": float(self.lat0),
            "dlon": float(self.dlon), "dlat": float(self.dlat),
            "nx": int(self.nx), "ny": int(self.ny), "wrap": bool(self.wrap),
        }


class ReliefGrid:
    """Elevation sampling shared by every relief source.

    Subclasses provide :meth:`_nodes`, the elevations (float, NaN for no data)
    at integer node indices that are already wrapped or range-checked.
    """

    spec: GridSpec
    meta: dict

    def _nodes(self, rows: np.ndarray, cols: np.ndarray) -> np.ndarray:  # pragma: no cover
        raise NotImplementedError

    @property
    def name(self) -> str:
        return str(self.meta.get("name") or "Relief grid")

    def describe(self) -> dict:
        """Name, source, citation and grid of this model, for provenance."""
        spec = self.spec
        return {
            "name": self.name,
            "source": self.meta.get("source", ""),
            "citation": self.meta.get("citation", ""),
            "doi": self.meta.get("doi", ""),
            "license": self.meta.get("license", ""),
            "resolution_arcsec": round(spec.dlon * 3600.0, 3),
            "global": spec.wrap,
            "extent": {
                "lon_min": spec.lon0, "lon_max": spec.lon1,
                "lat_min": spec.lat0, "lat_max": spec.lat1,
            },
        }

    def sample(self, lon, lat) -> np.ndarray:
        """Elevation (m) at each lon/lat, bilinear between grid nodes.

        Arrays broadcast. A position outside a regional grid, or next to a node
        without data, gives NaN. Latitudes beyond the first or last row of a
        global grid take the edge row's value.
        """
        lon = np.asarray(lon, dtype=float)
        lat = np.asarray(lat, dtype=float)
        lon, lat = np.broadcast_arrays(lon, lat)
        out = np.full(lon.shape, np.nan)
        if lon.size == 0:
            return out
        spec = self.spec
        fx = (lon - spec.lon0) / spec.dlon
        fy = (lat - spec.lat0) / spec.dlat
        if spec.wrap:
            fx = np.mod(fx, spec.nx)
            fy = np.clip(fy, 0.0, spec.ny - 1)
            ok = np.isfinite(fx) & np.isfinite(fy)
        else:
            tol = 1e-9
            ok = (
                np.isfinite(fx) & np.isfinite(fy)
                & (fx >= -tol) & (fx <= spec.nx - 1 + tol)
                & (fy >= -tol) & (fy <= spec.ny - 1 + tol)
            )
            fx = np.clip(fx, 0.0, spec.nx - 1)
            fy = np.clip(fy, 0.0, spec.ny - 1)
        if not ok.any():
            return out
        fx = fx[ok]
        fy = fy[ok]
        c0 = np.floor(fx).astype(np.int64)
        r0 = np.floor(fy).astype(np.int64)
        t = fx - c0
        u = fy - r0
        if spec.wrap:
            c0 = np.mod(c0, spec.nx)
            c1 = np.mod(c0 + 1, spec.nx)
        else:
            c0 = np.minimum(c0, spec.nx - 1)
            c1 = np.minimum(c0 + 1, spec.nx - 1)
        r0 = np.minimum(r0, spec.ny - 1)
        r1 = np.minimum(r0 + 1, spec.ny - 1)
        z00 = self._nodes(r0, c0)
        z01 = self._nodes(r0, c1)
        z10 = self._nodes(r1, c0)
        z11 = self._nodes(r1, c1)
        out[ok] = (
            z00 * (1 - t) * (1 - u) + z01 * t * (1 - u)
            + z10 * (1 - t) * u + z11 * t * u
        )
        return out

    def patch(self, lon_min: float, lon_max: float, lat_min: float, lat_max: float,
              max_nodes: int = 256) -> dict:
        """A regular sub-grid for drawing: at most ``max_nodes`` per side.

        Uses the model's own spacing when the box is small enough, otherwise a
        coarser regular grid sampled from it. ``lon_max`` may exceed 180 for a
        box that crosses the antimeridian on a global grid.
        """
        if not (math.isfinite(lon_min) and math.isfinite(lon_max)
                and math.isfinite(lat_min) and math.isfinite(lat_max)):
            raise ValueError("Relief patch bounds must be finite")
        if lon_max <= lon_min or lat_max <= lat_min:
            raise ValueError("Relief patch bounds must have max > min")
        max_nodes = int(max(2, min(max_nodes, 2048)))
        spec = self.spec
        nx = int(min(max_nodes, max(2, math.floor((lon_max - lon_min) / spec.dlon) + 1)))
        ny = int(min(max_nodes, max(2, math.floor((lat_max - lat_min) / spec.dlat) + 1)))
        lons = np.linspace(lon_min, lon_max, nx)
        lats = np.linspace(lat_min, lat_max, ny)
        grid_lon, grid_lat = np.meshgrid(lons, lats)
        z = self.sample(grid_lon, grid_lat)
        return {"lons": lons, "lats": lats, "z": z}


class ArrayRelief(ReliefGrid):
    """A relief grid held in memory (``z[row][col]``, rows south to north)."""

    def __init__(self, spec: GridSpec, z, meta: dict | None = None):
        z = np.asarray(z, dtype=float)
        if z.shape != (spec.ny, spec.nx):
            raise ValueError(f"Relief array is {z.shape}, grid says {(spec.ny, spec.nx)}")
        self.spec = spec
        self.z = z
        self.meta = dict(meta or {})

    def _nodes(self, rows, cols):
        return self.z[rows, cols]


class TiledRelief(ReliefGrid):
    """A relief grid read tile by tile from a tiled relief file."""

    def __init__(self, path: str | Path, cache_tiles: int = 96):
        self.path = Path(path)
        with open(self.path, "rb") as fh:
            head = fh.read(16)
            if len(head) < 16 or head[:8] != MAGIC:
                raise ValueError(f"{self.path.name} is not a relief file")
            version, header_len = struct.unpack("<II", head[8:16])
            if version != FORMAT_VERSION:
                raise ValueError(f"{self.path.name}: unsupported relief format {version}")
            header = json.loads(fh.read(header_len).decode("utf-8"))
            index_at = _align8(16 + header_len)
            grid = header["grid"]
            self.spec = GridSpec(
                lon0=float(grid["lon0"]), lat0=float(grid["lat0"]),
                dlon=float(grid["dlon"]), dlat=float(grid["dlat"]),
                nx=int(grid["nx"]), ny=int(grid["ny"]), wrap=bool(grid.get("wrap")),
            )
            self.tile = int(header["tile"])
            self.tiles_x = -(-self.spec.nx // self.tile)
            self.tiles_y = -(-self.spec.ny // self.tile)
            count = self.tiles_x * self.tiles_y + 1
            fh.seek(index_at)
            self._offsets = np.frombuffer(fh.read(8 * count), dtype="<u8").astype(np.int64)
        self.meta = {k: v for k, v in header.items() if k not in ("grid", "tile")}
        self.nodata = int(header.get("nodata", NODATA_INT16))
        self._cache: OrderedDict[int, np.ndarray] = OrderedDict()
        self._cache_tiles = max(4, int(cache_tiles))
        self._lock = threading.Lock()

    def _tile(self, index: int) -> np.ndarray:
        with self._lock:
            hit = self._cache.get(index)
            if hit is not None:
                self._cache.move_to_end(index)
                return hit
        ty, tx = divmod(index, self.tiles_x)
        h = min(self.tile, self.spec.ny - ty * self.tile)
        w = min(self.tile, self.spec.nx - tx * self.tile)
        start, end = int(self._offsets[index]), int(self._offsets[index + 1])
        with open(self.path, "rb") as fh:
            fh.seek(start)
            blob = fh.read(end - start)
        values = decode_tile(blob, h, w).astype(float)
        values[values == self.nodata] = np.nan
        with self._lock:
            self._cache[index] = values
            self._cache.move_to_end(index)
            while len(self._cache) > self._cache_tiles:
                self._cache.popitem(last=False)
        return values

    def _nodes(self, rows, cols):
        rows = np.asarray(rows, dtype=np.int64)
        cols = np.asarray(cols, dtype=np.int64)
        out = np.empty(rows.shape, dtype=float)
        tile_index = (rows // self.tile) * self.tiles_x + (cols // self.tile)
        for index in np.unique(tile_index):
            sel = tile_index == index
            values = self._tile(int(index))
            out[sel] = values[rows[sel] % self.tile, cols[sel] % self.tile]
        return out


# ── Tile encoding ───────────────────────────────────────────────────────────

def encode_tile(values: np.ndarray, level: int = 9) -> bytes:
    """Compress one int16 tile: row differences, byte planes, zlib."""
    v = np.ascontiguousarray(values, dtype=np.int16)
    delta = v.copy()
    delta[:, 1:] = np.diff(v, axis=1)  # wraps in int16; decode wraps back
    raw = delta.view(np.uint16).ravel()
    planes = np.concatenate([(raw & 0xFF).astype(np.uint8), (raw >> 8).astype(np.uint8)])
    return zlib.compress(planes.tobytes(), level)


def decode_tile(blob: bytes, h: int, w: int) -> np.ndarray:
    """Inverse of :func:`encode_tile`: the int16 tile, ``h`` rows by ``w``."""
    planes = np.frombuffer(zlib.decompress(blob), dtype=np.uint8)
    n = h * w
    if planes.size != 2 * n:
        raise ValueError("Relief tile has the wrong size")
    raw = planes[:n].astype(np.uint16) | (planes[n:].astype(np.uint16) << 8)
    delta = raw.view(np.int16).reshape(h, w)
    return np.cumsum(delta, axis=1, dtype=np.int16)


def write_tiled(path: str | Path, spec: GridSpec, read_rows, header: dict,
                tile: int = 256, level: int = 9) -> dict:
    """Write a tiled relief file.

    ``read_rows(row0, row1)`` returns the int16 elevations of rows
    ``row0 .. row1 - 1`` (all columns), so a grid larger than memory can be
    converted one band of tiles at a time. Returns size statistics.
    """
    tiles_x = -(-spec.nx // tile)
    tiles_y = -(-spec.ny // tile)
    meta = dict(header)
    meta["grid"] = spec.to_dict()
    meta["tile"] = tile
    meta.setdefault("nodata", NODATA_INT16)
    meta["encoding"] = "zlib, int16 row differences, byte planes"
    head = json.dumps(meta, sort_keys=True).encode("utf-8")
    index_at = _align8(16 + len(head))
    count = tiles_x * tiles_y
    data_at = index_at + 8 * (count + 1)
    offsets = np.zeros(count + 1, dtype="<u8")
    path = Path(path)
    with open(path, "wb") as fh:
        fh.write(MAGIC + struct.pack("<II", FORMAT_VERSION, len(head)) + head)
        fh.write(b"\0" * (index_at - fh.tell()))
        fh.write(offsets.tobytes())  # placeholder, rewritten at the end
        position = data_at
        for ty in range(tiles_y):
            r0 = ty * tile
            r1 = min(spec.ny, r0 + tile)
            band = np.asarray(read_rows(r0, r1), dtype=np.int16)
            if band.shape != (r1 - r0, spec.nx):
                raise ValueError(f"Rows {r0}-{r1}: expected {(r1 - r0, spec.nx)}, got {band.shape}")
            for tx in range(tiles_x):
                c0 = tx * tile
                c1 = min(spec.nx, c0 + tile)
                blob = encode_tile(band[:, c0:c1], level)
                offsets[ty * tiles_x + tx] = position
                fh.write(blob)
                position += len(blob)
        offsets[count] = position
        fh.seek(index_at)
        fh.write(offsets.tobytes())
    return {"bytes": int(position), "tiles": count}


def _align8(n: int) -> int:
    return (n + 7) // 8 * 8
