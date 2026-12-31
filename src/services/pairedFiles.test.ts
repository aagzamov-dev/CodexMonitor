import { describe, expect, it, vi } from "vitest";
import { loadPreview, remoteFileTarget, saveRemoteFile } from "./pairedFiles";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("./pairedHost", () => ({ pairedHost: { environmentId: "pc", scope: "account" } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: class {} }));

describe("paired files", () => {
  it("resolves encoded images and restricts reads to project files", () => {
    expect(remoteFileTarget("./a%20b.png", "/project/")).toEqual({
      path: "/project/a b.png", root: "/project", name: "a b.png", image: true,
    });
    for (const url of ["https://example.com/x.png", "/project2/a", "../x", "%2E%2E/x", "file:///etc/x", "//host/x", "x%00.png"]) {
      expect(remoteFileTarget(url, "/project")).toBeNull();
    }
  });

  it("passes the active chat and decodes the final local filename", async () => {
    const file = remoteFileTarget("archive.zip", "/project")!;
    const path = "/Downloads/CodexManitor/Review 🧪/archive (2).zip";
    invoke.mockResolvedValueOnce(new TextEncoder().encode(path).buffer);
    const destination = { chatTitle: "Review 🧪", threadId: "thread", saveAs: false };
    expect(await saveRemoteFile(file, vi.fn(), new AbortController().signal, destination)).toBe(path);
    expect(invoke).toHaveBeenCalledWith("paired_file", expect.objectContaining({
      ...destination, save: true, environmentId: "pc", path: "/project/archive.zip",
    }));
    invoke.mockClear();
  });

  it("caches validated previews but never returns a stale partial download", async () => {
    const file = remoteFileTarget("/project/a.png", "/project")!;
    invoke.mockResolvedValueOnce(Uint8Array.of(137,80,78,71,13,10,26,10).buffer);
    const signal = new AbortController().signal;
    const image = await loadPreview(file,signal);
    expect(image.type).toBe("image/png");
    expect(await loadPreview(file,signal)).toBe(image);
    expect(invoke).toHaveBeenCalledTimes(1);
    invoke.mockResolvedValueOnce(Uint8Array.of(137,80,78,71,13,10,26,10).buffer);
    expect(await loadPreview(file, signal, true)).not.toBe(image);
    invoke.mockResolvedValueOnce(new ArrayBuffer(0));
    expect(await saveRemoteFile(file, vi.fn(), signal, { threadId: null, chatTitle: null, saveAs: true })).toBe("");
  });
});
