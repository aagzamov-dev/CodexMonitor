#!/bin/bash
# Local builds use the same updater and paired helpers as the desktop release.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ $# == 0 ]]; then
  export MONITOR_RELEASE_IDENTIFIER=dev.aagzamov.codexmonitor
  export VITE_MANUAL_UPDATES=false
  config=src-tauri/tauri.release.conf.json
elif [[ $# == 1 && "$1" == --preview ]]; then
  export MONITOR_RELEASE_IDENTIFIER=dev.aagzamov.codexmonitor.preview
  export VITE_MANUAL_UPDATES=true
  config='{"identifier":"dev.aagzamov.codexmonitor.preview","bundle":{"createUpdaterArtifacts":false},"plugins":{"updater":{"endpoints":[]}}}'
else
  echo "Usage: bash scripts/build-signed-mac.sh [--preview]" >&2
  exit 2
fi

bash scripts/build-paired-mac.sh --no-sign --config "$config"
release=src-tauri/target/release
if [[ "${MONITOR_MAC_ARM64:-}" == 1 ]]; then
  release=src-tauri/target/aarch64-apple-darwin/release
fi
bash scripts/sign-release-mac.sh "$release/bundle/macos/Codex Monitor.app"
