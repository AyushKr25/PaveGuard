"""Per-caller fixed-window rate limiting (Security check 16).

The Next.js proxy already enforces limits, but the AI service is the component
that spends CPU/GPU time and may also be reachable directly inside a private
network. This middleware applies a second limit keyed by the authenticated user
id injected by the proxy (or the peer address for unauthenticated requests).
"""
from __future__ import annotations

import hmac
import time
from dataclasses import dataclass
from typing import Dict, Tuple

from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from app.config import settings

MAX_KEYS = 10_000


@dataclass
class Window:
    count: int
    reset_at: float


class FixedWindowLimiter:
    def __init__(self) -> None:
        self._windows: Dict[str, Window] = {}

    def reset(self) -> None:
        self._windows.clear()

    def check(self, key: str, limit: int, window_seconds: int, now: float | None = None) -> Tuple[bool, int]:
        now = time.monotonic() if now is None else now
        self._prune(now)
        window = self._windows.get(key)
        if window is None or window.reset_at <= now:
            self._windows[key] = Window(count=1, reset_at=now + window_seconds)
            return True, 0
        if window.count >= limit:
            return False, max(1, int(window.reset_at - now) + 1)
        window.count += 1
        return True, 0

    def _prune(self, now: float) -> None:
        if len(self._windows) < MAX_KEYS:
            return
        self._windows = {
            key: window for key, window in self._windows.items() if window.reset_at > now
        }
        while len(self._windows) >= MAX_KEYS:
            self._windows.pop(next(iter(self._windows)))


LIMITER = FixedWindowLimiter()


def reset_rate_limits() -> None:
    LIMITER.reset()


def _rule(method: str, path: str) -> Tuple[str, int, int]:
    if path in ("/predict/frame", "/track/frame"):
        return "frame", 900, 60
    if path == "/predict/image":
        return "image", 60, 60
    if path == "/predict/video":
        return "video", 12, 60
    if path.startswith("/jobs/"):
        return "jobs", 300, 60
    if method == "GET":
        return "read", 300, 60
    return "api", 120, 60


def _identity(request: Request) -> str:
    # X-User-Id is asserted by the proxy, but this middleware runs before the
    # endpoint's verify_secret dependency. Only use that identity after a valid
    # service secret; otherwise an attacker could rotate the header to escape
    # the per-IP bucket.
    secret = settings.ai_service_secret
    provided = request.headers.get("x-ai-service-secret")
    if secret and provided and provided.isascii() and hmac.compare_digest(provided, secret):
        user_id = request.headers.get("x-user-id")
        if user_id:
            return f"user:{user_id}"
    client = request.client.host if request.client else "unknown"
    return f"ip:{client}"


class RateLimitMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        if not settings.rate_limit_enabled or request.url.path in ("/health", "/ready"):
            return await call_next(request)

        bucket, limit, window = _rule(request.method.upper(), request.url.path)
        allowed, retry_after = LIMITER.check(
            f"{bucket}:{_identity(request)}", limit=limit, window_seconds=window
        )
        if not allowed:
            return JSONResponse(
                status_code=429,
                content={"detail": "Too many requests. Try again shortly."},
                headers={
                    "Retry-After": str(retry_after),
                    "X-RateLimit-Limit": str(limit),
                    "X-RateLimit-Remaining": "0",
                },
            )
        return await call_next(request)
