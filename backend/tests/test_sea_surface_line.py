"""The sea-surface line on cross-section maps, and the cable files' water depth.

A cross-section run with a water depth draws a "Sea surface" line on its maps
when the surface lies inside the plotted window, ``water_depth`` above the
seabed (the burial depth above the cable centre, or the cable's base when it
lies on the seabed). Without a water depth, or with the surface outside the
window, nothing is added.
"""

from __future__ import annotations

import pytest

from api import dc_bipole, hvac_nonmagnetic, param_defs, run_engine
from api.dc_bipole import DCBipoleParams
from api.hvac_nonmagnetic import HvacNonmagParams
from api.plot_helpers import sea_surface_shapes


def _surface_lines(out: dict, key: str = "magnetic_surface") -> list[dict]:
    assert out.get("status") != "error", out.get("message")
    shapes = out["plots"][key].get("shapes") or []
    return [s for s in shapes if s.get("type") == "hline" and s.get("label") == "Sea surface"]


def test_helper_draws_only_inside_the_window() -> None:
    window = (-1.0, 1.0, -1.0, 1.0)
    assert sea_surface_shapes(0.5, 0.25, window) == [{"type": "hline", "y": 0.75, "label": "Sea surface"}]
    assert sea_surface_shapes(0.5, 2.0, window) == []
    assert sea_surface_shapes(0.5, None, window) == []


def test_hvac_surface_laid_map_has_the_sea_surface_inside_the_window() -> None:
    out = hvac_nonmagnetic.compute(HvacNonmagParams(mesh="standard", water_depth=0.8))
    lines = _surface_lines(out)
    assert len(lines) == 1
    # Seabed at the cable's base (−r_AC), the surface 0.8 m above it.
    assert lines[0]["y"] == pytest.approx(-0.1225 + 0.8)
    assert len(_surface_lines(out, "electric_surface")) == 1


def test_hvac_sea_surface_outside_the_window_is_not_drawn() -> None:
    out = hvac_nonmagnetic.compute(HvacNonmagParams(mesh="standard", buried=True, burial_depth=0.5,
                                                    water_depth=30.0))
    assert _surface_lines(out) == []
    # The seabed line of a buried cable is still there.
    labels = [s.get("label") for s in out["plots"]["magnetic_surface"]["shapes"] if s.get("type") == "hline"]
    assert labels == ["Seabed"]


def test_no_sea_surface_without_a_water_depth() -> None:
    assert _surface_lines(hvac_nonmagnetic.compute(HvacNonmagParams(mesh="standard"))) == []
    assert _surface_lines(dc_bipole.compute(DCBipoleParams(mesh="standard")), "cable_field") == []


def test_dc_buried_map_has_the_sea_surface_above_the_seabed() -> None:
    out = dc_bipole.compute(DCBipoleParams(mesh="standard", buried=True, burial_depth=0.5, water_depth=0.3))
    lines = _surface_lines(out, "cable_field")
    assert len(lines) == 1
    assert lines[0]["y"] == pytest.approx(0.8)
    assert len(_surface_lines(out, "perturbation")) == 1


def test_dc_sea_surface_outside_the_window_is_not_drawn() -> None:
    out = dc_bipole.compute(DCBipoleParams(mesh="standard", water_depth=50.0))
    assert _surface_lines(out, "cable_field") == []


def test_water_depth_is_an_optional_cable_parameter() -> None:
    for group in (param_defs.HVAC_CORE_PARAMS, param_defs.DC_CABLE_PARAMS):
        keys = [d.key for d in group]
        assert keys.index("water_depth") == keys.index("burial_depth") + 1
    assert param_defs.default("water_depth") == ""
    assert param_defs.label("water_depth") == "Water Depth"


@pytest.mark.parametrize("value", ["", "40", "not a number"])
def test_a_file_water_depth_is_not_read_by_the_cross_section_model(value: str) -> None:
    """The run reads only its water depth option; the file's value never fails a run."""
    params = {d.key: str(d.default) for d in param_defs.ALL_DC_PARAMS}
    params["water_depth"] = value
    _kind, model = run_engine.build_cross_section_model("dc-cross-section", {"params": params}, {})
    assert model.water_depth is None
    hvac = {d.key: str(d.default) for d in param_defs.HVAC_CORE_PARAMS}
    hvac["water_depth"] = value
    _kind, model = run_engine.build_cross_section_model("hvac-cross-section", {"params": hvac}, {})
    assert model.water_depth is None
