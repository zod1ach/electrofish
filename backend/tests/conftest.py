"""
Shared pytest configuration for the ElectroFISH backend.

═══════════════════════════════════════════════════════════════════════════
HOW TO RUN THE TESTS
═══════════════════════════════════════════════════════════════════════════

Everything runs from the ``backend/`` directory with the project virtualenv.

    # one-time: install the dev-only tools (pytest, httpx)
    .venv/Scripts/python.exe -m pip install -r requirements-dev.txt

    # the whole suite (~10 s)
    .venv/Scripts/python.exe -m pytest

    # one file / one test
    .venv/Scripts/python.exe -m pytest tests/test_physics_golden.py
    .venv/Scripts/python.exe -m pytest -k analytic

    # quiet, with durations, showing xfail reasons
    .venv/Scripts/python.exe -m pytest -q --durations=10 -rxX

Frontend unit tests live separately, under ``frontend/``:

    npm test          # vitest run
    npm run test:watch

Regenerating the golden physics fixtures — only ever do this when a physics
change is *intended*, and say so in the commit message:

    .venv/Scripts/python.exe -m tests.regen_fixtures
    # or, equivalently, through pytest:
    .venv/Scripts/python.exe -m pytest tests/test_physics_golden.py --regen

═══════════════════════════════════════════════════════════════════════════
SAFETY
═══════════════════════════════════════════════════════════════════════════

``tests/__init__.py`` points ``EM_DATA_DIR`` at a fresh temp directory *before*
any ``api`` module is imported, so no test can ever reach the real development
database at ``backend/local_projects.db``. ``assert_not_dev_db`` below is the
belt-and-braces check; every test that touches storage calls it.
"""

import os
from pathlib import Path

import pytest

# Import for the side effect: EM_DATA_DIR is redirected at import time. This
# must stay above any `api.*` import in the suite.
from . import TEST_DATA_DIR  # noqa: F401

# Directory holding the frozen golden JSON fixtures.
FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"

# The real dev database the suite must never touch.
DEV_DB_PATH = Path(__file__).resolve().parent.parent / "local_projects.db"


def pytest_addoption(parser: pytest.Parser) -> None:
    parser.addoption(
        "--regen",
        action="store_true",
        default=False,
        help="Rewrite the golden physics fixtures from the current code instead "
             "of comparing against them. Use only for an intended physics change.",
    )


@pytest.fixture(scope="session")
def regen(request: pytest.FixtureRequest) -> bool:
    """True when the run was started with --regen."""
    return bool(request.config.getoption("--regen"))


@pytest.fixture(scope="session")
def data_dir() -> Path:
    """The throwaway EM_DATA_DIR for this test session."""
    return Path(TEST_DATA_DIR)


@pytest.fixture(autouse=True, scope="session")
def assert_not_dev_db() -> None:
    """Fail the whole session if the storage layer resolved to the dev DB."""
    from api.local_projects import DB_PATH

    resolved = Path(DB_PATH).resolve()
    assert resolved != DEV_DB_PATH.resolve(), (
        f"Tests resolved the database to the real dev DB ({resolved}). "
        "EM_DATA_DIR was not applied before api.local_projects was imported."
    )
    assert str(resolved).startswith(str(Path(TEST_DATA_DIR).resolve())), (
        f"Tests resolved the database outside the temp data dir: {resolved}"
    )
    assert os.environ.get("EM_DATA_DIR") == TEST_DATA_DIR
