import assert from "node:assert/strict";
import test from "node:test";
import { createManifest } from "./update-manifest.mjs";

test("publishes stable versioned URLs with matching signatures for all targets", () => {
  const manifest = createManifest("0.7.72", "New features", name => name + ".sig");
  assert.equal(manifest.notes, "New features");
  for (const [target, suffix] of Object.entries({
    "darwin-aarch64": "macos-arm64.app.tar.gz",
    "linux-x86_64": "cachyos-x86_64.AppImage",
    "windows-x86_64": "windows-x64.exe",
  })) {
    const file = "CodexMonitor-0.7.72-" + suffix;
    assert.deepEqual(manifest.platforms[target], {
      url: "https://github.com/aagzamov-dev/CodexMonitor/releases/download/v0.7.72/" + file,
      signature: file + ".sig",
    });
  }
});

test("rejects missing signatures, empty notes and prerelease versions", () => {
  assert.throws(() => createManifest("0.7.72", "Notes", () => " "));
  assert.throws(() => createManifest("0.7.72", "  ", () => "sig"));
  assert.throws(() => createManifest("0.7.72-beta", "Notes", () => "sig"));
});
