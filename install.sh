#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
DEST="/home/deck/homebrew/plugins/DeckRec-Pro"

if [ "$(id -u)" -ne 0 ]; then
  exec sudo "$0" "$@"
fi

rm -rf "$DEST"
mkdir -p "$DEST" "$DEST/dist" "$DEST/bin" "$DEST/py_modules"
cp "$ROOT/plugin.json" "$ROOT/package.json" "$ROOT/main.py" "$ROOT/LICENSE" "$ROOT/README.md" "$DEST/"
cp "$ROOT/dist/index.js" "$DEST/dist/"
cp "$ROOT/bin/deckrec-engine" "$DEST/bin/"
chmod 0755 "$DEST/bin/deckrec-engine"
if [ -f "$ROOT/bin/deckrec-core" ]; then
  cp "$ROOT/bin/deckrec-core" "$DEST/bin/"
  chmod 0755 "$DEST/bin/deckrec-core"
fi
cp "$ROOT/py_modules/"*.py "$DEST/py_modules/"

systemctl restart plugin_loader.service
echo "DeckRec Pro installed into $DEST and Decky PluginLoader restarted."
