"""Security regression tests — Check 10: AI input trust boundaries."""
import asyncio
import io

import pytest
from fastapi import HTTPException, UploadFile

from app.security import (
    IMAGE_TYPES,
    VIDEO_TYPES,
    validate_frame_payload,
    validate_inference_fps,
    validate_threshold,
    validate_upload,
)


def upload(name: str, content_type: str, content: bytes, size=None):
    return UploadFile(
        filename=name,
        file=io.BytesIO(content),
        size=size,
        headers={"content-type": content_type},
    )


def test_accepts_real_png(tmp_path):
    png = b"\x89PNG\r\n\x1a\n" + b"0" * 32
    asyncio.run(validate_upload(upload("a.png", "image/png", png), IMAGE_TYPES, 1024))


def test_rejects_spoofed_image_type():
    with pytest.raises(HTTPException) as exc:
        asyncio.run(validate_upload(
            upload("evil.png", "image/png", b"<svg onload=alert(1)>"), IMAGE_TYPES, 1024
        ))
    assert exc.value.status_code == 400


def test_rejects_svg_even_if_browser_says_image():
    with pytest.raises(HTTPException) as exc:
        asyncio.run(validate_upload(
            upload("evil.svg", "image/svg+xml", b"<svg/>"), IMAGE_TYPES, 1024
        ))
    assert exc.value.status_code == 415


def test_rejects_oversized_upload():
    png = b"\x89PNG\r\n\x1a\n" + b"0" * 32
    with pytest.raises(HTTPException) as exc:
        asyncio.run(validate_upload(upload("a.png", "image/png", png, size=2048), IMAGE_TYPES, 1024))
    assert exc.value.status_code == 413


def test_accepts_mp4_and_rejects_webm_mismatch():
    mp4 = b"\x00\x00\x00\x18ftypisom" + b"0" * 16
    asyncio.run(validate_upload(upload("a.mp4", "video/mp4", mp4), VIDEO_TYPES, 1024))
    with pytest.raises(HTTPException) as exc:
        asyncio.run(validate_upload(upload("a.webm", "video/webm", mp4), VIDEO_TYPES, 1024))
    assert exc.value.status_code == 400


def test_thresholds_must_be_finite_and_bounded():
    assert validate_threshold(0.25, "confidence_threshold") == 0.25
    assert validate_threshold(None, "confidence_threshold") is None
    for bad in (-0.1, 1.1, float("nan"), float("inf"), True):
        with pytest.raises(HTTPException):
            validate_threshold(bad, "confidence_threshold")


def test_fps_must_be_in_range():
    assert validate_inference_fps(5) == 5
    for bad in (0, 31, True):
        with pytest.raises(HTTPException):
            validate_inference_fps(bad)


def test_frame_payload_is_size_limited():
    assert validate_frame_payload("aGVsbG8=", 1024) == "aGVsbG8="
    assert validate_frame_payload("data:image/jpeg;base64,aGVsbG8=", 1024).startswith("data:image")
    with pytest.raises(HTTPException) as exc:
        validate_frame_payload("A" * 100_000, 1024)
    assert exc.value.status_code == 413
    with pytest.raises(HTTPException):
        validate_frame_payload(None, 1024)
