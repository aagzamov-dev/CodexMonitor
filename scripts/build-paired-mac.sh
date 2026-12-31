#!/bin/bash
# Opt-in Mac bundle with a pinned rcodex broker. Keep normal builds offline-compatible.
set -euo pipefail
cd "$(dirname "$0")/.."
rev=8d839ae673e0c8d895e334adbf786ead0325c24d
work="$PWD/src-tauri/target/paired"
mkdir -p "$work"
if [[ ! -d "$work/source/.git" ]]; then
  git init -q "$work/source"
  git -C "$work/source" fetch --depth=1 https://github.com/Typiqally/rcodex.git "$rev"
  git -C "$work/source" checkout --detach "$rev"
fi
[[ "$(git -C "$work/source" rev-parse HEAD)" == "$rev" ]]
# The bundled binary is immutable. The updater's lock next to the binary would
# write inside the signed .app. Only omit this lock for the broker subcommand.
mkdir -p "$work/broker"
git -C "$work/source" archive "$rev" | tar -x -C "$work/broker"
sed -i '' '/Command::Broker => {/,/run_broker(/ { /let _session = Installation::lock/d; }' "$work/broker/src/main.rs"
patch -s -d "$work/broker" -p1 < scripts/rcodex-personal-enrollment.patch
patch -s -d "$work/broker" -p1 < scripts/rcodex-monitor.patch
cp scripts/rcodex-monitor.rs "$work/broker/src/monitor.rs"
release=target/release
if [[ "${MONITOR_MAC_ARM64:-}" == 1 ]]; then
  export CARGO_BUILD_TARGET=aarch64-apple-darwin
  release="target/$CARGO_BUILD_TARGET/release"
  set -- --target "$CARGO_BUILD_TARGET" "$@"
fi
cargo build --locked --release --manifest-path "$work/broker/Cargo.toml"
cp "$work/broker/$release/rcodex" "$work/rcodex"
cp "$work/broker/LICENSE" "$work/rcodex-LICENSE"
config=$(cat <<JSON
{"bundle":{"macOS":{"files":{
  "MacOS/codex_monitor_daemon":"$release/codex_monitor_daemon",
  "MacOS/rcodex":"target/paired/rcodex",
  "Resources/rcodex-LICENSE":"target/paired/rcodex-LICENSE"
}}}}
JSON
)
npm run tauri -- build --bundles app --config "$config" "$@"
