"""Security regression tests — Check 10: AI input trust boundaries."""
import asyncio
import io

import pytest
from fastapi import HTTPException, UploadFile

from app.security import (
    IMAGE_TYPES,
    VIDEO_TYPES,
    save_upload_to_path,
    validate_filename,
    validate_frame_payload,
    validate_image_dimensions,
    validate_inference_fps,
    validate_threshold,
    validate_upload,
    validate_video_metadata,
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
    with pytest.raises(HTTPException) as exc:
        validate_frame_payload("data:text/html;base64,aGVsbG8=", 1024)
    assert exc.value.status_code == 415


def test_rejects_traversal_hidden_and_mismatched_extensions():
    png = b"\x89PNG\r\n\x1a\n" + b"0" * 32
    for name in ("../a.png", "..\\a.png", ".hidden.png", "a.png.exe", "a.jpg", ""):
        with pytest.raises(HTTPException):
            asyncio.run(validate_upload(upload(name, "image/png", png), IMAGE_TYPES, 1024))
    with pytest.raises(HTTPException):
        validate_filename(upload("a\x00.png", "image/png", png), "image/png")


def test_rejects_decompression_bombs():
    import numpy as np

    image = np.zeros((100, 100, 3), dtype=np.uint8)
    with pytest.raises(HTTPException) as exc:
        validate_image_dimensions(image, max_pixels=5_000)
    assert exc.value.status_code == 413
    validate_image_dimensions(image, max_pixels=50_000)


def test_rejects_oversized_video_metadata():
    validate_video_metadata(100, 1920, 1080, max_frames=1000, max_pixels=50_000_000)
    with pytest.raises(HTTPException):
        validate_video_metadata(100_000, 1920, 1080, max_frames=1000, max_pixels=50_000_000)
    with pytest.raises(HTTPException):
        validate_video_metadata(100, 100_000, 100_000, max_frames=1000, max_pixels=50_000_000)


def test_streaming_upload_enforces_byte_limit(tmp_path):
    destination = tmp_path / "upload.bin"
    payload = b"x" * 4096
    with pytest.raises(HTTPException) as exc:
        asyncio.run(save_upload_to_path(upload("a.png", "image/png", payload), destination, 1024))
    assert exc.value.status_code == 413
    assert not destination.exists()

    asyncio.run(save_upload_to_path(upload("a.png", "image/png", payload), destination, 4096))
    assert destination.read_bytes() == payload


def test_malware_scan_fails_closed_when_required_without_scanner():
    from app.config import settings
    from app.malware import scan_bytes

    original = settings.malware_scan_required
    original_host = settings.clamav_host
    settings.malware_scan_required = True
    settings.clamav_host = None
    try:
        with pytest.raises(HTTPException) as exc:
            scan_bytes(b"hello")
        assert exc.value.status_code == 503
    finally:
        settings.malware_scan_required = original
        settings.clamav_host = original_host
