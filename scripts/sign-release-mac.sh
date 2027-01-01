#!/bin/bash
# Sign the paired release bundle with a stable certificate identity.
set -euo pipefail

fail() {
  echo "$*" >&2
  exit 1
}

[[ $# -eq 1 ]] || fail "Usage: bash scripts/sign-release-mac.sh APP"
app="${1%/}"
[[ "$app" = /* ]] || app="./$app"
main_binary=codex-monitor
helpers=(codex_monitor_daemon codex_monitor_daemonctl rcodex)
info="$app/Contents/Info.plist"
[[ "$app" == *.app && -f "$info" ]] || fail "Expected a macOS .app bundle."
bundle_id=$(plutil -extract CFBundleIdentifier raw "$info")
if [[ "$bundle_id" != dev.aagzamov.codexmonitor ]]; then
  [[ "${GITHUB_ACTIONS:-}" != true && "$bundle_id" == dev.aagzamov.codexmonitor.preview ]] ||
    fail "Expected a Codex Monitor release bundle or a local Preview bundle."
fi
[[ "$(plutil -extract CFBundleExecutable raw "$info")" == "$main_binary" ]] ||
  fail "Expected the release executable $main_binary."
for binary in "$main_binary" "${helpers[@]}"; do
  path="$app/Contents/MacOS/$binary"
  [[ -f "$path" && -x "$path" && ! -L "$path" ]] || fail "Missing bundle executable: $binary"
done

default_identity='Codex Monitor Local Signing'
identity="${CODESIGN_IDENTITY-$default_identity}"
[[ "$identity" == "$default_identity" || "$identity" =~ ^[[:xdigit:]]{40}$ ]] ||
  fail "CODESIGN_IDENTITY must be '$default_identity' or a certificate SHA-1 fingerprint."

# The default listing includes self-signed identities that are absent with -v.
keychain="${CODESIGN_KEYCHAIN:-}"
fingerprint=$(security find-identity -p codesigning ${keychain:+"$keychain"} | awk -v identity="$identity" '
  $1 ~ /^[0-9]+\)$/ && length($2) == 40 && $2 ~ /^[[:xdigit:]]+$/ {
    name = $0
    sub(/^[^"]*"/, "", name)
    sub(/"[^"]*$/, "", name)
    if (tolower($2) == tolower(identity) || name == identity) print tolower($2)
  }
' | sort -u)
[[ "$fingerprint" =~ ^[[:xdigit:]]{40}$ ]] ||
  fail "Expected exactly one matching code signing identity. Check the keychain or specify its SHA-1 fingerprint."

sign_options=(--force --timestamp=none --sign "$fingerprint")
if [[ -n "$keychain" ]]; then
  sign_options+=(--keychain "$keychain")
fi
leaf_requirement="certificate leaf = H\"$fingerprint\""
for helper in "${helpers[@]}"; do
  path="$app/Contents/MacOS/$helper"
  codesign "${sign_options[@]}" --preserve-metadata=entitlements "$path"
  codesign --verify --strict -R "=$leaf_requirement" "$path"
done

entitlements="$(dirname "$0")/../src-tauri/Entitlements.plist"
requirement="identifier \"$bundle_id\" and $leaf_requirement"
codesign "${sign_options[@]}" --entitlements "$entitlements" -r "=designated => $requirement" "$app"
codesign --verify --deep --strict "$app"
codesign --verify --strict -R "=$requirement" "$app"
actual_requirement=$(codesign --display -r- "$app" 2>/dev/null)
[[ "$actual_requirement" == "designated => $requirement" ]] ||
  fail "The release bundle is missing its certificate-pinned designated requirement."
