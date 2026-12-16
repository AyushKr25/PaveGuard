#!/usr/bin/env python3
"""Repository secret scanner — Security Checks 3 and 13.

Scans the working tree, the Next.js production build and optionally git
history for confidential credentials. NEXT_PUBLIC Supabase URL and anon /
publishable keys are public by design; service-role keys, management tokens,
private keys and the AI service secret are confidential. Values are never
printed.

Usage:
    python scripts/security/secret_scan.py [--no-history]
"""
from __future__ import annotations

import base64
import json
import os
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SKIP_DIRS = {".git", "node_modules", "venv", ".venv", "__pycache__", "datasets", "weights", "coverage"}
SKIP_SUFFIXES = {".pt", ".png", ".jpg", ".jpeg", ".gif", ".mp4", ".zip", ".ico", ".lock", ".map"}
MAX_FILE_SIZE = 4 * 1024 * 1024

PATTERNS = [
    ("Supabase personal access token", re.compile(r"sbp_[a-f0-9]{40}")),
    ("Supabase secret key", re.compile(r"\bsb_secret_[A-Za-z0-9_-]{20,}")),
    ("GitHub fine-grained token", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{40,}")),
    ("Render API key", re.compile(r"\brnd_[A-Za-z0-9_-]{24,}")),
    ("Tokenized Render deploy URL", re.compile(r"api\.render\.com/deploy/[^\s?]+\?key=([a-zA-Z0-9_-]{12,})")),
    ("GitHub token", re.compile(r"gh[pousr]_[A-Za-z0-9]{36,}")),
    ("AWS access key", re.compile(r"AKIA[0-9A-Z]{16}")),
    ("Stripe live secret key", re.compile(r"sk_live_[0-9a-zA-Z]{24,}")),
    ("Google API key", re.compile(r"AIza[0-9A-Za-z_-]{35}")),
    ("OpenAI-style secret key", re.compile(r"sk-(?:proj-)?[A-Za-z0-9_-]{32,}")),
    ("Slack token", re.compile(r"xox[baprs]-[A-Za-z0-9-]{10,}")),
    ("Private key", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----")),
    ("Confidential credential assignment", re.compile(
        r"(?:SUPABASE_SERVICE_ROLE_KEY|SUPABASE_SECRET_KEY|SUPABASE_ACCESS_TOKEN|SUPABASE_MGMT_TOKEN|AI_SERVICE_SECRET|INTERNAL_API_SECRET|RENDER_API_KEY|DB_PASSWORD|CLIENT_SECRET|VERCEL_TOKEN|DOCKERHUB_TOKEN)\s*[:=]\s*['\"]?([^\s'\"#]{12,})"
    )),
]
JWT_PATTERN = re.compile(r"eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}")

# Ignored env files are the intended secret stores, not leaked build artifacts.
ENV_STORES = {"frontend/.env.local", "ai-service/.env"}
PLACEHOLDER_PREFIXES = (
    "$", "<", "process.env", "os.environ", "os.getenv", "settings.", "field(",
    "env(", "none", "null", "your-", "your_", "replace", "example", "placeholder",
    "change-me", "test-ai-secret", "***", "...", "xxx",
)


def is_placeholder(value: str) -> bool:
    lowered = value.strip().lower()
    return not lowered or lowered.startswith(PLACEHOLDER_PREFIXES) or set(lowered) <= {"*", "x", "."}


def jwt_role(token: str) -> str | None:
    """Read the role claim without verifying (the key itself is the leak)."""
    try:
        payload = token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        decoded = json.loads(base64.urlsafe_b64decode(payload))
        role = decoded.get("role")
        return role if isinstance(role, str) else None
    except Exception:
        return None


def local_secret_values():
    """Load real secrets from ignored env files for exact-value leak checks."""
    values = set()
    for rel, keys in (
        ("frontend/.env.local", ("SUPABASE_SERVICE_ROLE_KEY", "AI_SERVICE_SECRET", "INTERNAL_API_SECRET")),
        ("ai-service/.env", ("AI_SERVICE_SECRET", "SUPABASE_SERVICE_ROLE_KEY", "INTERNAL_API_SECRET")),
    ):
        path = ROOT / rel
        if not path.exists():
            continue
        for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
            if "=" not in line or line.lstrip().startswith("#"):
                continue
            key, value = line.split("=", 1)
            value = value.strip().strip('"').strip("'")
            if key.strip() in keys and len(value) >= 12 and "change-me" not in value:
                values.add(value)
    return values


def files_to_scan():
    for base, dirs, files in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in files:
            path = Path(base) / name
            try:
                if path.suffix.lower() in SKIP_SUFFIXES or path.stat().st_size > MAX_FILE_SIZE:
                    continue
            except OSError:
                continue
            yield path


def findings_in_text(text: str, rel: str, secrets: set[str], *, commit: str | None = None):
    findings = []
    for label, pattern in PATTERNS:
        for match in pattern.finditer(text):
            value = match.group(1) if match.groups() else match.group(0)
            if is_placeholder(value):
                continue
            offset = match.start(1) if match.groups() else match.start()
            finding = {"file": rel, "type": label, "line": text.count("\n", 0, offset) + 1}
            if commit:
                finding["commit"] = commit
            findings.append(finding)
    for match in JWT_PATTERN.finditer(text):
        if jwt_role(match.group(0)) == "service_role":
            finding = {"file": rel, "type": "Supabase service_role JWT", "line": text.count("\n", 0, match.start()) + 1}
            if commit:
                finding["commit"] = commit
            findings.append(finding)
    for secret in secrets:
        if secret and secret in text:
            finding = {"file": rel, "type": "Exact ignored-env secret value", "line": 0}
            if commit:
                finding["commit"] = commit
            findings.append(finding)
    return findings


def tracked_files() -> list[str]:
    try:
        result = subprocess.run(["git", "ls-files"], cwd=ROOT, text=True, capture_output=True, check=False)
        return result.stdout.splitlines()
    except OSError as exc:
        raise RuntimeError("Cannot verify tracked files without Git") from exc


def history_findings(secrets: set[str]):
    """Scan every commit diff, including deleted files.

    Diff text includes both added and removed lines, so a secret that was
    committed and later removed is still reported (with its commit hash).
    """
    findings = []
    commits = 0
    try:
        revs = subprocess.run(
            ["git", "rev-list", "--all"], cwd=ROOT, text=True, capture_output=True, check=False
        ).stdout.splitlines()
        for commit in revs:
            commits += 1
            diff = subprocess.run(
                ["git", "show", "--diff-merges=first-parent", "--format=fuller", "--no-ext-diff", "--no-color", commit],
                cwd=ROOT, text=True, capture_output=True, errors="replace", check=False,
            ).stdout
            findings.extend(findings_in_text(diff, "<git-history>", secrets, commit=commit))
    except OSError as exc:
        raise RuntimeError("Cannot scan history without Git") from exc
    return commits, findings


def main():
    scan_history = "--no-history" not in sys.argv[1:]
    findings = []
    secrets = local_secret_values()

    scanned = 0
    for path in files_to_scan():
        scanned += 1
        rel = path.relative_to(ROOT).as_posix()
        if rel in ENV_STORES:
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        findings.extend(findings_in_text(text, rel, secrets))

    # A tracked .env file is a leak even if this scan finds no recognizable key.
    for rel in tracked_files():
        name = Path(rel).name.lower()
        if (name.startswith('.env') or name.endswith('.env')) and name != '.env.example':
            findings.append({"file": rel, "type": "Tracked environment file", "line": 0})
        if name in {"credentials.json", "storagestate.json", ".netrc", ".pgpass"} or name.endswith(
            (".p12", ".pfx", ".key", ".jks", ".kdbx", ".sql.gz", ".dump", ".backup")
        ):
            findings.append({"file": rel, "type": "Tracked credentials or private backup", "line": 0})

    history_commits = 0
    if scan_history:
        history_commits, history = history_findings(secrets)
        findings.extend(history)

    # De-duplicate overlapping patterns without printing values.
    unique = {
        (item["file"], item["type"], item["line"], item.get("commit", "")): item
        for item in findings
    }
    result = {
        "files_scanned": scanned,
        "history_commits_scanned": history_commits,
        "confidential_findings": list(unique.values()),
    }
    print(json.dumps(result, indent=2))
    if unique:
        print(
            "FAILED: confidential credentials found. Rotate affected credentials, remove them from source/"
            "history, and update the secret store.",
            file=sys.stderr,
        )
        return 1
    print("PASS: no confidential credentials found in source, configuration, production build or git history.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
