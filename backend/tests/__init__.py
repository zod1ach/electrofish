"""
ElectroFISH backend test suite.

This package deliberately does work at *import* time: it redirects
``EM_DATA_DIR`` at a throwaway directory before anything under ``api/`` is
imported.  ``api/local_projects.py`` resolves the SQLite path once, at module
import, so the redirect has to happen first or the tests would open the real
development database (``backend/local_projects.db``) and its real projects.

Both entry points into the suite go through this module:

* ``pytest`` imports ``tests.conftest`` (this package's ``__init__`` runs first);
* ``python -m tests.regen_fixtures`` imports ``tests`` before the submodule.

See ``conftest.py`` for how to run the suite.
"""

import atexit
import os
import shutil
import tempfile

# The temp data dir for this process. Exposed so conftest / regen can report it.
TEST_DATA_DIR = os.environ.get("EM_CALCULATOR_TEST_DATA_DIR")

if not TEST_DATA_DIR:
    TEST_DATA_DIR = tempfile.mkdtemp(prefix="em-calculator-tests-")
    os.environ["EM_CALCULATOR_TEST_DATA_DIR"] = TEST_DATA_DIR

    @atexit.register
    def _cleanup_test_data_dir() -> None:
        # Best effort: on Windows the SQLite WAL files are sometimes still
        # mapped when the interpreter exits. A leftover temp dir is harmless.
        shutil.rmtree(TEST_DATA_DIR, ignore_errors=True)

# Set unconditionally: even a pre-existing value must point at the temp dir,
# never at %APPDATA%\EMCalculator or the backend source folder.
os.environ["EM_DATA_DIR"] = TEST_DATA_DIR
