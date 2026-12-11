#!/usr/bin/env python3
"""Live verification — Security check 8: profile role escalation.

Creates two disposable users against the hosted Supabase project, proves that a
normal authenticated user cannot change any profile role, and that the
service-role admin path still can. Cleans up every user in a finally block.

Requires the checked-in migration
supabase/migrations/20261211000001_prevent_profile_role_escalation.sql to have
been applied. Reads keys from frontend/.env.local at runtime; prints no secrets.
"""
from __future__ import annotations

import json
import secrets
import sys
import urllib.error
import urllib.request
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


def call(method: str, path: str, *, token: str | None = None, service: bool = False, body=None):
    headers = {"apikey": SERVICE_KEY if service else ANON_KEY, "Content-Type": "application/json"}
    if service:
        headers["Authorization"] = f"Bearer {SERVICE_KEY}"
    elif token:
        headers["Authorization"] = f"Bearer {token}"
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(f"{SUPABASE_URL}{path}", data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            raw = response.read().decode(errors="ignore")
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        raw = error.read().decode(errors="ignore")
        try:
            payload = json.loads(raw) if raw else None
        except json.JSONDecodeError:
            payload = raw
        return error.code, payload


def create_user(label: str) -> tuple[str, str, str]:
    email = f"security-probe-{label}-{secrets.token_hex(6)}@paveguard.invalid"
    password = f"Probe-{secrets.token_urlsafe(18)}!"
    status, payload = call(
        "POST", "/auth/v1/admin/users", service=True,
        body={"email": email, "password": password, "email_confirm": True},
    )
    if status not in (200, 201):
        raise RuntimeError(f"create_user failed: {status} {payload}")
    return payload["id"], email, password


def sign_in(email: str, password: str) -> str:
    status, payload = call(
        "POST", "/auth/v1/token?grant_type=password",
        body={"email": email, "password": password},
    )
    if status != 200:
        raise RuntimeError(f"sign_in failed: {status} {payload}")
    return payload["access_token"]


def role_of(user_id: str):
    status, payload = call("GET", f"/rest/v1/profiles?id=eq.{user_id}&select=role", service=True)
    if status != 200 or not payload:
        raise RuntimeError(f"role lookup failed: {status} {payload}")
    return payload[0]["role"]


def main() -> int:
    created: list[str] = []
    failures: list[str] = []
    try:
        user_a, email_a, password_a = create_user("a")
        created.append(user_a)
        user_b, email_b, password_b = create_user("b")
        created.append(user_b)
        token_a = sign_in(email_a, password_a)

        status, payload = call(
            "PATCH", f"/rest/v1/profiles?id=eq.{user_a}",
            token=token_a, body={"role": "ADMIN"},
        )
        if status in (200, 204) and role_of(user_a) == "ADMIN":
            failures.append("USER self-promoted to ADMIN through PostgREST")
        else:
            print(f"PASS  self-promotion blocked (HTTP {status})")

        status, _ = call(
            "PATCH", f"/rest/v1/profiles?id=eq.{user_b}",
            token=token_a, body={"role": "ADMIN"},
        )
        if role_of(user_b) == "ADMIN":
            failures.append("USER promoted another account to ADMIN")
        else:
            print(f"PASS  cross-account promotion blocked (HTTP {status})")

        status, _ = call(
            "PATCH", f"/rest/v1/profiles?id=eq.{user_a}",
            token=token_a, body={"full_name": "Security Probe"},
        )
        if status not in (200, 204) or role_of(user_a) != "USER":
            failures.append("Normal profile update no longer works")
        else:
            print("PASS  normal profile update still works")

        status, _ = call(
            "PATCH", f"/rest/v1/profiles?id=eq.{user_b}",
            service=True, body={"role": "MANAGER"},
        )
        if status not in (200, 204) or role_of(user_b) != "MANAGER":
            failures.append("Service-role/admin promotion path is broken")
        else:
            print("PASS  service-role role change still works")

        if failures:
            for failure in failures:
                print(f"FAIL  {failure}", file=sys.stderr)
            return 1
        print("PASS  role escalation is blocked at the database layer")
        return 0
    finally:
        for user_id in created:
            status, payload = call("DELETE", f"/auth/v1/admin/users/{user_id}", service=True)
            if status not in (200, 204):
                print(f"WARN  cleanup failed for {user_id}: {status}", file=sys.stderr)


if __name__ == "__main__":
    raise SystemExit(main())
