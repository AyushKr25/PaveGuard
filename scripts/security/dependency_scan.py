#!/usr/bin/env python3
"""Risk-based dependency audit gate — Security check 28.

Runs `npm audit` (workspace-aware) and, when available, `pip-audit` for the AI
service, then fails only on HIGH/CRITICAL advisories that are not explicitly
allowlisted in scripts/security/dependency_allowlist.json. Moderate findings are
reported but do not fail CI. The allowlist stores advisory IDs, an owner reason
and an expiry date so exceptions cannot rot silently.
"""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ALLOWLIST_PATH = ROOT / "scripts" / "security" / "dependency_allowlist.json"
REQUIREMENTS = [
    ROOT / "ai-service" / "requirements.txt",
    # The production image installs this subset instead of PyTorch/Ultralytics.
    ROOT / "ai-service" / "requirements-production.txt",
]
GATE_SEVERITIES = {"high", "critical"}


def load_allowlist() -> dict[str, dict]:
    if not ALLOWLIST_PATH.exists():
        return {}
    entries = json.loads(ALLOWLIST_PATH.read_text(encoding="utf-8"))
    return {entry["id"]: entry for entry in entries}


def run(command: list[str]) -> str | None:
    executable = shutil.which(command[0])
    if not executable:
        return None
    try:
        result = subprocess.run(
            [executable, *command[1:]], cwd=ROOT, text=True, capture_output=True, check=False
        )
    except OSError:
        return None
    return result.stdout if result.returncode in (0, 1) else None


def npm_findings() -> tuple[int, list[dict]]:
    output = run(["npm", "audit", "--json"])
    if not output:
        return -1, []
    try:
        data = json.loads(output)
    except json.JSONDecodeError:
        return -1, []
    if "metadata" not in data or "error" in data:
        return -1, []
    metadata = data.get("metadata", {}).get("vulnerabilities", {})
    findings: list[dict] = []
    for name, vuln in data.get("vulnerabilities", {}).items():
        for via in vuln.get("via", []):
            if not isinstance(via, dict):
                continue
            findings.append(
                {
                    "ecosystem": "npm",
                    "package": name,
                    "id": via.get("url", "").rsplit("/", 1)[-1],
                    "title": via.get("title", ""),
                    "severity": via.get("severity", vuln.get("severity", "unknown")),
                }
            )
    return metadata.get("total", len(findings)), findings


def pip_findings() -> tuple[int, list[dict]]:
    findings: list[dict] = []
    total = 0
    audited = False
    for requirements in REQUIREMENTS:
        if not requirements.exists():
            continue
        output = run(
            [
                sys.executable,
                "-m",
                "pip_audit",
                "-r",
                str(requirements),
                "--format",
                "json",
                "--no-deps",
            ]
        )
        if not output:
            return -1, []
        audited = True
        try:
            data = json.loads(output)
        except json.JSONDecodeError:
            return -1, []
        for dependency in data.get("dependencies", []):
            total += len(dependency.get("vulns", []))
            for vuln in dependency.get("vulns", []):
                findings.append(
                    {
                        "ecosystem": "pip",
                        "package": dependency.get("name", ""),
                        "id": vuln.get("id", ""),
                        "title": vuln.get("description", "")[:120],
                        "severity": "high",
                    }
                )
    if not audited:
        return 0, []
    return total, findings


def main() -> int:
    allowlist = load_allowlist()
    npm_total, npm = npm_findings()
    pip_total, pip = pip_findings()
    if npm_total < 0 or pip_total < 0:
        print("FAILED: a dependency scan could not complete.", file=sys.stderr)
        return 1
    all_findings = npm + pip
    blocked: list[dict] = []
    allowed: list[dict] = []

    for finding in all_findings:
        entry = allowlist.get(finding["id"])
        if finding["severity"].lower() not in GATE_SEVERITIES:
            continue
        if not entry:
            blocked.append(finding)
            continue
        if entry.get("expires") and date.fromisoformat(entry["expires"]) < date.today():
            blocked.append({**finding, "reason": "allowlist entry expired"})
            continue
        allowed.append({**finding, "reason": entry.get("reason", "")})

    print(
        json.dumps(
            {
                "npm_audit_total": npm_total,
                "pip_audit_total": pip_total,
                "gated_failures": blocked,
                "allowlisted": allowed,
            },
            indent=2,
        )
    )
    if blocked:
        print(
            "FAILED: unallowlisted HIGH/CRITICAL dependency advisories. Upgrade the "
            "affected packages or add a justified, dated entry to "
            "scripts/security/dependency_allowlist.json.",
            file=sys.stderr,
        )
        return 1
    print("PASS: no ungated HIGH/CRITICAL dependency advisories.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
