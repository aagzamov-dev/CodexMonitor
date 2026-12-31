// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { getWorkspaceFiles } from "../../../services/tauri";
import { useWorkspaceFiles } from "./useWorkspaceFiles";

vi.mock("../../../services/tauri", () => ({ getWorkspaceFiles: vi.fn() }));
const list = vi.mocked(getWorkspaceFiles);
afterEach(() => { cleanup(); list.mockReset(); });

function useListing(id: string, connected = true) {
  return useWorkspaceFiles({
    activeWorkspace: { id, name: id, path: "/" + id, connected, settings: { sidebarCollapsed: false } },
  });
}

it("ignores a late response from another project and restores the cached tree immediately", async () => {
  let resolveFirst!: (paths: string[]) => void;
  list.mockReturnValueOnce(new Promise(resolve => { resolveFirst = resolve; }))
    .mockResolvedValueOnce(["b.txt"]).mockResolvedValueOnce(["a.txt"])
    .mockResolvedValueOnce(["updated.txt"]);
  const { result, rerender } = renderHook(id => useListing(id), { initialProps: "a" });
  rerender("b");
  await waitFor(() => expect(result.current.files).toEqual(["b.txt"]));
  await act(async () => resolveFirst(["old.txt"]));
  expect(result.current.files).toEqual(["b.txt"]);
  rerender("a");
  await waitFor(() => expect(result.current.files).toEqual(["a.txt"]));
  rerender("b");
  expect(result.current.files).toEqual(["b.txt"]);
  await waitFor(() => expect(result.current.files).toEqual(["updated.txt"]));
});

it("keeps files across disconnects and failed reloads, then retries an empty directory", async () => {
  list.mockResolvedValueOnce(["cached"]).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([]);
  const { result, rerender } = renderHook(online => useListing("a", online), { initialProps: true });
  await waitFor(() => expect(result.current.files).toEqual(["cached"]));
  rerender(false);
  expect(result.current.files).toEqual(["cached"]);
  rerender(true);
  await waitFor(() => expect(result.current.error).toBe("offline"));
  expect(result.current.files).toEqual(["cached"]);
  await act(() => result.current.refreshFiles());
  expect(result.current.files).toEqual([]);
  expect(result.current.error).toBeNull();
});
