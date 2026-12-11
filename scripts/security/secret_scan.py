#!/usr/bin/env python3
"""Repository secret scanner — Security Check 3.

Scans source/configuration and the Next.js production build for confidential
credentials. NEXT_PUBLIC Supabase URL and anon/publishable keys are public by
design; service-role keys, management tokens, private keys and the AI service
secret are confidential. Values are never printed.
"""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SKIP_DIRS = {".git", "node_modules", "venv", ".venv", "__pycache__", "datasets", "weights", "coverage"}
SKIP_SUFFIXES = {".pt", ".png", ".jpg", ".jpeg", ".gif", ".mp4", ".zip", ".ico", ".lock", ".map"}
MAX_FILE_SIZE = 4 * 1024 * 1024

PATTERNS = [
    ("Supabase personal access token", re.compile(r"sbp_[a-f0-9]{40}")),
    ("GitHub token", re.compile(r"gh[pousr]_[A-Za-z0-9]{36,}")),
    ("AWS access key", re.compile(r"AKIA[0-9A-Z]{16}")),
    ("Stripe live secret key", re.compile(r"sk_live_[0-9a-zA-Z]{24,}")),
    ("Google API key", re.compile(r"AIza[0-9A-Za-z_-]{35}")),
    ("Private key", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----")),
    ("Confidential credential assignment", re.compile(
        r"(?:SUPABASE_SERVICE_ROLE_KEY|AI_SERVICE_SECRET|DB_PASSWORD|CLIENT_SECRET)\s*[:=]\s*['\"]?([^\s'\"#]{12,})"
    )),
]
# Ignored env files are the intended secret stores, not leaked build artifacts.
ENV_STORES = {"frontend/.env.local", "ai-service/.env"}
PLACEHOLDER_PREFIXES = (
    "$", "<", "process.env", "os.environ", "os.getenv", "settings.", "field(",
    "env(", "none", "null", "your-", "your_", "replace", "example", "placeholder",
    "change-me", "test-ai-secret",
)


def is_placeholder(value: str) -> bool:
    lowered = value.strip().lower()
    return lowered.startswith(PLACEHOLDER_PREFIXES)


def local_secret_values():
    """Load real secrets from ignored env files for exact-value leak checks."""
    values = set()
    for rel, keys in (
        ("frontend/.env.local", ("SUPABASE_SERVICE_ROLE_KEY", "AI_SERVICE_SECRET")),
        ("ai-service/.env", ("AI_SERVICE_SECRET", "SUPABASE_SERVICE_ROLE_KEY")),
    ):
        path = ROOT / rel
        if not path.exists():
            continue
        for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
            if "=" not in line or line.lstrip().startswith("#"):
                continue
            key, value = line.split("=", 1)
            if key.strip() in keys and len(value.strip()) >= 12 and "change-me" not in value:
                values.add(value.strip())
    return values


def files_to_scan():
    for base, dirs, files in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in files:
            path = Path(base) / name
            if path.suffix.lower() in SKIP_SUFFIXES or path.stat().st_size > MAX_FILE_SIZE:
                continue
            yield path


def main():
    findings = []
    secrets = local_secret_values()
    for path in files_to_scan():
        rel = path.relative_to(ROOT).as_posix()
        if rel in ENV_STORES:
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        for label, pattern in PATTERNS:
            for match in pattern.finditer(text):
                value = match.group(1) if match.groups() else match.group(0)
                if is_placeholder(value):
                    continue
                offset = match.start(1) if match.groups() else match.start()
                findings.append({"file": rel, "type": label, "line": text.count("\n", 0, offset) + 1})
        for _secret in secrets:
            if _secret in text:
                findings.append({"file": rel, "type": "Exact ignored-env secret value", "line": 0})

    # A tracked .env file is a leak even if this scan finds no recognizable key.
    import subprocess
    tracked = subprocess.run(["git", "ls-files"], cwd=ROOT, text=True, capture_output=True).stdout.splitlines()
    for rel in tracked:
        name = Path(rel).name
        if name.startswith(".env") and name != ".env.example":
            findings.append({"file": rel, "type": "Tracked environment file", "line": 0})

    print(json.dumps({"files_scanned": sum(1 for _ in files_to_scan()), "confidential_findings": findings}, indent=2))
    if findings:
        print("FAILED: confidential credentials found. Rotate affected credentials and remove them from source/build.", file=sys.stderr)
        return 1
    print("PASS: no confidential credentials found in source, configuration or production build.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
