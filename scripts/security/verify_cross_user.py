#!/usr/bin/env python3
"""Live verification — Security checks 12 and 17: cross-user isolation.

Creates two disposable USER accounts and proves that one account cannot read,
modify, aggregate, or sign URLs for the other account's data. Requires the
pending migrations to be applied:

  20261211000001_prevent_profile_role_escalation.sql
  20261212000001_storage_hardening.sql
  20261212000002_harden_database_functions.sql

Reads keys from frontend/.env.local at runtime; prints no secrets. Every user,
detection and storage object created by the probe is removed in a finally block.
"""
from __future__ import annotations

import json
import secrets
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENV_FILE = ROOT / "frontend" / ".env.local"


def load_env() -> dict[str, str]:
    values: dict[str, str] = {}
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip().strip('"').strip("'")
    return values


ENV = load_env()
SUPABASE_URL = ENV["NEXT_PUBLIC_SUPABASE_URL"].rstrip("/")
ANON_KEY = ENV.get("NEXT_PUBLIC_SUPABASE_ANON_KEY") or ENV["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"]
SERVICE_KEY = ENV["SUPABASE_SERVICE_ROLE_KEY"]

# 1x1 transparent PNG.
PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
    "0000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082"
)


def call(
    method: str,
    path: str,
    *,
    token: str | None = None,
    service: bool = False,
    body=None,
    raw: bytes | None = None,
    content_type: str = "application/json",
    prefer: str | None = None,
):
    headers = {
        "apikey": SERVICE_KEY if service else ANON_KEY,
        "Content-Type": content_type,
    }
    if prefer:
        headers["Prefer"] = prefer
    if service:
        headers["Authorization"] = f"Bearer {SERVICE_KEY}"
    elif token:
        headers["Authorization"] = f"Bearer {token}"
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    request = urllib.request.Request(
        f"{SUPABASE_URL}{path}", data=data, method=method, headers=headers
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            payload = response.read()
            if content_type == "application/json":
                text = payload.decode(errors="ignore")
                return response.status, json.loads(text) if text else None
            return response.status, payload
    except urllib.error.HTTPError as error:
        payload = error.read()
        try:
            return error.code, json.loads(payload.decode(errors="ignore"))
        except (json.JSONDecodeError, UnicodeDecodeError):
            return error.code, payload[:200]


def create_user(label: str) -> tuple[str, str, str]:
    email = f"security-probe-{label}-{secrets.token_hex(6)}@paveguard.invalid"
    password = f"Probe-{secrets.token_urlsafe(18)}!"
    status, payload = call(
        "POST",
        "/auth/v1/admin/users",
        service=True,
        body={"email": email, "password": password, "email_confirm": True},
    )
    if status not in (200, 201):
        raise RuntimeError(f"create_user failed: {status} {payload}")
    return payload["id"], email, password


def sign_in(email: str, password: str) -> str:
    status, payload = call(
        "POST",
        "/auth/v1/token?grant_type=password",
        body={"email": email, "password": password},
    )
    if status != 200:
        raise RuntimeError(f"sign_in failed: {status} {payload}")
    return payload["access_token"]


def insert_detection(user_id: str, token: str, latitude: float, longitude: float) -> str:
    status, payload = call(
        "POST",
        "/rest/v1/detections",
        token=token,
        body={
            "user_id": user_id,
            "detection_type": "image",
            "severity_level": "LOW",
            "severity_score": 0.1,
            "severity_confidence": 0.5,
            "confidence": 0.9,
            "latitude": latitude,
            "longitude": longitude,
            "source": "upload",
        },
        prefer="return=representation",
    )
    if status not in (200, 201) or not payload:
        raise RuntimeError(f"insert_detection failed: {status} {payload}")
    return payload[0]["id"]


def main() -> int:
    users: list[str] = []
    detections: list[str] = []
    objects: list[str] = []
    failures: list[str] = []

    def check(name: str, ok: bool, detail: str = "") -> None:
        if ok:
            print(f"PASS  {name}")
        else:
            failures.append(f"{name}{f' ({detail})' if detail else ''}")

    try:
        user_a, email_a, password_a = create_user("cross-a")
        users.append(user_a)
        user_b, email_b, password_b = create_user("cross-b")
        users.append(user_b)
        token_a = sign_in(email_a, password_a)
        token_b = sign_in(email_b, password_b)

        detection_a = insert_detection(user_a, token_a, 12.9716000, 77.5946000)
        detections.append(detection_a)
        detection_b = insert_detection(user_b, token_b, 12.9716000, 77.5946000)
        detections.append(detection_b)

        status, payload = call(
            "GET", f"/rest/v1/detections?id=eq.{detection_a}&select=id", token=token_b
        )
        check("cross-user detection read is empty", status == 200 and payload == [], f"HTTP {status}: {payload}")

        status, payload = call(
            "PATCH",
            f"/rest/v1/detections?id=eq.{detection_a}",
            token=token_b,
            body={"status": "archived"},
            prefer="return=representation",
        )
        check("cross-user detection update changes no rows", payload in ([], None), f"HTTP {status}: {payload}")

        status, payload = call(
            "DELETE",
            f"/rest/v1/detections?id=eq.{detection_a}",
            token=token_b,
            prefer="return=representation",
        )
        check("cross-user detection delete removes no rows", payload in ([], None), f"HTTP {status}: {payload}")

        status, payload = call(
            "POST",
            "/rest/v1/detections",
            token=token_b,
            body={
                "user_id": user_a,
                "detection_type": "image",
                "severity_level": "LOW",
                "severity_score": 0.1,
                "severity_confidence": 0.5,
                "confidence": 0.9,
                "source": "upload",
            },
            prefer="return=representation",
        )
        check("inserting into another user's account is rejected", status >= 400, f"HTTP {status}")
        if status < 400 and payload:
            detections.append(payload[0]["id"])

        status, payload = call(
            "PATCH",
            f"/rest/v1/detections?id=eq.{detection_a}",
            token=token_a,
            body={"user_id": user_b},
            prefer="return=representation",
        )
        check("owner column cannot be reassigned", status >= 400 or payload in ([], None), f"HTTP {status}: {payload}")

        status, payload = call(
            "POST",
            "/rest/v1/rpc/get_user_detection_stats",
            token=token_a,
            body={"p_user_id": user_b},
        )
        check("cross-user stats RPC is denied", status >= 400, f"HTTP {status}: {payload}")

        status, payload = call(
            "POST",
            "/rest/v1/rpc/aggregate_track_severity",
            token=token_a,
            body={"p_detection_id": detection_b},
        )
        check("cross-user track aggregation RPC is denied", status >= 400, f"HTTP {status}: {payload}")

        status, payload = call(
            "POST",
            "/rest/v1/rpc/get_detections_near",
            token=token_a,
            body={
                "p_latitude": 12.9716,
                "p_longitude": 77.5946,
                "p_radius_meters": 100,
                "p_limit": 50,
            },
        )
        ids = [row.get("id") for row in payload] if status == 200 and isinstance(payload, list) else []
        check(
            "nearby RPC does not leak another user's detections",
            status == 200 and detection_b not in ids and detection_a in ids,
            f"HTTP {status}: {payload}",
        )

        object_path = f"{user_a}/{uuid.uuid4()}.png"
        status, payload = call(
            "POST",
            f"/storage/v1/object/detection-images/{object_path}",
            token=token_a,
            raw=PNG,
            content_type="image/png",
        )
        check("owner can upload to own storage folder", status in (200, 201), f"HTTP {status}: {payload}")
        if status in (200, 201):
            objects.append(object_path)

        if objects:
            status, payload = call(
                "POST",
                "/storage/v1/object/sign/detection-images/" + object_path,
                token=token_b,
                body={"expiresIn": 60},
            )
            check("cross-user signed URL is denied", status >= 400, f"HTTP {status}: {payload}")

            status, payload = call(
                "GET",
                "/storage/v1/object/detection-images/" + object_path,
                token=token_b,
                content_type="application/octet-stream",
            )
            check("cross-user object download is denied", status >= 400, f"HTTP {status}")

        status, payload = call(
            "GET", f"/rest/v1/detections?id=eq.{detection_a}&select=id,user_id,status", service=True
        )
        check(
            "victim row is unchanged after attacks",
            status == 200
            and payload
            and payload[0]["user_id"] == user_a
            and payload[0]["status"] == "active",
            f"HTTP {status}: {payload}",
        )
    except Exception as error:  # noqa: BLE001 - probe must still clean up
        failures.append(f"probe error: {error}")
    finally:
        for object_path in objects:
            call(
                "DELETE",
                "/storage/v1/object/detection-images",
                service=True,
                body={"prefixes": [object_path]},
            )
        for detection_id in detections:
            call("DELETE", f"/rest/v1/detections?id=eq.{detection_id}", service=True)
        for user_id in users:
            status, payload = call("DELETE", f"/auth/v1/admin/users/{user_id}", service=True)
            if status not in (200, 204):
                print(f"WARN  user cleanup failed: {status}", file=sys.stderr)

    if failures:
        for failure in failures:
            print(f"FAIL  {failure}", file=sys.stderr)
        print(
            f"{len(failures)} isolation check(s) failed. If the pending migrations are not "
            "applied to this project yet, this is expected: apply them, then rerun this probe.",
            file=sys.stderr,
        )
        return 1
    print("PASS  cross-user table, RPC and storage isolation verified")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
