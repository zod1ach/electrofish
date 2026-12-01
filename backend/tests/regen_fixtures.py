"""
Rewrite the golden physics fixtures from the current code.

    cd backend
    .venv/Scripts/python.exe -m tests.regen_fixtures            # all cases
    .venv/Scripts/python.exe -m tests.regen_fixtures dc_bipole_grid50

Equivalent through pytest:

    .venv/Scripts/python.exe -m pytest tests/test_physics_golden.py --regen

⚠ Regenerating is how a physics regression gets *accepted*. Only run it when
the change in the numbers is intended, and review the resulting diff — the
fixtures are the record that `backend/calculations/` still matches the MATLAB
port it was ported from.
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

from . import TEST_DATA_DIR
from .golden_cases import CASES, CASES_BY_NAME, snapshot

FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"


def write_fixture(case) -> Path:
    FIXTURES_DIR.mkdir(parents=True, exist_ok=True)
    path = FIXTURES_DIR / case.fixture_file
    started = time.perf_counter()
    data = snapshot(case)
    elapsed = time.perf_counter() - started
    path.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    print(f"  wrote {path.name}  ({elapsed:.2f} s)")
    return path


def main(argv: list[str]) -> int:
    names = argv[1:]
    if names:
        unknown = [n for n in names if n not in CASES_BY_NAME]
        if unknown:
            print(f"Unknown case(s): {', '.join(unknown)}", file=sys.stderr)
            print(f"Known cases: {', '.join(CASES_BY_NAME)}", file=sys.stderr)
            return 2
        cases = [CASES_BY_NAME[n] for n in names]
    else:
        cases = CASES

    print(f"EM_DATA_DIR -> {TEST_DATA_DIR}")
    print(f"Regenerating {len(cases)} golden fixture(s) in {FIXTURES_DIR}")
    started = time.perf_counter()
    for case in cases:
        write_fixture(case)
    print(f"Done in {time.perf_counter() - started:.2f} s")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
