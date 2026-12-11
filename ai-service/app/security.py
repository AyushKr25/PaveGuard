"""Trust-boundary validation for the AI service (Security check 10).

Uploads and live frames come from authenticated users but are still untrusted:
validate declared type, magic bytes, size, and numeric parameters before any
decoder or model touches the input.
"""
from __future__ import annotations

import math
from typing import Optional, Set

from fastapi import HTTPException, Request, UploadFile

IMAGE_TYPES: Set[str] = {"image/jpeg", "image/png", "image/webp"}
VIDEO_TYPES: Set[str] = {"video/mp4", "video/webm", "video/quicktime"}


def normalized_content_type(file: UploadFile) -> str:
    return (file.content_type or "").split(";", 1)[0].strip().lower()


def _matches_signature(header: bytes, content_type: str) -> bool:
    if content_type == "image/jpeg":
        return header.startswith(b"\xff\xd8\xff")
    if content_type == "image/png":
        return header.startswith(b"\x89PNG\r\n\x1a\n")
    if content_type == "image/webp":
        return header.startswith(b"RIFF") and header[8:12] == b"WEBP"
    if content_type in {"video/mp4", "video/quicktime"}:
        return header[4:8] == b"ftyp"
    if content_type == "video/webm":
        return header.startswith(b"\x1a\x45\xdf\xa3")
    return False


async def validate_upload(
    file: UploadFile,
    allowed_types: Set[str],
    max_bytes: int,
) -> None:
    """Reject wrong types, oversized files and spoofed magic bytes."""
    content_type = normalized_content_type(file)
    if content_type not in allowed_types:
        raise HTTPException(
            status_code=415,
            detail=f"Unsupported file type. Allowed: {', '.join(sorted(allowed_types))}",
        )

    if file.size is not None and file.size > max_bytes:
        raise HTTPException(status_code=413, detail="File too large")

    header = await file.read(16)
    await file.seek(0)
    if not _matches_signature(header, content_type):
        raise HTTPException(status_code=400, detail="File content does not match its declared type")


def validate_threshold(value: Optional[float], name: str) -> Optional[float]:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise HTTPException(status_code=400, detail=f"{name} must be a number between 0 and 1")
    if not math.isfinite(value) or not 0.0 <= float(value) <= 1.0:
        raise HTTPException(status_code=400, detail=f"{name} must be between 0 and 1")
    return float(value)


def validate_inference_fps(value: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 30:
        raise HTTPException(status_code=400, detail="inference_fps must be an integer between 1 and 30")
    return value


def validate_json_request(request: Request, max_bytes: int) -> None:
    """Reject oversized JSON bodies even when Content-Length is absent."""
    content_length = request.headers.get("content-length")
    if content_length:
        try:
            if int(content_length) > max_bytes:
                raise HTTPException(status_code=413, detail="Request body too large")
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid Content-Length")


async def read_json_body(request: Request, max_bytes: int) -> dict:
    validate_json_request(request, max_bytes)
    try:
        raw = await request.body()
    except Exception:
        raise HTTPException(status_code=400, detail="Could not read request body")
    if len(raw) > max_bytes:
        raise HTTPException(status_code=413, detail="Request body too large")
    try:
        import json

        body = json.loads(raw)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="JSON body must be an object")
    return body


def validate_frame_payload(image_base64: object, max_bytes: int) -> str:
    """Bound base64 frame size before decoding it into memory."""
    if not isinstance(image_base64, str) or not image_base64:
        raise HTTPException(status_code=400, detail="image_base64 is required")

    payload = image_base64
    if payload.startswith("data:image"):
        _, _, payload = payload.partition(",")
        if not payload:
            raise HTTPException(status_code=400, detail="Invalid image data URL")

    # 4 base64 characters encode 3 bytes.
    if len(payload) > (max_bytes * 4 // 3) + 8:
        raise HTTPException(status_code=413, detail="Frame too large")
    return image_base64


def validate_timestamp(value: object) -> int:
    if value is None:
        return 0
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise HTTPException(status_code=400, detail="timestamp must be a finite number")
    return int(value)
