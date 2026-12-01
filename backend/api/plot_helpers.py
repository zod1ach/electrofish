"""Shared helpers — return plot data for the frontend's interactive D3 plots."""

import re

import numpy as np

# ── Text ──────────────────────────────────────────────────────────────────
#
# Every phrase a plot shows starts with a capital letter: a title, a subtitle,
# an axis or colour-bar label, a curve's name. A phrase is the whole text or a
# part after " · " or "; ". Numbers and units in front of its first word
# are passed over ("2,000 stored" -> "2,000 Stored"); symbols keep their case
# (x, r, p_c, log₁₀(...), |B|). The frontend applies the same rule
# (frontend/src/lib/text-case.ts), so plots stored before it read the same.

_UNITS = {
    "m", "km", "mm", "cm", "nm", "µm", "μm", "um",
    "s", "ms",
    "Hz", "kHz", "MHz",
    "A", "kA", "mA", "V", "kV", "mV",
    "T", "mT", "µT", "μT", "uT", "nT", "pT",
    "V/m", "mV/m", "S/m", "Ω/m", "Ω", "°", "%", "‰",
    "m²", "km²", "pt", "px", "dpi", "rad", "deg", "dB",
}
_NUMBER = re.compile(r"^[-−+±]?(\d[\d,.]*|\.\d+)(e[-−+]?\d+)?[%°‰]?$", re.IGNORECASE)
_JOIN = re.compile(r"^[×/–—=:≈~-]$")
_SYMBOL = re.compile(r"^[a-z]+[_(₀-₉0-9]")
_PHRASE_BREAK = re.compile(r"(\s·\s|;\s)")
_WORD_GAPS = re.compile(r"(\s+)")


def _capitalise_phrase(phrase: str) -> str:
    # A unit on its own ("km", "nT") is written as it is.
    if phrase.strip() in _UNITS:
        return phrase
    parts = _WORD_GAPS.split(phrase)
    after_number = False
    for i, token in enumerate(parts):
        if not token or token.isspace():
            continue
        if _NUMBER.match(token) or _JOIN.match(token):
            after_number = True
            continue
        # A unit only after a number: "A" opening a phrase is the article.
        if after_number and (token in _UNITS or token.rstrip(",;.") in _UNITS):
            continue
        if not re.match(r"[a-z]", token):
            return phrase
        article = token == "a" and i + 2 < len(parts) and re.match(r"[a-z]{2,}", parts[i + 2])
        if not article and (len(token) == 1 or _SYMBOL.match(token)):
            return phrase
        parts[i] = token[0].upper() + token[1:]
        return "".join(parts)
    return phrase


def phrase_case(text):
    """``text`` with every phrase starting with a capital letter (see above)."""
    if not isinstance(text, str) or not text:
        return text
    parts = _PHRASE_BREAK.split(text)
    return "".join(part if i % 2 else _capitalise_phrase(part) for i, part in enumerate(parts))


def _cased(plot: dict) -> dict:
    """Phrase-case every text a plot dict shows, in place, and return it."""
    for key in ("title", "subtitle", "xlabel", "ylabel", "zlabel", "rlabel"):
        if key in plot:
            plot[key] = phrase_case(plot[key])
    for key in ("series", "polarSeries", "shapes", "isolines"):
        for item in plot.get(key) or []:
            if isinstance(item, dict) and item.get("label"):
                item["label"] = phrase_case(item["label"])
    return plot

# ── Line colours ──────────────────────────────────────────────────────────
ACCENT = "#CCFF00"

LINE_COLORS = {
    "primary":   ACCENT,
    "secondary": "#60a5fa",
    "tertiary":  "#f472b6",
    "warning":   "#fbbf24",
    "success":   "#34d399",
    "error":     "#ef4444",
}


def _downsample_grid(arr, max_size=500):
    """Downsample a 2D array if larger than max_size on any axis."""
    if arr.shape[0] <= max_size and arr.shape[1] <= max_size:
        return arr
    step_r = max(1, arr.shape[0] // max_size)
    step_c = max(1, arr.shape[1] // max_size)
    return arr[::step_r, ::step_c]


def _safe_list(arr):
    """Convert numpy array to nested list, replacing NaN/Inf with None."""
    a = np.array(arr, dtype=float)
    result = []
    for v in a.flat:
        if np.isnan(v) or np.isinf(v):
            result.append(None)
        else:
            result.append(float(v))
    if a.ndim == 2:
        rows, cols = a.shape
        return [result[i * cols:(i + 1) * cols] for i in range(rows)]
    return result


def _contour_levels(Z, n=15):
    """Generate evenly spaced contour levels from valid data."""
    zmin = float(np.nanmin(Z))
    zmax = float(np.nanmax(Z))
    if zmin == zmax:
        return []
    return np.linspace(zmin, zmax, n).tolist()


def _make_circle(cx: float, cy: float, r: float, n: int = 200) -> dict:
    """Return a circle shape descriptor for the frontend to render."""
    return {"type": "circle", "cx": float(cx), "cy": float(cy), "r": float(r)}


# ══════════════════════════════════════════════════════════════════════════

def surface_plot(X, Y, Z, title, xlabel, ylabel, zlabel,
                 cmap="viridis", dpi=300, levels=256,
                 shapes: list[dict] | None = None,
                 subtitle: str | None = None,
                 isolines: list[dict] | None = None,
                 zrange: tuple[float, float] | None = None,
                 zmid: float | None = None) -> dict:
    """Return heatmap + contour data for the frontend to render.

    ``subtitle`` is a short line of context the frontend draws under the
    title — e.g. the z plane a cross-section was taken at, which can differ
    between the heatmap and the profiles beside it.

    ``isolines`` are contour lines of a *different* quantity drawn
    over this map, each ``{"z": grid, "level": float, "label": str}`` on the
    same x/y grid — e.g. the line where the cable's own field equals the
    Earth's, drawn over the log-ratio perturbation map as the MATLAB does.
    ``zrange`` pins the colour scale (the angle map is always 0-180 deg).
    ``zmid`` is the value a two-sided palette centres on (sea level on the
    relief palette); without it a signed map centres on zero.
    """
    Xd = _downsample_grid(X)
    Yd = _downsample_grid(Y)
    Zd = _downsample_grid(np.where(np.isnan(Z), np.nan, Z))

    x_arr = Xd[0, :].tolist()
    y_arr = Yd[:, 0].tolist()
    z_data = _safe_list(Zd)
    levels = _contour_levels(Zd)

    zmin = float(np.nanmin(Zd)) if levels else None
    zmax = float(np.nanmax(Zd)) if levels else None

    plot = {
        "type": "heatmap",
        "x": x_arr,
        "y": y_arr,
        "z": z_data,
        "title": title,
        "xlabel": xlabel,
        "ylabel": ylabel,
        "zlabel": zlabel,
        "colorscale": cmap,
        "contour_levels": levels,
        "zmin": zmin,
        "zmax": zmax,
        "shapes": shapes or [],
    }
    if zrange is not None:
        plot["zmin"], plot["zmax"] = float(zrange[0]), float(zrange[1])
    if zmid is not None:
        plot["zmid"] = float(zmid)
    if isolines:
        plot["isolines"] = [
            {
                "z": _safe_list(_downsample_grid(np.asarray(iso["z"], dtype=float))),
                "level": float(iso["level"]),
                "label": str(iso.get("label", "")),
            }
            for iso in isolines
        ]
    if subtitle:
        plot["subtitle"] = subtitle
    return _cased(plot)


def line_plot(x, y, title, xlabel, ylabel,
              color=None, dpi=300, marker=False,
              subtitle: str | None = None) -> dict:
    """Return line plot data dict."""
    if color is None:
        color = LINE_COLORS["primary"]
    x_list = np.array(x).tolist() if not isinstance(x, list) else x
    y_list = np.array(y).tolist() if not isinstance(y, list) else y

    plot = {
        "type": "line",
        "x": x_list,
        "y": y_list,
        "title": title,
        "xlabel": xlabel,
        "ylabel": ylabel,
        "color": color,
    }
    if subtitle:
        plot["subtitle"] = subtitle
    return _cased(plot)


def polar_line_plot(theta, r, title, ylabel,
                    color=None, dpi=300, subtitle=None) -> dict:
    """Return azimuthal profile data as a polar plot.

    `theta` is given in radians and emitted in degrees. The legacy `line`
    keys (`x`, `y`, `xlabel`, `ylabel`, `color`) are kept alongside the polar
    ones so stored runs and any older consumer keep rendering; the frontend
    switches on `type` and offers a Polar/Linear toggle.
    """
    if color is None:
        color = LINE_COLORS["secondary"]
    theta_deg = np.degrees(np.array(theta)).tolist()
    r_list = np.array(r).tolist() if not isinstance(r, list) else r

    plot = {
        "type": "polar",
        # Polar keys
        "theta": theta_deg,
        "r": r_list,
        "rlabel": ylabel,
        # Legacy line keys \u2014 do not remove
        "x": theta_deg,
        "y": r_list,
        "title": title,
        "xlabel": "\u03b8 (\u00b0)",
        "ylabel": ylabel,
        "color": color,
    }
    if subtitle:
        plot["subtitle"] = subtitle
    return _cased(plot)


def multi_line_plot(datasets, title, xlabel, ylabel, dpi=300,
                    subtitle: str | None = None,
                    legacy_xy: bool = False) -> dict:
    """Return multi-line data dict.

    A dataset may carry ``detail: True``: a curve for a reader who wants more
    than the plot's main answer, which the basic interface leaves out.

    ``legacy_xy`` mirrors the first series into the flat ``x``/``y``/``color``
    keys a plain ``line`` plot carries. A consumer that only knows how to read
    ``x``/``y`` — an older stored-run reader, an export script — then still
    sees the first curve exactly as if this plot were a single line, and the
    frontend, which switches on ``type``, draws every series.
    """
    color_cycle = list(LINE_COLORS.values())
    series = []
    for i, ds in enumerate(datasets):
        series.append({
            "x": ds["x"],
            "y": ds["y"],
            "label": ds.get("label", f"Series {i + 1}"),
            "color": ds.get("color", color_cycle[i % len(color_cycle)]),
        })
        if ds.get("detail"):
            series[-1]["detail"] = True
    plot = {
        "type": "multi_line",
        "series": series,
        "title": title,
        "xlabel": xlabel,
        "ylabel": ylabel,
    }
    if legacy_xy and series:
        plot["x"] = series[0]["x"]
        plot["y"] = series[0]["y"]
        plot["color"] = series[0]["color"]
    if subtitle:
        plot["subtitle"] = subtitle
    return _cased(plot)


def polar_multi_plot(theta, series, title, ylabel, subtitle=None) -> dict:
    """Several curves on one polar plot (one per current).

    ``theta`` in radians, emitted in degrees like ``polar_line_plot``.
    ``series`` is ``[{"r": [...], "label": str, "color"?: str}]``. The first
    curve is mirrored into the single-series keys so older readers still draw
    it.
    """
    color_cycle = list(LINE_COLORS.values())
    theta_deg = np.degrees(np.array(theta)).tolist()
    polar_series = []
    for i, s in enumerate(series):
        r_list = np.array(s["r"]).tolist() if not isinstance(s["r"], list) else s["r"]
        polar_series.append({
            "theta": theta_deg,
            "r": r_list,
            "label": s.get("label", f"Series {i + 1}"),
            "color": s.get("color", color_cycle[i % len(color_cycle)]),
        })
    plot = polar_line_plot(theta, polar_series[0]["r"], title, ylabel,
                           color=polar_series[0]["color"], subtitle=subtitle)
    if len(polar_series) > 1:
        plot["polarSeries"] = polar_series
    return _cased(plot)


def polar_surface_plot(mesh, Z, title, xlabel, ylabel, zlabel, window,
                       cmap="viridis", shapes: list[dict] | None = None,
                       subtitle: str | None = None,
                       isolines: list[dict] | None = None,
                       zrange: tuple[float, float] | None = None,
                       z_ref: dict | None = None,
                       valid: np.ndarray | None = None) -> dict:
    """A heatmap on a graded polar mesh.

    ``mesh`` is a ``calculations.mesh.PolarMesh``; ``Z`` is ``(n_theta, n_r)``
    with NaN where there is no value (inside a conductor, outside the window).
    ``x`` and ``y`` carry the plot window ``[min, max]`` — the extent the
    frontend draws — and ``polar_mesh`` the nodes it interpolates between, so
    the map is coloured per screen pixel with no mesh cells showing. Contour
    levels and the colour range come from the values inside the window only.

    ``z_ref`` (``{"plot": key, "scale": s}``) replaces the ``z`` grid with a
    reference to another map of the same run on the same mesh, scaled — for a
    map that is another one in different units (the DC anomaly in nT is the
    cable field in µT × 1000). The frontend resolves it on load
    (``lib/plot-refs.ts``); levels and range are still computed here. An
    isoline may carry ``z_ref`` instead of ``z`` the same way.

    ``valid`` marks the nodes whose values are the picture: inside the window
    and outside every conductor. ``Z`` also carries one node of margin beyond
    each edge, so the cells along it render; the colour range and the contour
    levels come from the valid nodes only.
    """
    x_min, x_max, y_min, y_max = (float(v) for v in window)
    Zf = np.asarray(Z, dtype=float)
    Zr = Zf if valid is None else np.where(valid, Zf, np.nan)
    levels = _contour_levels(Zr) if np.isfinite(Zr).any() else []
    plot = {
        "type": "heatmap",
        "mesh": "polar",
        "polar_mesh": {
            "center": [float(mesh.cx), float(mesh.cy)],
            "r": [float(v) for v in mesh.r],
            "theta": [float(v) for v in np.degrees(mesh.theta)],
        },
        "x": [x_min, x_max],
        "y": [y_min, y_max],
        **({"z_ref": {"plot": str(z_ref["plot"]), "scale": float(z_ref["scale"])}}
           if z_ref else {"z": _safe_list(Zf)}),
        "title": title,
        "xlabel": xlabel,
        "ylabel": ylabel,
        "zlabel": zlabel,
        "colorscale": cmap,
        "contour_levels": levels,
        "zmin": float(np.nanmin(Zr)) if levels else None,
        "zmax": float(np.nanmax(Zr)) if levels else None,
        "shapes": shapes or [],
    }
    if zrange is not None:
        plot["zmin"], plot["zmax"] = float(zrange[0]), float(zrange[1])
    if isolines:
        plot["isolines"] = [
            {
                **({"z_ref": {"plot": str(iso["z_ref"]["plot"]), "scale": float(iso["z_ref"]["scale"])}}
                   if iso.get("z_ref") else {"z": _safe_list(np.asarray(iso["z"], dtype=float))}),
                "level": float(iso["level"]),
                "label": str(iso.get("label", "")),
            }
            for iso in isolines
        ]
    if subtitle:
        plot["subtitle"] = subtitle
    return _cased(plot)


def sea_surface_shapes(seabed_y: float, water_depth: float | None, window) -> list[dict]:
    """The sea-surface line over a cross-section map, when it is on the map.

    The surface lies ``water_depth`` above the seabed (``seabed_y``, in the
    map's frame with the cable at the origin and +y up). Nothing is drawn
    without a water depth or when the surface is above or below the window.
    """
    if water_depth is None:
        return []
    y = float(seabed_y) + float(water_depth)
    _x0, _x1, y0, y1 = window
    if not (y0 <= y <= y1):
        return []
    return [{"type": "hline", "y": y, "label": "Sea surface"}]
