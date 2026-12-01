"""Optional per-launch API token for the packaged desktop app.

This is deliberately small, and exists for one reason: on a shared lab PC
the loopback API should not be readable by every other local process/user
session just because the app happens to be running. There is no login.

Contract
--------
* `EM_API_TOKEN` unset (every dev run, every test, `uvicorn main:app`):
  `require_token` is a no-op and the API needs no token.
* `EM_API_TOKEN` set (the launcher generates a fresh random value per
  launch and passes it to the backend child process): every `/api/*`
  request must present it, in any one of

      X-EM-Token: <token>          request header
      Cookie: em_token=<token>     set on the Electron session before load
      ?em_token=<token>            query parameter (page load / <img> src)

  `GET /api/health` is always exempt so a launcher, a health probe or a
  support script can confirm the backend is alive without holding a secret.

Enforcement happens in two places, which is intentional rather than
redundant: `main.py` installs a middleware that covers every `/api/*` route
without each router having to opt in, and `require_token` is also exported
as a plain FastAPI dependency so an individual sensitive route can declare
it explicitly (`api/local_projects.py` does this for backup/restore).
"""
from __future__ import annotations

import hmac
import os

from fastapi import HTTPException, Request

__all__ = [
    "TOKEN_HEADER",
    "TOKEN_COOKIE",
    "TOKEN_QUERY",
    "EXEMPT_PATHS",
    "configured_token",
    "token_from_request",
    "check_request",
    "require_token",
]

TOKEN_HEADER = "X-EM-Token"
TOKEN_COOKIE = "em_token"
TOKEN_QUERY = "em_token"

#: Paths that never require the token, even when one is configured.
EXEMPT_PATHS = frozenset({"/api/health"})


def configured_token() -> str | None:
    """The token this process demands, or None when the guard is disabled."""
    return os.environ.get("EM_API_TOKEN") or None


def token_from_request(request: Request) -> str | None:
    """Pull the caller's token out of the header, cookie or query string."""
    header = request.headers.get(TOKEN_HEADER)
    if header:
        return header.strip()

    # Also accept the standard Authorization: Bearer form — curl and most
    # HTTP clients make that the path of least resistance.
    authorization = request.headers.get("Authorization", "")
    if authorization.lower().startswith("bearer "):
        candidate = authorization[7:].strip()
        if candidate:
            return candidate

    cookie = request.cookies.get(TOKEN_COOKIE)
    if cookie:
        return cookie.strip()

    query = request.query_params.get(TOKEN_QUERY)
    if query:
        return query.strip()

    return None


def check_request(request: Request) -> None:
    """Raise 401 if this request should carry a token and does not.

    A no-op when `EM_API_TOKEN` is unset, when the path is exempt, and for
    CORS preflight (the browser cannot attach credentials to an OPTIONS).
    """
    expected = configured_token()
    if not expected:
        return
    if request.method == "OPTIONS":
        return
    if request.url.path in EXEMPT_PATHS:
        return

    presented = token_from_request(request)
    # compare_digest, not ==, so a wrong token cannot be recovered by timing.
    if not presented or not hmac.compare_digest(presented, expected):
        raise HTTPException(
            status_code=401,
            detail=(
                "Missing or invalid API token. This backend was started with "
                "EM_API_TOKEN set, so requests must present it."
            ),
        )


def require_token(request: Request) -> None:
    """FastAPI dependency form of :func:`check_request`."""
    check_request(request)
