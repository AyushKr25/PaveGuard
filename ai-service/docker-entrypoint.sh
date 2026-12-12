#!/bin/sh
# Production entrypoint for the AI service.
#
# Model weights are intentionally not committed to git. If AI_MODEL_URL is
# set and the configured model file is missing, download it once at startup.
# Otherwise the container fails fast with an actionable error instead of
# starting in demo mode or serving broken predictions.

set -eu

MODEL_PATH="${AI_MODEL_PATH:-/app/models/best.pt}"

if [ ! -s "$MODEL_PATH" ]; then
  if [ -n "${AI_MODEL_URL:-}" ]; then
    echo "[entrypoint] Model weights missing; downloading to $MODEL_PATH"
    python - "$AI_MODEL_URL" "$MODEL_PATH" <<'PY'
import os
import sys
import urllib.request

url, path = sys.argv[1], sys.argv[2]
os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
tmp = f"{path}.part"

try:
    with urllib.request.urlopen(url, timeout=120) as response, open(tmp, "wb") as out:
        if response.status != 200:
            raise SystemExit(f"model download failed: HTTP {response.status}")
        while True:
            chunk = response.read(1024 * 1024)
            if not chunk:
                break
            out.write(chunk)
    os.replace(tmp, path)
finally:
    if os.path.exists(tmp):
        os.remove(tmp)
PY
  else
    echo "[entrypoint] ERROR: model weights are missing at $MODEL_PATH" >&2
    echo "[entrypoint] Set AI_MODEL_URL to a public HTTPS download URL, or mount the file at AI_MODEL_PATH." >&2
    exit 1
  fi
fi

exec python -m app.main
