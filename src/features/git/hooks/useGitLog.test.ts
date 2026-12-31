// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { getGitLog } from "../../../services/tauri";
import { useGitLog } from "./useGitLog";

vi.mock("../../../services/tauri", () => ({ getGitLog: vi.fn() }));

it("ignores a late Fetch refresh while the new workspace loads", async () => {
  const workspace = (id: string) => ({
    id, name: id, path: "/" + id, connected: true, settings: { sidebarCollapsed: false },
  });
  let resolveLog!: (log: Awaited<ReturnType<typeof getGitLog>>) => void;
  const pending = new Promise<Awaited<ReturnType<typeof getGitLog>>>((resolve) => {
    resolveLog = resolve;
  });
  vi.mocked(getGitLog).mockReturnValue(pending);
  const { result, rerender } = renderHook(
    (id) => useGitLog(workspace(id), id === "second"),
    { initialProps: "first" },
  );
  const oldRefresh = result.current.refresh;
  rerender("second");
  await act(async () => {
    void oldRefresh();
    resolveLog({
      total: 12, entries: [], ahead: 0, behind: 0,
      aheadEntries: [], behindEntries: [], upstream: null,
    });
  });
  expect(getGitLog).toHaveBeenCalledTimes(1);
  expect(result.current.total).toBe(12);
  expect(result.current.isLoading).toBe(false);
});

it("isolates roots in one project and immediately restores recent history", async () => {
  const log = vi.mocked(getGitLog);
  log.mockReset().mockResolvedValue({
    total: 3, entries: [], ahead: 0, behind: 0, aheadEntries: [], behindEntries: [], upstream: null,
  });
  const hook = renderHook((gitRoot: string) => useGitLog({
    id: "project", path: "/project", name: "Project", connected: true,
    settings: { sidebarCollapsed: false, gitRoot },
  }, true), { initialProps: "a" });
  await act(async () => {});
  const old = hook.result.current.refresh;
  log.mockImplementation(() => new Promise(() => {}));
  hook.rerender("b");
  act(() => { void old(); });
  expect(log).toHaveBeenCalledTimes(2);
  expect(hook.result.current.total).toBe(0);
  hook.rerender("a");
  expect(hook.result.current.total).toBe(3);
  hook.unmount();
});
