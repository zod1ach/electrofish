"""Serve the built app for the user manual's screenshots.

The backend runs with its own data folder (in the system temp folder, so a
real database is never touched) and serves frontend/dist, on port 8003:

    backend/.venv/Scripts/python.exe tools/manual/serve.py [--fresh]

--fresh empties the data folder first, so the pictures start from a new
installation.
"""

import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = Path(os.environ.get("EM_MANUAL_DATA", Path(tempfile.gettempdir()) / "em-calculator-manual"))
PORT = int(os.environ.get("EM_MANUAL_PORT", "8003"))


def main() -> None:
    if "--fresh" in sys.argv and DATA.exists():
        shutil.rmtree(DATA)
    DATA.mkdir(parents=True, exist_ok=True)
    os.environ["EM_DATA_DIR"] = str(DATA)
    os.environ["EM_FRONTEND_DIST"] = str(ROOT / "frontend" / "dist")
    os.chdir(ROOT / "backend")
    sys.path.insert(0, str(ROOT / "backend"))

    import uvicorn

    print(f"Manual server: data in {DATA}, http://127.0.0.1:{PORT}/", flush=True)
    uvicorn.run("main:app", host="127.0.0.1", port=PORT, log_level="warning")


if __name__ == "__main__":
    main()
