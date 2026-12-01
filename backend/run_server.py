"""
PyInstaller entry point for the bundled backend.

This script is what `em-calculator-backend.exe` runs. It:
- Forces line-buffered stdout/stderr so Electron's child-process pipe sees logs.
- Binds uvicorn to 127.0.0.1 only — the bundled backend is never exposed to
  the network; Electron talks to it on loopback.
- Honours PORT (the launcher picks a free one and passes it down).
- Prints a version/port/data-dir banner and a clean shutdown line, so
  `backend.log` always starts with enough context to read the rest of it.

Environment it honours:
  PORT            port to bind (default 8000; the launcher probes for a free one)
  EM_HOST         bind address (default 127.0.0.1 — do not widen this)
  EM_DATA_DIR     where local_projects.db and backend.log live
  EM_APP_VERSION  app version, from the root package.json via the launcher
  EM_LOG_LEVEL    DEBUG/INFO/WARNING/ERROR (default INFO)
  EM_ACCESS_LOG   "1" to turn uvicorn's per-request access log back on
  EM_API_TOKEN    when set, /api/* requires this token (see api/auth.py)

Do NOT use this script in development — use `uvicorn main:app --reload` instead.
"""
import os
import sys


def main() -> None:
    # Unbuffered output so Electron's stdout pipe is responsive
    try:
        sys.stdout.reconfigure(line_buffering=True)
        sys.stderr.reconfigure(line_buffering=True)
    except (AttributeError, OSError):
        pass

    # Defer the heavy imports until after stdio is configured
    import uvicorn

    from api.logging_setup import configure_logging, get_logger, resolved_level
    from main import APP_VERSION, app

    configure_logging()
    log = get_logger("run_server")

    host = os.getenv("EM_HOST", "127.0.0.1")
    port = int(os.getenv("PORT", "8000"))

    # Off by default: one line per request is noise for a desktop app that
    # makes hundreds of them per run. EM_ACCESS_LOG=1 turns it on when a
    # support case needs to see the traffic.
    access_log = os.getenv("EM_ACCESS_LOG", "").strip() in {"1", "true", "yes", "on"}
    log_level = "debug" if resolved_level() <= 10 else "info"

    log.info(
        "em-calculator-backend %s - binding %s:%s (data dir: %s, access log: %s)",
        APP_VERSION,
        host,
        port,
        os.getenv("EM_DATA_DIR") or "<beside the executable>",
        "on" if access_log else "off",
    )

    try:
        uvicorn.run(app, host=host, port=port, log_level=log_level, access_log=access_log)
    except Exception:
        # Without this the traceback for a bind failure (port taken, firewall)
        # never reaches backend.log, and the launcher's error dialog has
        # nothing useful to show.
        log.exception("uvicorn exited with an error")
        raise
    finally:
        log.info("em-calculator-backend %s stopped", APP_VERSION)


if __name__ == "__main__":
    main()
