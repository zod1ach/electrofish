"""Central logging configuration and traceback helpers.

Why this exists: reducing an exception to a one-line message (`str(exc)`)
stored on a row or returned in a response throws away the traceback — the
only part that says *where* it broke. When a user sends in
`backend.log` after a failed run, that log has to contain enough to diagnose
the failure without a reproduction.

Usage
-----
`configure_logging()` is called once, at import of `main`, and is safe to
call again (it is idempotent). Everything else just does::

    from api.logging_setup import get_logger, log_exception

    log = get_logger(__name__)

    try:
        ...
    except Exception as exc:
        log_exception(log, "run %s failed", run_id, exc=exc)
        record_error(str(exc))     # keep the short message for the UI

`log_exception` writes the message at ERROR with the full traceback attached
while leaving the caller free to keep storing the short string for display.

Level comes from `EM_LOG_LEVEL` (default INFO); `EM_LOG_LEVEL=DEBUG` turns on
the noisy paths without a code change.
"""
from __future__ import annotations

import logging
import os
import sys

__all__ = ["configure_logging", "get_logger", "log_exception", "resolved_level"]

LOG_FORMAT = "%(asctime)s %(levelname)-8s %(name)s: %(message)s"
DATE_FORMAT = "%Y-%m-%d %H:%M:%S"

_configured = False


def resolved_level() -> int:
    """The level named by EM_LOG_LEVEL, defaulting to INFO."""
    raw = (os.environ.get("EM_LOG_LEVEL") or "INFO").strip().upper()
    level = logging.getLevelName(raw)
    return level if isinstance(level, int) else logging.INFO


def configure_logging(force: bool = False) -> logging.Logger:
    """Install the root handler once. Returns the app's base logger.

    Writes to stderr, which is what the Electron launcher tees into
    `backend.log`. Uvicorn installs its own handlers for its own loggers; we
    deliberately leave those alone and only take responsibility for the root
    logger so application logs are formatted consistently either way.
    """
    global _configured
    level = resolved_level()

    if _configured and not force:
        logging.getLogger().setLevel(level)
        return logging.getLogger("em")

    root = logging.getLogger()
    if force:
        for handler in list(root.handlers):
            root.removeHandler(handler)

    if not root.handlers:
        handler = logging.StreamHandler(sys.stderr)
        handler.setFormatter(logging.Formatter(LOG_FORMAT, datefmt=DATE_FORMAT))
        root.addHandler(handler)

    root.setLevel(level)
    _configured = True
    return logging.getLogger("em")


def get_logger(name: str | None = None) -> logging.Logger:
    """A logger under the `em.` namespace, configuring logging on first use."""
    configure_logging()
    if not name or name == "__main__":
        return logging.getLogger("em")
    short = name.split(".")[-1]
    return logging.getLogger(f"em.{short}")


def log_exception(
    logger: logging.Logger,
    message: str,
    *args: object,
    exc: BaseException | None = None,
) -> None:
    """Log `message` at ERROR with a full traceback attached.

    Pass `exc` explicitly when you are outside the `except` block that caught
    it; inside one, `exc_info=True` picks up the live exception either way.
    """
    if exc is not None:
        logger.error(message, *args, exc_info=exc)
    else:
        logger.error(message, *args, exc_info=True)
