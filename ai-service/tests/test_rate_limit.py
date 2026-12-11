"""Security checks 16 and 20 — rate limits and CORS configuration."""
import pytest
from fastapi.testclient import TestClient

from app import rate_limit
from app.config import settings
from app.main import app
from app.rate_limit import FixedWindowLimiter, _identity


def test_fixed_window_allows_limit_then_rejects():
    limiter = FixedWindowLimiter()
    assert limiter.check("k", limit=2, window_seconds=60, now=0) == (True, 0)
    assert limiter.check("k", limit=2, window_seconds=60, now=1) == (True, 0)
    allowed, retry_after = limiter.check("k", limit=2, window_seconds=60, now=2)
    assert allowed is False
    assert retry_after >= 1


def test_fixed_window_resets_and_isolates_keys():
    limiter = FixedWindowLimiter()
    assert limiter.check("a", limit=1, window_seconds=10, now=0)[0] is True
    assert limiter.check("a", limit=1, window_seconds=10, now=5)[0] is False
    assert limiter.check("b", limit=1, window_seconds=10, now=5)[0] is True
    assert limiter.check("a", limit=1, window_seconds=10, now=10)[0] is True


def test_cors_configuration_is_explicit_and_credential_free():
    cors = next(m for m in app.user_middleware if m.cls.__name__ == "CORSMiddleware")
    options = cors.kwargs
    assert options["allow_credentials"] is False
    assert "*" not in options["allow_methods"]
    assert "*" not in options["allow_headers"]
    assert "x-ai-service-secret" in [header.lower() for header in options["allow_headers"]]


def test_preflight_rejects_unknown_origin():
    client = TestClient(app)
    response = client.options(
        "/predict/image",
        headers={
            "Origin": "https://evil.example",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert "access-control-allow-origin" not in response.headers


def test_preflight_allows_configured_origin_without_credentials():
    client = TestClient(app)
    origin = settings.cors_origins[0]
    response = client.options(
        "/predict/image",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,x-ai-service-secret",
        },
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == origin
    assert "access-control-allow-credentials" not in response.headers


def test_user_identity_is_only_trusted_with_valid_service_secret(monkeypatch):
    from starlette.requests import Request

    monkeypatch.setattr(settings, "ai_service_secret", "expected-secret")

    def request(user_id="user-a", secret=None):
        headers = [(b"x-user-id", user_id.encode())]
        if secret:
            headers.append((b"x-ai-service-secret", secret.encode()))
        return Request(
            {
                "type": "http",
                "method": "POST",
                "path": "/predict/video",
                "headers": headers,
                "client": ("203.0.113.10", 1234),
            }
        )

    assert _identity(request(secret="expected-secret")) == "user:user-a"
    assert _identity(request(secret="wrong-secret")) == "ip:203.0.113.10"
    assert _identity(request(secret=None)) == "ip:203.0.113.10"
    # Rotating a spoofed user id must not create a new bucket.
    assert _identity(request(user_id="user-b", secret=None)) == "ip:203.0.113.10"


def test_middleware_returns_429_after_expensive_endpoint_limit(monkeypatch):
    monkeypatch.setattr(settings, "rate_limit_enabled", True)
    monkeypatch.setattr(rate_limit, "LIMITER", FixedWindowLimiter())
    client = TestClient(app)

    statuses = []
    for _ in range(13):
        response = client.post("/predict/video")
        statuses.append(response.status_code)

    assert 429 not in statuses[:12]
    assert statuses[12] == 429
    assert response.headers["retry-after"].isdigit()
