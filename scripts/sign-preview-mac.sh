#!/bin/bash
# Sign a locally built Monitor Preview without changing release or updater signing.
set -euo pipefail
app="${1:?Pass the path to the built Preview .app}"
identity="${CODESIGN_IDENTITY:?Set CODESIGN_IDENTITY to a stable local code signing identity}"
if [[ "$identity" == "-" || "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" != dev.aagzamov.codexmonitor.preview ]]; then
  echo "Expected a Preview bundle and a non-ad-hoc signing identity." >&2
  exit 1
fi

for helper in codex_monitor_daemon codex_monitor_daemonctl rcodex; do
  path="$app/Contents/MacOS/$helper"
  if [[ -f "$path" ]]; then
    codesign --force --timestamp=none --sign "$identity" "$path"
  fi
done
codesign --force --timestamp=none --sign "$identity" "$app"
codesign --verify --deep --strict "$app"
