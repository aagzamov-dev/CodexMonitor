// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MachinePrefix } from "@app/hooks/machineSession";
import { useDesktopChatTabs } from "@app/hooks/useDesktopChatTabs";
import { useTabDrafts } from "../../composer/hooks/useTabDrafts";
import { useWorkspaceRefreshOnFocus } from "./useWorkspaceRefreshOnFocus";
import { useWorkspaceFiles } from "./useWorkspaceFiles";
import { getWorkspaceFiles } from "../../../services/tauri";

const events = vi.hoisted(() => ({ drop: () => {} }));
vi.mock("@services/events", () => ({
  subscribeRemoteBackendDisconnected: (handler: () => void) => {
    events.drop = handler;
    return () => { events.drop = () => {}; };
  },
}));
vi.mock("../../../services/tauri", () => ({ getWorkspaceFiles: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

it("retains the selected chat, tabs, pending draft and file list through a failed reconnect", async () => {
  vi.useFakeTimers();
  const project = { id: "p", name: "Project", path: "/p", connected: true, settings: { sidebarCollapsed: false } };
  const reopen = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  const restore = vi.fn().mockResolvedValue(true);
  const list = vi.mocked(getWorkspaceFiles).mockResolvedValueOnce(["before"]).mockResolvedValue(["after"]);
  const prefix = "codexmonitor.paired.test.";
  const { result, rerender } = renderHook((id: string) => {
    const { reconnecting } = useWorkspaceRefreshOnFocus({
      workspaces: [project], activeWorkspaceId: project.id, activeThreadId: id,
      refreshWorkspaces: async () => [project], listThreadsForWorkspaces: async () => {},
      reopenBackend: reopen, restoreActiveThread: () => restore(id),
    });
    const tree = useWorkspaceFiles({ activeWorkspace: project, reconnecting });
    const tabs = useDesktopChatTabs({
      enabled: true, hasLoaded: true, activeWorkspaceId: project.id, activeThreadId: id,
      activeDraftId: null, pendingDrafts: new Set(), threadStatusById: {},
      workspacesById: new Map([[project.id, project]]), deletingWorktreeIds: new Set(),
      threadsByWorkspace: { p: ["one", "two"].map(name => ({ id: name, name, updatedAt: 1 })) },
      isThreadHidden: () => false,
    });
    const [drafts, edit] = useTabDrafts("codexmonitor.tabText", (v): v is string => typeof v === "string", id);
    return { reconnecting, tree, tabs, drafts, edit };
  }, {
    initialProps: "one",
    wrapper: ({ children }) => <MachinePrefix.Provider value={prefix}>{children}</MachinePrefix.Provider>,
  });
  await act(() => vi.advanceTimersByTimeAsync(0));
  rerender("two");
  const open = result.current.tabs.tabs;
  expect(open.map(tab => tab.threadId)).toEqual(["one", "two"]);
  act(() => {
    result.current.edit({ two: "unsent" }, { immediate: false });
    events.drop();
  });
  await act(() => vi.advanceTimersByTimeAsync(500));
  expect(result.current.reconnecting).toBe(true);
  expect(result.current.tree.files).toEqual(["before"]);
  expect(list).toHaveBeenCalledTimes(1);
  expect(result.current.drafts.two).toBe("unsent");
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(restore).toHaveBeenCalledWith("two");
  expect(result.current.reconnecting).toBe(false);
  expect(result.current.tree.files).toEqual(["after"]);
  expect(result.current.tabs.tabs).toEqual(open);
  expect(result.current.tabs.activeTabId).toBe(open[1].id);
  expect(result.current.drafts.two).toBe("unsent");
  expect(localStorage.getItem(prefix + "codexmonitor.tabText")).toContain("unsent");
});
