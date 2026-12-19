#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$ROOT/dist-release"

python3 - "$ROOT" <<'PY'
import json
from pathlib import Path
import sys
import zipfile

root = Path(sys.argv[1])
pkg = json.loads((root / "package.json").read_text(encoding="utf-8"))
version = str(pkg.get("version") or "4.1.2")
out = root / "dist-release" / f"DeckRec-Pro-v{version}.zip"
if out.exists():
    out.unlink()

files = [
    "plugin.json",
    "package.json",
    "main.py",
    "LICENSE",
    "README.md",
    "dist/index.js",
    "bin/deckrec-engine",
    "py_modules/__init__.py",
    "py_modules/settings.py",
    "py_modules/storage.py",
    "py_modules/recorder.py",
    "py_modules/compressor.py",
    "py_modules/editor.py",
    "py_modules/hotkey.py",
    "py_modules/media_server.py",
    "py_modules/export_manager.py",
    "py_modules/transfer_server.py",
    "py_modules/rust_bridge.py",
]

optional_exec = ["bin/deckrec-core"]
for rel in optional_exec:
    if (root / rel).is_file():
        files.append(rel)
    else:
        print(f"[WARN] Optional native Rust binary not found ({rel}); Python fallback will be used.", file=sys.stderr)

exec_files = {"bin/deckrec-engine", "bin/deckrec-core"}

with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for rel in files:
        src = root / rel
        if not src.is_file():
            raise SystemExit(f"Missing required plugin file: {src}")
        arcname = f"DeckRec-Pro/{rel}"
        zi = zipfile.ZipInfo.from_file(src, arcname=arcname)
        zi.create_system = 3  # Preserve Unix permissions when packaging on Windows
        mode = 0o755 if rel in exec_files else 0o644
        zi.external_attr = ((0o100000 | mode) & 0xFFFF) << 16
        zf.writestr(zi, src.read_bytes())

print(f"Built {out} ({out.stat().st_size} bytes)")
PY
