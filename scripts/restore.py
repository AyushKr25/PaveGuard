"""Restore the published models and optionally create private local settings."""
import argparse
import base64
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
RELEASE = "https://github.com/AyushKr25/PaveGuard/releases/download/model-v1.0.0"
EXPORTS = {
    "best.onnx": (80428828, "c3b65a5c1e488109683c5911f4e5734a9b92923d57392cd61438e5506cfe01ba"),
    "best.pt": (40519788, "86b443df6e2e2640f289bb298da70b59990f9b0fe086ebb1a3fd405eb22bd011"),
}


def restore_model(name):
    size, digest = EXPORTS[name]
    target = ROOT / "ai-service" / "models" / name
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        with target.open("rb") as existing:
            if hashlib.file_digest(existing, "sha256").hexdigest() != digest:
                raise SystemExit(f"Keep a backup and move the existing {name} before restoring.")
        print(f"Verified existing {name}")
        return
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        staging = Path(temp) / name
        sha = hashlib.sha256()
        with urllib.request.urlopen(f"{RELEASE}/{name}", timeout=180) as response, staging.open("xb") as out:
            if response.status != 200 or not response.url.startswith("https://"):
                raise SystemExit(f"Invalid download for {name}")
            while chunk := response.read(1024 * 1024):
                if out.tell() + len(chunk) > size:
                    raise SystemExit(f"Unexpected size for {name}")
                out.write(chunk)
                sha.update(chunk)
        if staging.stat().st_size != size or sha.hexdigest() != digest:
            raise SystemExit(f"Checksum mismatch for {name}. The downloaded file was discarded.")
        if target.exists():
            raise SystemExit(f"{name} was created during download. Try again.")
        staging.rename(target)
    print(f"Restored and verified {name}")


def key_matches(value, prefix, role):
    if not re.fullmatch(r"[A-Za-z0-9._-]+", value):
        return False
    if value.startswith(prefix):
        return len(value) > len(prefix) + 16
    # Prevent swapping the public and private keys. Supabase verifies the token.
    try:
        header, payload, signature = value.split(".")
        decoded = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        return bool(header and signature and isinstance(decoded, dict) and decoded.get("role") == role)
    except (ValueError, UnicodeError):
        return False


def write_private(path, values):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as env:
        for key, value in values.items():
            env.write(f"{key}={value}\n")


def configure():
    front = ROOT / "frontend" / ".env.local"
    ai = ROOT / "ai-service" / ".env"
    if any(p.exists() or p.is_symlink() for p in (front, ai)):
        raise SystemExit("Local settings already exist. No settings were replaced.")
    url = input("Supabase project URL: ").strip().rstrip("/")
    if not re.fullmatch(r"https://[a-z0-9]{20}\.supabase\.co", url):
        raise SystemExit("Expected the hosted Supabase project URL.")
    public = getpass.getpass("Publishable key or legacy anon key: ").strip()
    if not key_matches(public, "sb_publishable_", "anon"):
        raise SystemExit("Expected a publishable or anon key for the browser.")
    private = getpass.getpass("Secret key or legacy service_role key: ").strip()
    if not key_matches(private, "sb_secret_", "service_role"):
        raise SystemExit("Expected a server-only Supabase key.")
    shared = secrets.token_urlsafe(48)
    write_private(front, {
        "NEXT_PUBLIC_SUPABASE_URL": url,
        "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY": public,
        "NEXT_PUBLIC_AI_API_URL": "/api/ai",
        "NEXT_PUBLIC_APP_URL": "http://localhost:3000",
        "SUPABASE_SERVICE_ROLE_KEY": private,
        "AI_SERVICE_SECRET": shared,
        "AI_SERVICE_URL": "http://127.0.0.1:8000",
    })
    write_private(ai, {
        "AI_SERVICE_SECRET": shared,
        "AI_MODEL_PROVIDER": "onnx",
        "AI_MODEL_PATH": "models/best.onnx",
        "AI_MODEL_TYPE": "detect",
        "AI_DEVICE": "cpu",
        "AI_HALF_PRECISION": "false",
        "AI_CONFIDENCE_THRESHOLD": "0.2",
        "ENABLE_SEGMENTATION": "false",
        "ENABLE_DEMO_MODE": "false",
        "SEVERITY_CONFIG_PATH": "config/severity_config.yaml",
        "AI_HOST": "127.0.0.1",
    })
    print("Created frontend/.env.local and ai-service/.env. Keep both files private.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--configure", action="store_true", help="Prompt for Supabase settings on a new PC.")
    args = parser.parse_args()
    for model in EXPORTS:
        restore_model(model)
    if args.configure:
        configure()
