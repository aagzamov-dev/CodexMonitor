import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const targets = {
  "darwin-aarch64": "macos-arm64.app.tar.gz",
  "linux-x86_64": "cachyos-x86_64.AppImage",
  "windows-x86_64": "windows-x64.exe",
};

export function createManifest(version, notes, sign) {
  if (!/^\d+\.\d+\.\d+$/.test(version) || !notes.trim()) {
    throw new Error("Expected a stable release version and release notes.");
  }
  const base = `https://github.com/aagzamov-dev/CodexMonitor/releases/download/v${version}`;
  const platforms = {};
  for (const [platform, suffix] of Object.entries(targets)) {
    const file = `CodexMonitor-${version}-${suffix}`;
    const signature = sign(file).trim();
    if (!signature) throw new Error(`Missing signature for ${file}`);
    platforms[platform] = { url: `${base}/${file}`, signature };
  }
  return { version, notes: notes.trim(), pub_date: new Date().toISOString(), platforms };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { version } = JSON.parse(readFileSync("package.json", "utf8"));
  const notes = readFileSync("release-notes.md", "utf8");
  const manifest = createManifest(version, notes, file => {
    const path = `packages/${file}`;
    execFileSync("node_modules/.bin/tauri", ["signer", "sign", path], { stdio: ["ignore", "ignore", "inherit"] });
    return readFileSync(path + ".sig", "utf8");
  });
  writeFileSync("packages/latest.json", JSON.stringify(manifest, null, 2) + "\n");
}
