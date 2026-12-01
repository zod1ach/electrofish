"""
Every phrase a plot shows starts with a capital letter; symbols, variables,
units and numbers keep their case. The same rule as the frontend's
``lib/text-case.ts``, on the same examples.
"""

import pytest

from api.plot_helpers import line_plot, multi_line_plot, phrase_case


@pytest.mark.parametrize(("text", "expected"), [
    ("elevation (m)", "Elevation (m)"),
    ("lateral offset (m)", "Lateral offset (m)"),
    ("2,000 stored samples over 652.5 km · seabed from ETOPO 2022",
     "2,000 Stored samples over 652.5 km · Seabed from ETOPO 2022"),
    ("max over one lay length", "Max over one lay length"),
    ("Earth field |B| = 51019 nT; line: cable field equals the Earth field",
     "Earth field |B| = 51019 nT; Line: cable field equals the Earth field"),
    ("z = 1.375 m (p_c/2); 209 × 720 mesh", "z = 1.375 m (p_c/2); 209 × 720 Mesh"),
    ("9 runs · fine mesh · 0.5° resolution", "9 Runs · Fine mesh · 0.5° Resolution"),
    ("a full run · 4 A in each core", "A full run · 4 A In each core"),
])
def test_each_phrase_starts_with_a_capital(text: str, expected: str) -> None:
    assert phrase_case(text) == expected
    assert phrase_case(expected) == expected


@pytest.mark.parametrize("text", [
    "x (m)", "y (m)", "r (m)", "x range", "|B| (µT)", "|ΔB| (nT)",
    "log₁₀(|B_total| / |B_earth|)", "θ (°)", "4.0 s", "km", "nT", "dpi", "", None,
])
def test_symbols_units_and_numbers_keep_their_case(text) -> None:
    assert phrase_case(text) == text


def test_the_plot_helpers_case_what_they_return() -> None:
    plot = line_plot([0, 1], [1, 2], "field along the seabed", "distance (m)", "angle (°)",
                     subtitle="the most disturbed point")
    assert (plot["title"], plot["xlabel"], plot["ylabel"], plot["subtitle"]) == (
        "Field along the seabed", "Distance (m)", "Angle (°)", "The most disturbed point")
    multi = multi_line_plot([{"x": [0, 1], "y": [1, 2], "label": "max over one lay length"}],
                            "|B| envelope", "r (m)", "|B| (µT)")
    assert multi["series"][0]["label"] == "Max over one lay length"
    assert multi["xlabel"] == "r (m)"
