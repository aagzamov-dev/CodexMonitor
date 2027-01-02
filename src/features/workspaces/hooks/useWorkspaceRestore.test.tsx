// @vitest-environment jsdom
import { subscribeErrorToasts } from "../../../services/toasts";
import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useWorkspaceRestore } from "./useWorkspaceRestore";

it("waits for the foreground chat before restoring other workspaces", async () => {
  const foreground = { id: "foreground", name: "foreground", path: "/foreground",
    connected: false, settings: { sidebarCollapsed: false } };
  const background = { ...foreground, id: "background", name: "background", path: "/background" };
  const connectWorkspace = vi.fn().mockResolvedValue(undefined);
  const listThreadsForWorkspaces = vi.fn().mockResolvedValue(undefined);
  const { rerender } = renderHook(
    ({ deferred, workspaces }) => useWorkspaceRestore({
      workspaces,
      hasLoaded: true,
      deferred,
      connectWorkspace,
      listThreadsForWorkspaces,
    }),
    { initialProps: { deferred: true, workspaces: [background, foreground] } },
  );

  expect(connectWorkspace).not.toHaveBeenCalled();
  expect(listThreadsForWorkspaces).not.toHaveBeenCalled();

  const connectedForeground = { ...foreground, connected: true };
  rerender({ deferred: false, workspaces: [background, connectedForeground] });

  await waitFor(() => expect(listThreadsForWorkspaces).toHaveBeenCalledWith(
    [{ ...background, connected: true }, connectedForeground],
    { maxPages: 6, knownWorkspaces: [background, connectedForeground] },
  ));
  expect(connectWorkspace).toHaveBeenCalledExactlyOnceWith(background);
});

it("lists all discovered projects from one connection", async () => {
  const workspaces = ["a", "b", "c"].map(id => ({
    id, name: id, path: "/" + id, connected: false, settings: { sidebarCollapsed: true },
    codexProject: { ids: [id], rootPaths: ["/" + id], threadIds: [], discovered: true },
  }));
  const connectWorkspace = vi.fn().mockResolvedValue(undefined);
  const listThreadsForWorkspaces = vi.fn().mockResolvedValue(undefined);
  renderHook(() => useWorkspaceRestore({ workspaces, hasLoaded: true, connectWorkspace, listThreadsForWorkspaces }));
  await waitFor(() => expect(listThreadsForWorkspaces).toHaveBeenCalledTimes(1));
  expect(connectWorkspace).toHaveBeenCalledTimes(1);
  expect(listThreadsForWorkspaces.mock.calls[0][0]).toHaveLength(3);
});

it.each([true, false])("reports missing CLI once only when no project connects (all fail: %s)", async (allFail) => {
  const workspaces = ["a", "b"].map(id => ({
    id, name: id, path: "/" + id, connected: false, settings: { sidebarCollapsed: true },
    codexProject: { ids: [id], rootPaths: ["/" + id], threadIds: [], discovered: true },
  }));
  const connectWorkspace = vi.fn().mockRejectedValue("Codex CLI not found.");
  if (!allFail) connectWorkspace.mockRejectedValueOnce("Folder missing").mockResolvedValue(undefined);
  const listener = vi.fn();
  const unsubscribe = subscribeErrorToasts(listener);
  try {
    const listThreadsForWorkspaces = vi.fn().mockResolvedValue(undefined);
    renderHook(() => useWorkspaceRestore({ workspaces, hasLoaded: true, connectWorkspace, listThreadsForWorkspaces }));
    if (allFail) {
      await waitFor(() => expect(listener).toHaveBeenCalledTimes(1));
      expect(listener.mock.calls[0][0].message).toContain("Settings → Codex");
    } else {
      await waitFor(() => expect(listThreadsForWorkspaces).toHaveBeenCalledTimes(1));
      expect(listener).not.toHaveBeenCalled();
    }
  } finally {
    unsubscribe();
  }
});
