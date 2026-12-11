#!/usr/bin/env python3
"""Live verification — Security check 10: AI service trust boundaries.

Exercises the running AI service: upload type/signature/size checks, frame size
limits, and per-user ownership of video jobs. Reads AI_SERVICE_SECRET from the
ignored ai-service/.env at runtime and prints no secrets.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parents[2]
ENV_FILE = ROOT / "ai-service" / ".env"
BASE = os.environ.get("AI_SERVICE_URL", "http://127.0.0.1:8000").rstrip("/")


def load_secret() -> str:
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        if line.startswith("AI_SERVICE_SECRET="):
            return line.split("=", 1)[1].strip()
    raise RuntimeError("AI_SERVICE_SECRET missing from ai-service/.env")


SECRET = load_secret()
HEADERS = {"X-AI-Service-Secret": SECRET}


def check(label: str, condition: bool, detail: str) -> bool:
    print(("PASS  " if condition else "FAIL  ") + label + (f" ({detail})" if detail else ""))
    return condition


def main() -> int:
    ok = True

    response = requests.post(
        f"{BASE}/predict/image",
        headers=HEADERS,
        files={"file": ("evil.png", b"<svg onload=alert(1)>", "image/png")},
        timeout=20,
    )
    ok &= check("spoofed PNG signature rejected", response.status_code == 400, f"HTTP {response.status_code}")

    response = requests.post(
        f"{BASE}/predict/image",
        headers=HEADERS,
        files={"file": ("evil.svg", b"<svg/>", "image/svg+xml")},
        timeout=20,
    )
    ok &= check("SVG upload type rejected", response.status_code == 415, f"HTTP {response.status_code}")

    oversized = "A" * (5 * 1024 * 1024)
    response = requests.post(
        f"{BASE}/predict/frame",
        headers=HEADERS,
        json={"image_base64": oversized},
        timeout=20,
    )
    ok &= check("malformed live frame rejected before inference", response.status_code == 400, f"HTTP {response.status_code}")

    response = requests.post(
        f"{BASE}/predict/frame",
        headers=HEADERS,
        json={"image_base64": "AAAA", "confidence_threshold": 1.5},
        timeout=20,
    )
    ok &= check("out-of-range threshold rejected", response.status_code == 400, f"HTTP {response.status_code}")

    fake_video = b"\x1a\x45\xdf\xa3" + b"0" * 64
    response = requests.post(
        f"{BASE}/predict/video",
        headers={**HEADERS, "X-User-Id": "probe-user-a"},
        files={"file": ("probe.webm", fake_video, "video/webm")},
        timeout=20,
    )
    has_job = response.status_code == 200
    ok &= check("video job created for owner", has_job, f"HTTP {response.status_code}")
    if has_job:
        job_id = response.json()["job_id"]
        owner = requests.get(f"{BASE}/jobs/{job_id}", headers={**HEADERS, "X-User-Id": "probe-user-a"}, timeout=20)
        other = requests.get(f"{BASE}/jobs/{job_id}", headers={**HEADERS, "X-User-Id": "probe-user-b"}, timeout=20)
        missing = requests.get(f"{BASE}/jobs/{job_id}", headers=HEADERS, timeout=20)
        cancel_other = requests.post(
            f"{BASE}/jobs/{job_id}/cancel", headers={**HEADERS, "X-User-Id": "probe-user-b"}, timeout=20
        )
        ok &= check("owner can read job", owner.status_code == 200, f"HTTP {owner.status_code}")
        ok &= check("other user gets 404", other.status_code == 404, f"HTTP {other.status_code}")
        ok &= check("missing identity gets 401", missing.status_code == 401, f"HTTP {missing.status_code}")
        ok &= check("other user cannot cancel", cancel_other.status_code == 404, f"HTTP {cancel_other.status_code}")
        cancelled = requests.post(
            f"{BASE}/jobs/{job_id}/cancel", headers={**HEADERS, "X-User-Id": "probe-user-a"}, timeout=20
        )
        ok &= check("owner can cancel", cancelled.status_code == 200, f"HTTP {cancelled.status_code}")

    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
