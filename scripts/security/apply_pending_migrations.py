#!/usr/bin/env python3
"""Apply all pending PaveGuard security migrations to hosted Supabase.

Usage (PowerShell):
  $env:SUPABASE_PROJECT_REF = '<project-ref>'
  $env:SUPABASE_MGMT_TOKEN = '<token>'
  python scripts/security/apply_pending_migrations.py
  Remove-Item Env:SUPABASE_MGMT_TOKEN

Preview without a token:
  python scripts/security/apply_pending_migrations.py --dry-run

The Management API token is held in memory only and is never printed or written
to disk. Statements are sent one at a time; the first failure aborts the run so
a partial apply is never reported as success. After a successful apply, the live
role-escalation and cross-user probes run automatically.
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

from apply_pending_role_migration import REF, split_statements, run

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = [
    "20261211000001_prevent_profile_role_escalation.sql",
    "20261212000001_storage_hardening.sql",
    "20261212000002_harden_database_functions.sql",
    "20261212000003_revoke_user_sessions.sql",
]
PROBES = [
    "verify_role_escalation.py",
    "verify_cross_user.py",
]


def statements_for(name: str) -> list[str]:
    sql = (ROOT / "supabase" / "migrations" / name).read_text(encoding="utf-8")
    return split_statements(
        "\n".join(line for line in sql.splitlines() if not line.strip().startswith("--"))
    )


def main() -> int:
    prepared = [(name, statements_for(name)) for name in MIGRATIONS]

    if "--dry-run" in sys.argv:
        total = 0
        for name, statements in prepared:
            total += len(statements)
            print(f"{name}: {len(statements)} statements")
            for index, statement in enumerate(statements, 1):
                first_line = statement.splitlines()[0][:90] if statement.splitlines() else ""
                print(f"  [{index}] {first_line}")
        print(f"Dry run only: {total} statements across {len(prepared)} migrations; no changes made.")
        return 0

    if not REF:
        print("Set SUPABASE_PROJECT_REF to select the target project.", file=sys.stderr)
        return 2
    token = os.environ.get("SUPABASE_MGMT_TOKEN")
    if not token:
        print(
            f"SUPABASE_MGMT_TOKEN is not set for project {REF}. Run:\n"
            "  $env:SUPABASE_MGMT_TOKEN = '<token>'\n"
            "  python scripts/security/apply_pending_migrations.py\n"
            "  Remove-Item Env:SUPABASE_MGMT_TOKEN\n"
            "Preview without a token:\n"
            "  python scripts/security/apply_pending_migrations.py --dry-run",
            file=sys.stderr,
        )
        return 2

    for name, statements in prepared:
        print(f"Applying {name}: {len(statements)} statements")
        for index, statement in enumerate(statements, 1):
            ok, message = run(token, statement)
            label = statement.replace("\n", " ")[:70]
            print(
                f"  [{index}/{len(statements)}] {'ok' if ok else 'FAIL'}: {label}"
                + ("" if ok else f" -> {message}")
            )
            if not ok:
                print(
                    f"FAILED: {name} statement {index} did not apply; no later statements "
                    "were sent. The database may be partially migrated. Do not mark the "
                    "affected security checks live-complete.",
                    file=sys.stderr,
                )
                return 1

    print("All migrations applied. Running live probes...")
    result = 0
    for probe in PROBES:
        code = subprocess.call([sys.executable, str(ROOT / "scripts" / "security" / probe)], cwd=ROOT)
        if code != 0:
            result = code
    return result


if __name__ == "__main__":
    raise SystemExit(main())
