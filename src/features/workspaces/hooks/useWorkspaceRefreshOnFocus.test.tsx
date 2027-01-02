// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceRefreshOnFocus } from "./useWorkspaceRefreshOnFocus";

const remote = vi.hoisted(() => ({ disconnect: () => {} }));
vi.mock("@services/events", () => ({
  subscribeRemoteBackendDisconnected: (listener: () => void) => {
    remote.disconnect = listener;
    return () => { remote.disconnect = () => {}; };
  },
}));

describe("useWorkspaceRefreshOnFocus", () => {
  it("skips focus refresh during startup but still recovers an actual disconnect", async () => {
    const refreshWorkspaces = vi.fn().mockResolvedValue([]);
    const reopenBackend = vi.fn().mockResolvedValue(undefined);
    const { rerender } = renderHook((deferRefresh: boolean) => useWorkspaceRefreshOnFocus({
      workspaces: [], refreshWorkspaces, reopenBackend, deferRefresh,
      listThreadsForWorkspaces: async () => {},
    }), { initialProps: true });
    window.dispatchEvent(new Event("focus"));
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(refreshWorkspaces).not.toHaveBeenCalled();
    act(() => remote.disconnect());
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(reopenBackend).toHaveBeenCalledTimes(1);
    rerender(false);
    window.dispatchEvent(new Event("focus"));
    await act(() => vi.advanceTimersByTimeAsync(600));
    expect(refreshWorkspaces).toHaveBeenCalledTimes(2);
  });

  it("starts paired recovery while hidden without enabling background polling", async () => {
    visibilityState = "hidden";
    const reopenBackend = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const refreshWorkspaces = vi.fn().mockResolvedValue([]);
    const { result, unmount } = renderHook(() => useWorkspaceRefreshOnFocus({
      workspaces: [],
      refreshWorkspaces,
      listThreadsForWorkspaces: async () => {},
      reopenBackend,
    }));
    await act(async () => remote.disconnect());
    expect(reopenBackend).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new Event("visibilitychange"));
    await act(() => vi.advanceTimersByTimeAsync(30000));
    expect(reopenBackend).toHaveBeenCalledTimes(2);
    expect(refreshWorkspaces).toHaveBeenCalledTimes(1);
    expect(result.current.reconnecting).toBe(false);
    unmount();
  });

  it("reopens a dropped paired connection in place, then refreshes preserved state", async () => {
    const project = {
      id: "project", name: "Project", path: "/project", connected: true,
      settings: { sidebarCollapsed: false },
    };
    const reopenBackend = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined);
    const onBackendDisconnected = vi.fn();
    const refreshWorkspaces = vi.fn().mockResolvedValue([project]);
    const listThreadsForWorkspaces = vi.fn().mockResolvedValue(undefined);
    const { result, unmount } = renderHook(() => useWorkspaceRefreshOnFocus({
      workspaces: [project],
      activeWorkspaceId: project.id,
      refreshWorkspaces,
      listThreadsForWorkspaces,
      reopenBackend,
      onBackendDisconnected,
    }));

    act(() => { remote.disconnect(); remote.disconnect(); });
    expect(onBackendDisconnected).toHaveBeenCalledTimes(1);
    expect(result.current.reconnecting).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(reopenBackend).toHaveBeenCalledTimes(1);
    expect(refreshWorkspaces).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(reopenBackend).toHaveBeenCalledTimes(2);
    expect(listThreadsForWorkspaces).toHaveBeenCalledWith([project], { preserveState: true, knownWorkspaces: [project] });
    expect(result.current).toMatchObject({ reconnecting: false, recoveryVersion: 1 });
    await act(() => vi.advanceTimersByTimeAsync(30000));
    expect(reopenBackend).toHaveBeenCalledTimes(2);

    act(() => remote.disconnect());
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(30000));
    expect(reopenBackend).toHaveBeenCalledTimes(2);
  });

  it("backs off after a second drop while restoring a chat and restores the latest selection", async () => {
    const reopenBackend = vi.fn().mockResolvedValue(undefined);
    const onBackendDisconnected = vi.fn();
    const resume = vi.fn().mockResolvedValue(true).mockImplementationOnce(async () => {
      remote.disconnect();
      return false;
    });
    const { result, rerender } = renderHook(({ selectedChat }) => useWorkspaceRefreshOnFocus({
      workspaces: [],
      refreshWorkspaces: async () => [],
      listThreadsForWorkspaces: async () => {},
      reopenBackend,
      onBackendDisconnected,
      restoreActiveThread: () => Promise.resolve(resume(selectedChat)),
    }), { initialProps: { selectedChat: "first-chat" } });

    act(() => remote.disconnect());
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(result.current).toMatchObject({ reconnecting: true, recoveryVersion: 0 });
    expect(onBackendDisconnected).toHaveBeenCalledTimes(2);
    expect(resume).toHaveBeenCalledWith("first-chat");

    rerender({ selectedChat: "second-chat" });
    await act(() => vi.advanceTimersByTimeAsync(999));
    expect(reopenBackend).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(reopenBackend).toHaveBeenCalledTimes(2);
    expect(resume).toHaveBeenLastCalledWith("second-chat");
    expect(result.current).toMatchObject({ reconnecting: false, recoveryVersion: 1 });
  });

  it("bounds attempts for the same chat even if every resume closes the connection", async () => {
    const reopenBackend = vi.fn().mockResolvedValue(undefined);
    const restoreActiveThread = vi.fn(async () => {
      remote.disconnect();
      return false;
    });
    const { result } = renderHook(() => useWorkspaceRefreshOnFocus({
      workspaces: [],
      activeThreadId: "slow",
      refreshWorkspaces: async () => [],
      listThreadsForWorkspaces: async () => {},
      reopenBackend,
      restoreActiveThread,
    }));

    act(() => remote.disconnect());
    await act(() => vi.advanceTimersByTimeAsync(30000));
    expect(restoreActiveThread).toHaveBeenCalledTimes(3);
    expect(reopenBackend).toHaveBeenCalledTimes(4);
    expect(result.current).toMatchObject({ reconnecting: false, recoveryVersion: 1 });
  });

  it("stops retrying an unavailable chat once the paired transport is healthy", async () => {
    const reopenBackend = vi.fn().mockResolvedValue(undefined);
    const restoreActiveThread = vi.fn().mockRejectedValueOnce(new Error("chat unavailable")).mockResolvedValue(false);
    const { result } = renderHook(() => useWorkspaceRefreshOnFocus({
      workspaces: [],
      refreshWorkspaces: async () => [],
      listThreadsForWorkspaces: async () => {},
      reopenBackend,
      restoreActiveThread,
    }));

    act(() => remote.disconnect());
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(result.current).toMatchObject({ reconnecting: true, recoveryVersion: 0 });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(result.current).toMatchObject({ reconnecting: true, recoveryVersion: 0 });
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(result.current).toMatchObject({ reconnecting: false, recoveryVersion: 1 });
    await act(() => vi.advanceTimersByTimeAsync(30000));
    expect(restoreActiveThread).toHaveBeenCalledTimes(3);
    expect(reopenBackend).toHaveBeenCalledTimes(1);
  });

  it("backs off after a dropped daemon and restores the active workspace just once", async () => {
    const workspace = {
      id: "project", name: "Project", path: "/project", connected: false,
      settings: { sidebarCollapsed: false },
    };
    const refresh = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce([workspace]);
    const connect = vi.fn().mockResolvedValue(undefined);
    const list = vi.fn().mockResolvedValue(undefined);
    const { result, unmount } = renderHook(() => useWorkspaceRefreshOnFocus({
      workspaces: [{ ...workspace, connected: true }],
      backendMode: "remote",
      refreshWorkspaces: refresh,
      connectWorkspace: connect,
      activeWorkspaceId: workspace.id,
      listThreadsForWorkspaces: list,
    }));
    act(() => { remote.disconnect(); remote.disconnect(); });
    expect(result.current.reconnecting).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(refresh).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(connect).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith([{ ...workspace, connected: true }], { preserveState: true, knownWorkspaces: [workspace] });
    expect(result.current).toMatchObject({ reconnecting: false, recoveryVersion: 1 });
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(30000));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  let visibilityState: DocumentVisibilityState;

  beforeEach(() => {
    vi.useFakeTimers();
    visibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibilityState,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("refreshes workspaces and connected threads on focus", async () => {
    const refreshWorkspaces = vi.fn().mockResolvedValue([
      {
        id: "ws-1",
        name: "Workspace",
        path: "/tmp/ws-1",
        connected: true,
        settings: { sidebarCollapsed: false },
      },
    ]);
    const listThreadsForWorkspaces = vi.fn().mockResolvedValue(undefined);

    renderHook(() =>
      useWorkspaceRefreshOnFocus({
        workspaces: [],
        refreshWorkspaces,
        listThreadsForWorkspaces,
      }),
    );

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(500);
      await Promise.resolve();
    });

    expect(refreshWorkspaces).toHaveBeenCalledTimes(1);
    expect(listThreadsForWorkspaces).toHaveBeenCalledTimes(1);
    expect(listThreadsForWorkspaces).toHaveBeenCalledWith(
      [expect.objectContaining({ id: "ws-1" })],
      { preserveState: true, knownWorkspaces: [expect.objectContaining({ id: "ws-1" })] },
    );
  });

  it("pauses background polling after blur and resumes on focus", async () => {
    const refreshWorkspaces = vi.fn().mockResolvedValue([]);
    const { unmount } = renderHook(() => useWorkspaceRefreshOnFocus({
      workspaces: [], refreshWorkspaces, backendMode: "remote",
      pollIntervalMs: 2000, listThreadsForWorkspaces: async () => {},
    }));
    window.dispatchEvent(new Event("blur"));
    await act(() => vi.advanceTimersByTimeAsync(8000));
    expect(refreshWorkspaces).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("focus"));
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(refreshWorkspaces).toHaveBeenCalledOnce();
    unmount();
  });

  it("polls automatically in remote mode", async () => {
    const refreshWorkspaces = vi.fn().mockResolvedValue([
      {
        id: "ws-1",
        name: "Workspace",
        path: "/tmp/ws-1",
        connected: true,
        settings: { sidebarCollapsed: false },
      },
    ]);
    const listThreadsForWorkspaces = vi.fn().mockResolvedValue(undefined);

    renderHook(() =>
      useWorkspaceRefreshOnFocus({
        workspaces: [],
        refreshWorkspaces,
        listThreadsForWorkspaces,
        backendMode: "remote",
        pollIntervalMs: 2000,
      }),
    );

    await act(async () => {
      vi.advanceTimersByTime(1999);
      await Promise.resolve();
    });
    expect(refreshWorkspaces).toHaveBeenCalledTimes(0);

    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(refreshWorkspaces).toHaveBeenCalledTimes(1);
    expect(listThreadsForWorkspaces).toHaveBeenCalledTimes(1);
  });

  it("does not poll when backend mode is local", async () => {
    const refreshWorkspaces = vi.fn().mockResolvedValue([]);
    const listThreadsForWorkspaces = vi.fn().mockResolvedValue(undefined);

    renderHook(() =>
      useWorkspaceRefreshOnFocus({
        workspaces: [],
        refreshWorkspaces,
        listThreadsForWorkspaces,
        backendMode: "local",
        pollIntervalMs: 1000,
      }),
    );

    await act(async () => {
      vi.advanceTimersByTime(4000);
      await Promise.resolve();
    });

    expect(refreshWorkspaces).toHaveBeenCalledTimes(0);
    expect(listThreadsForWorkspaces).toHaveBeenCalledTimes(0);
  });

  it("starts polling when backend mode changes from local to remote", async () => {
    const refreshWorkspaces = vi.fn().mockResolvedValue([]);
    const listThreadsForWorkspaces = vi.fn().mockResolvedValue(undefined);

    const { rerender } = renderHook(
      (props: { backendMode: string }) =>
        useWorkspaceRefreshOnFocus({
          workspaces: [],
          refreshWorkspaces,
          listThreadsForWorkspaces,
          backendMode: props.backendMode,
          pollIntervalMs: 1000,
        }),
      {
        initialProps: { backendMode: "local" },
      },
    );

    await act(async () => {
      vi.advanceTimersByTime(1500);
      await Promise.resolve();
    });
    expect(refreshWorkspaces).toHaveBeenCalledTimes(0);

    rerender({ backendMode: "remote" });

    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(refreshWorkspaces).toHaveBeenCalledTimes(1);
  });

  it("stops polling while hidden and resumes when visible again", async () => {
    const refreshWorkspaces = vi.fn().mockResolvedValue([]);
    const listThreadsForWorkspaces = vi.fn().mockResolvedValue(undefined);

    renderHook(() =>
      useWorkspaceRefreshOnFocus({
        workspaces: [],
        refreshWorkspaces,
        listThreadsForWorkspaces,
        backendMode: "remote",
        pollIntervalMs: 1000,
      }),
    );

    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(refreshWorkspaces).toHaveBeenCalledTimes(1);

    await act(async () => {
      visibilityState = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(3000);
      await Promise.resolve();
    });
    expect(refreshWorkspaces).toHaveBeenCalledTimes(1);

    await act(async () => {
      visibilityState = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(refreshWorkspaces).toHaveBeenCalledTimes(2);
  });
});
