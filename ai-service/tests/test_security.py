"""Security regression tests — Check 1: Broken Access Control.

These tests exercise verify_secret directly (no model loading) and assert
that every inference/job endpoint declares the dependency. Health/readiness
are intentionally public liveness probes.
"""
import asyncio
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.config import settings
from app.main import app, verify_secret


def call_verify(secret, provided):
    original = settings.ai_service_secret
    settings.ai_service_secret = secret
    headers = {} if provided is None else {"X-AI-Service-Secret": provided}
    try:
        return asyncio.run(verify_secret(SimpleNamespace(headers=headers)))
    finally:
        settings.ai_service_secret = original


def test_unconfigured_secret_denies_by_default():
    with pytest.raises(HTTPException) as exc:
        call_verify(None, "anything")
    assert exc.value.status_code == 503


def test_missing_secret_header_is_unauthorized():
    with pytest.raises(HTTPException) as exc:
        call_verify("configured-secret", None)
    assert exc.value.status_code == 401


def test_wrong_secret_is_unauthorized():
    with pytest.raises(HTTPException) as exc:
        call_verify("configured-secret", "wrong-secret")
    assert exc.value.status_code == 401


def test_rejects_invalid_service_auth_before_reading_body(monkeypatch):
    from app.main import authenticate_body
    from starlette.requests import Request

    monkeypatch.setattr(settings, "ai_service_secret", "configured-secret")

    async def unexpected(*args):
        pytest.fail("An unauthenticated upload must never reach the parser")

    request = Request({"type": "http", "method": "POST", "path": "/predict/image",
                       "headers": []}, receive=unexpected)
    assert asyncio.run(authenticate_body(request, unexpected)).status_code == 401


def test_non_ascii_header_is_unauthorized():
    with pytest.raises(HTTPException) as exc:
        call_verify("configured-secret", "invalid-£")
    assert exc.value.status_code == 401


def test_correct_secret_is_accepted():
    assert call_verify("configured-secret", "configured-secret") is True


def test_every_inference_and_job_endpoint_requires_verification():
    public = {"/health", "/ready", "/openapi.json", "/docs", "/docs/oauth2-redirect", "/redoc"}
    checked = set()
    for route in app.routes:
        path = getattr(route, "path", None)
        if not path or path in public:
            continue
        dependencies = getattr(getattr(route, "dependant", None), "dependencies", [])
        assert any(dep.call is verify_secret for dep in dependencies), (
            f"{path} is missing Depends(verify_secret)"
        )
        checked.add(path)

    expected = {
        "/model",
        "/predict/image",
        "/predict/frame",
        "/track/frame",
        "/predict/video",
        "/jobs/{job_id}",
        "/jobs/{job_id}/cancel",
        "/jobs/{job_id}/result",
        "/severity",
    }
    assert expected <= checked
