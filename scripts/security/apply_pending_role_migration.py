#!/usr/bin/env python3
"""Apply the role-escalation migration to the hosted Supabase project.

Usage (PowerShell):
  $env:SUPABASE_PROJECT_REF = '<project-ref>'
  $env:SUPABASE_MGMT_TOKEN = '<token>'
  python scripts/security/apply_pending_role_migration.py
  Remove-Item Env:SUPABASE_MGMT_TOKEN

The token is read from the environment, sent only to api.supabase.com, never
written to disk or printed. On success the live two-account probe runs.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / "supabase" / "migrations" / "20261211000001_prevent_profile_role_escalation.sql"
PROBE = ROOT / "scripts" / "security" / "verify_role_escalation.py"
REF = os.environ.get("SUPABASE_PROJECT_REF", "").strip()
URL = f"https://api.supabase.com/v1/projects/{REF}/database/query"


def split_statements(sql: str):
    """Split on top-level semicolons, respecting $$ bodies and quoted strings."""
    out, buf, i, n = [], [], 0, len(sql)
    in_dollar = False
    in_single = False
    while i < n:
        ch = sql[i]
        two = sql[i:i + 2]
        if not in_single and two == "$$":
            in_dollar = not in_dollar
            buf.append(two)
            i += 2
            continue
        if not in_dollar and ch == "'":
            in_single = not in_single
            buf.append(ch)
            i += 1
            continue
        if ch == ";" and not in_dollar and not in_single:
            statement = "".join(buf).strip()
            if statement:
                out.append(statement)
            buf = []
            i += 1
            continue
        buf.append(ch)
        i += 1
    tail = "".join(buf).strip()
    if tail:
        out.append(tail)
    return out


def run(token: str, statement: str) -> tuple[bool, str]:
    if not re.fullmatch(r"[a-z0-9]{20}", REF):
        return False, "Set SUPABASE_PROJECT_REF to the intended project reference before applying migrations."
    request = urllib.request.Request(
        URL,
        data=json.dumps({"query": statement}).encode(),
        method="POST",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return True, f"HTTP {response.status}"
    except urllib.error.HTTPError as error:
        return False, f"Management API returned HTTP {error.code}"


def main() -> int:
    sql = MIGRATION.read_text(encoding="utf-8")
    statements = split_statements("\n".join(
        line for line in sql.splitlines() if not line.strip().startswith("--")
    ))

    if "--dry-run" in sys.argv:
        print(f"Dry run: {MIGRATION.name} -> {len(statements)} statements")
        for index, statement in enumerate(statements, 1):
            print(f"  [{index}/{len(statements)}] {statement.splitlines()[0][:90]}")
        print("No database changes were made.")
        return 0

    if not REF:
        print("Set SUPABASE_PROJECT_REF to select the target project.", file=sys.stderr)
        return 2
    token = os.environ.get("SUPABASE_MGMT_TOKEN")
    if not token:
        print(
            "SUPABASE_MGMT_TOKEN is not set. Run:\n"
            "  $env:SUPABASE_MGMT_TOKEN = '<token>'\n"
            "  python scripts/security/apply_pending_role_migration.py\n"
            "  Remove-Item Env:SUPABASE_MGMT_TOKEN\n"
            "Preview the statements without a token:\n"
            "  python scripts/security/apply_pending_role_migration.py --dry-run",
            file=sys.stderr,
        )
        return 2

    print(f"Applying {MIGRATION.name}: {len(statements)} statements")

    for index, statement in enumerate(statements, 1):
        ok, message = run(token, statement)
        label = statement.replace("\n", " ")[:70]
        print(f"  [{index}/{len(statements)}] {'ok' if ok else 'FAIL'}: {label}" + ("" if ok else f" -> {message}"))
        if not ok:
            remaining = len(statements) - index
            print(
                f"FAILED: statement {index} did not apply; {remaining} later statement(s) "
                "were not sent. Do not treat check 8 as closed.",
                file=sys.stderr,
            )
            return 1

    print("Migration applied. Running live two-account escalation probe...")
    return subprocess.call([sys.executable, str(PROBE)], cwd=ROOT)


if __name__ == "__main__":
    raise SystemExit(main())
