"""
`api/param_defs.py` must not drift from `frontend/src/lib/shared-param-defs.ts`.

The two files are the same table written twice: the TS half drives the forms
and the batch wizard, the Python half names parameters in backend error
messages and supplies the physical ranges the calculators do not enforce. If a
label changes on one side only, the user is told that "p_c must be greater than
0" while the form calls the field "Conductor Lay Length".

So this test parses the TS source — a regex over the `ParamDef` object literals
is enough, they are hand-written one per line — and compares key, label, unit
and default, group by group. Adding a parameter to one side without the other
fails here, naming exactly what is missing.

If the TS file is ever restructured so the regex stops matching, the test fails
loudly (it asserts the expected number of entries) rather than passing
vacuously.
"""

from __future__ import annotations

import math
import re
from pathlib import Path

import pytest

from api import param_defs

TS_PATH = (
    Path(__file__).resolve().parent.parent.parent
    / "frontend" / "src" / "lib" / "shared-param-defs.ts"
)

#: `{ key: "p_c", label: "Conductor Lay Length", unit: "m", default: 2.75 },`
#: The trailing `(?P<extra>...)` absorbs the optional flags a ParamDef may carry
#: after `default` (currently just `optional: true`). Key, label, unit and
#: default are matched exactly and in order.
_ENTRY = re.compile(
    r"""\{\s*key:\s*"(?P<key>[^"]+)"\s*,
        \s*label:\s*"(?P<label>[^"]*)"\s*,
        \s*unit:\s*"(?P<unit>[^"]*)"\s*,
        \s*default:\s*(?P<default>"[^"]*"|[-+0-9._eE]+)\s*,?
        (?P<extra>[^{}]*?)\s*\}""",
    re.VERBOSE,
)

#: The four groups the TS file declares, paired with their Python counterparts.
GROUPS = {
    "HVAC_CORE_PARAMS": param_defs.HVAC_CORE_PARAMS,
    "HVAC_MAGNETIC_PARAMS": param_defs.HVAC_MAGNETIC_PARAMS,
    "DC_CABLE_PARAMS": param_defs.DC_CABLE_PARAMS,
    "DC_EARTH_PARAMS": param_defs.DC_EARTH_PARAMS,
}


def _parse_group(source: str, name: str) -> list[dict]:
    """The ParamDef literals inside `export const <name>: ... = [ ... ];`."""
    start = source.index(f"export const {name}")
    # The arrays close with `] as const;`, so a bare `];` would run on into the
    # next group and silently merge two tables.
    end = source.index("] as const", start)
    block = source[start:end]
    entries = []
    for match in _ENTRY.finditer(block):
        raw = match.group("default")
        if raw.startswith('"'):
            default = raw[1:-1]
        else:
            default = float(raw.replace("_", ""))
        entries.append({
            "key": match.group("key"),
            "label": match.group("label"),
            "unit": match.group("unit"),
            "default": default,
            "optional": "optional: true" in (match.group("extra") or ""),
        })
    return entries


@pytest.fixture(scope="module")
def ts_source() -> str:
    assert TS_PATH.is_file(), f"shared-param-defs.ts not found at {TS_PATH}"
    return TS_PATH.read_text(encoding="utf-8")


def test_the_typescript_file_still_parses(ts_source: str) -> None:
    """Guard against the regex silently matching nothing after a refactor."""
    total = sum(len(_parse_group(ts_source, name)) for name in GROUPS)
    expected = sum(len(group) for group in GROUPS.values())
    assert total == expected, (
        f"parsed {total} ParamDef literals out of shared-param-defs.ts but "
        f"api/param_defs.py declares {expected}; either a parameter was added on "
        "one side only, or the TS file has been restructured and this test's "
        "regex needs updating"
    )
    assert total >= 26, "the regex matched suspiciously few literals"


@pytest.mark.parametrize("group", sorted(GROUPS))
def test_each_group_has_the_same_keys_in_the_same_order(
    ts_source: str, group: str
) -> None:
    ts_keys = [entry["key"] for entry in _parse_group(ts_source, group)]
    py_keys = [d.key for d in GROUPS[group]]
    assert py_keys == ts_keys, (
        f"{group} differs between shared-param-defs.ts and api/param_defs.py"
    )


@pytest.mark.parametrize("group", sorted(GROUPS))
def test_each_parameter_has_the_same_label_unit_and_default(
    ts_source: str, group: str
) -> None:
    ts_entries = {entry["key"]: entry for entry in _parse_group(ts_source, group)}
    for definition in GROUPS[group]:
        entry = ts_entries[definition.key]
        assert definition.label == entry["label"], definition.key
        assert definition.unit == entry["unit"], definition.key
        if isinstance(entry["default"], str):
            assert definition.default == entry["default"], definition.key
        else:
            assert math.isclose(
                float(definition.default), entry["default"], rel_tol=1e-12
            ), definition.key


@pytest.mark.parametrize("group", sorted(GROUPS))
def test_a_blank_default_is_flagged_optional(ts_source: str, group: str) -> None:
    """A param with an empty default must be marked `optional` in the TS table.

    The model forms build their "required but empty" set from these definitions.
    A param whose default is `""` and which is *not* flagged optional makes a
    brand-new file unsaveable until the user types something. `wmm_date` is the
    case in point: the date is optional (the backend resolves it, and the Earth
    field can come from the map pin), and without the flag it would block
    saving a DC file. Nothing enforces this on the Python side, so it is pinned
    here.
    """
    for entry in _parse_group(ts_source, group):
        if entry["default"] == "":
            assert entry["optional"], (
                f"{group}.{entry['key']} defaults to \"\" but is not marked "
                "`optional: true`, so the forms will refuse to save without it"
            )


def test_every_shared_parameter_is_reachable_through_the_lookup() -> None:
    for group in GROUPS.values():
        for definition in group:
            assert param_defs.label(definition.key) == definition.label
            assert param_defs.default(definition.key) == definition.default


def test_every_constrained_key_is_a_known_parameter() -> None:
    """A constraint on a key nobody sends would never fire — almost always a typo."""
    known = set(param_defs.PARAM_DEFS) | set(param_defs.EXTRA_LABELS)
    unknown = sorted(set(param_defs.CONSTRAINTS) - known)
    assert unknown == [], f"constraints reference unknown keys: {unknown}"


def test_every_positive_length_rejects_zero_and_negatives() -> None:
    for key in ("p_c", "r_AC", "d_s", "s", "d_f", "d_A", "p_A", "r_DC",
                "burial_depth", "return_radius", "return_spacing", "pole_spacing"):
        for bad in (0, -1):
            with pytest.raises(ValueError, match="must be greater than 0"):
                param_defs.check_value(key, bad)
        param_defs.check_value(key, 0.05)


def test_frequency_is_50_or_60_hz_only() -> None:
    """The supply frequency is a 50/60 Hz toggle."""
    for bad in (0, 49.9, 55, 61, 400):
        with pytest.raises(ValueError, match="Frequency must be 50 or 60 Hz"):
            param_defs.check_value("f", bad)
    param_defs.check_value("f", 50)
    param_defs.check_value("f", 60)


def test_harmonics_wire_thickness_and_helix_radius_are_no_longer_parameters() -> None:
    """N_calc is fixed at 10, t is derived from the wire geometry and R_h from s."""
    assert "N_calc" not in param_defs.PARAM_DEFS
    assert "t" not in param_defs.PARAM_DEFS
    assert "R_h" not in param_defs.PARAM_DEFS
    assert "R_h" not in param_defs.CONSTRAINTS


@pytest.mark.parametrize("value", [float("nan"), float("inf"), float("-inf")])
def test_non_finite_is_rejected_for_every_key(value: float) -> None:
    # Including a key with no constraint entry of its own.
    for key in ("p_c", "lay_factor", "a_key_nobody_has_heard_of"):
        with pytest.raises(ValueError, match="finite"):
            param_defs.check_value(key, value)


def test_the_message_uses_the_form_label_not_the_key() -> None:
    with pytest.raises(ValueError) as excinfo:
        param_defs.check_value("p_c", 0)
    assert "Conductor Lay Length" in str(excinfo.value)
    assert "p_c" not in str(excinfo.value)


def test_geometry_inequalities_are_warnings_not_errors() -> None:
    params = {"s": "0.2", "r_AC": "0.1225"}
    warnings = param_defs.geometry_warnings(params)
    assert len(warnings) == 1
    assert "Cable Radius" in warnings[0]
    assert "helix radius (Conductor Spacing / √3)" in warnings[0]
    # A stored helix radius plays no part.
    assert param_defs.geometry_warnings({**params, "R_h": "0.001"}) == warnings
    # The same values must still pass hard validation.
    for key, value in params.items():
        param_defs.check_value(key, float(value))


def test_geometry_warnings_tolerate_missing_and_unparseable_values() -> None:
    assert param_defs.geometry_warnings({}) == []
    assert param_defs.geometry_warnings({"s": "", "r_AC": "abc"}) == []
    assert param_defs.geometry_warnings({"s": "-1", "r_AC": "0.1"}) == []
    assert param_defs.geometry_warnings(None) == []


@pytest.mark.parametrize("preset", sorted(param_defs.HVAC_PRESETS))
def test_each_hvac_preset_passes_validation_without_warnings(preset: str) -> None:
    magnetic, values = param_defs.HVAC_PRESETS[preset]
    for key, value in values.items():
        param_defs.check_value(key, float(value))
    assert param_defs.geometry_warnings({k: str(v) for k, v in values.items()}) == []
    keys = {d.key for d in param_defs.ALL_HVAC_PARAMS} - {"buried", "burial_depth", "water_depth"}
    assert set(values) == keys
    assert magnetic is (preset == "cigre_2")


def test_case_8_is_the_table_defaults() -> None:
    _magnetic, values = param_defs.HVAC_PRESETS["cigre_8"]
    assert values["s"] == 0.1046 and values["I_AC"] == 1135
    assert values["R_s"] == 2.3981512577e-4


def test_the_ts_presets_match_the_python_presets(ts_source: str) -> None:
    """`HVAC_PRESETS` in the TS file carries the same case 2 numbers."""
    start = ts_source.index('id: "cigre_2"')
    block = ts_source[start:ts_source.index("},", ts_source.index("values: {", start))]
    ts_values = {k: float(v) for k, v in re.findall(r"(\w+):\s*([-+0-9.eE]+),", block)}
    _magnetic, values = param_defs.HVAC_PRESETS["cigre_2"]
    assert ts_values == {k: float(v) for k, v in values.items()}
