#!/usr/bin/env bash
# One-shot: produce dist/Maruti Paint Billing Windows.zip ready to ship to the shop PC.
set -euo pipefail
cd "$(dirname "$0")/.."

# Sync source into www (for mobile/web consumers; harmless if nothing changed).
for f in index.html styles.css theme.js calc.js app.js; do
  cp "src/$f" "www/$f"
done

# Fresh output
rm -rf dist/win-unpacked dist/"Maruti Paint Billing Windows.zip"

# Build the unpacked Windows app (no Wine required; just a cross-platform
# package of main + resources with the Windows Electron binary).
npx electron-builder --win dir --x64

# Zip for easy transfer over Drive / USB.
( cd dist && zip -qr9 "Maruti Paint Billing Windows.zip" win-unpacked )

echo
echo "Done: dist/Maruti Paint Billing Windows.zip"
ls -lh "dist/Maruti Paint Billing Windows.zip"
