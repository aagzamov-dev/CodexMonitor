// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceInfo } from "@/types";
import type { useAppServerEvents } from "@app/hooks/useAppServerEvents";
import { useThreadListActions } from "@app/hooks/useThreadListActions";
import { useThreadRows } from "@app/hooks/useThreadRows";
import {
  archiveThread,
  interruptTurn,
  listThreads,
  readThread,
  readThreadHistory,
  releaseThread,
  resumeThread,
  sendUserMessage as sendUserMessageService,
  setThreadName,
  startThread,
  startReview,
  steerTurn,
} from "@services/tauri";
import { STORAGE_KEY_DETACHED_REVIEW_LINKS } from "@threads/utils/threadStorage";
import { useQueuedSend } from "./useQueuedSend";
import { useThreads } from "./useThreads";

type AppServerHandlers = Parameters<typeof useAppServerEvents>[0];

let handlers: AppServerHandlers | null = null;

vi.mock("@app/hooks/useAppServerEvents", () => ({
  useAppServerEvents: (incoming: AppServerHandlers) => {
    handlers = incoming;
  },
}));

vi.mock("@services/tauri", () => ({
  respondToServerRequest: vi.fn(),
  respondToUserInputRequest: vi.fn(),
  rememberApprovalRule: vi.fn(),
  sendUserMessage: vi.fn(),
  steerTurn: vi.fn(),
  startReview: vi.fn(),
  startThread: vi.fn(),
  listThreads: vi.fn(),
  resumeThread: vi.fn(),
  readThread: vi.fn(),
  readThreadHistory: vi.fn(),
  releaseThread: vi.fn().mockResolvedValue(undefined),
  archiveThread: vi.fn(),
  setThreadName: vi.fn(),
  getAccountRateLimits: vi.fn(),
  getAccountInfo: vi.fn(),
  interruptTurn: vi.fn(),
}));

const workspace: WorkspaceInfo = {
  id: "ws-1",
  name: "CodexMonitor",
  path: "/tmp/codex",
  connected: true,
  settings: { sidebarCollapsed: false },
};

describe("useThreads UX integration", () => {
  let now: number;
  let nowSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    handlers = null;
    localStorage.clear();
    vi.clearAllMocks();
    now = 1000;
    nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now++);
  });

  afterEach(() => {
    vi.useRealTimers();
    nowSpy.mockRestore();
  });

  function savedThread(text: string) {
    return { result: { thread: { id: "saved", turns: [{ items: [
      { id: "reply", type: "agentMessage", text },
    ] }] } } };
  }

  function fullSavedThread() {
    const { result: { thread } } = savedThread("Stale latest reply");
    thread.turns.unshift({ items: [{ id: "older", type: "agentMessage", text: "Older reply" }] });
    return { result: { thread } };
  }

  it.each(["connect", "initialize", "resume", "closing"])("recovers a temporary %s failure when opening a saved chat", async stage => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const connectOnSelect = vi.fn().mockResolvedValue(undefined);
    if (stage === "connect") {
      connectOnSelect.mockRejectedValueOnce(new Error("Codex session has closed"));
    } else if (stage === "initialize") {
      connectOnSelect.mockRejectedValueOnce(new Error("Codex app-server did not respond to initialize. Check that `codex app-server` works in Terminal."));
    } else if (stage === "closing") {
      vi.mocked(resumeThread).mockResolvedValueOnce({
        error: { message: "thread saved is closing; retry thread/resume" },
      });
    } else {
      vi.mocked(resumeThread).mockRejectedValueOnce("workspace not connected");
    }
    vi.mocked(resumeThread).mockResolvedValueOnce(savedThread("Recovered"));
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn(), connectOnSelect }),
    );
    await act(async () => result.current.setActiveThreadId("saved"));
    expect(result.current.activeThreadOpening).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(500));
    if (stage === "closing") expect(connectOnSelect).toHaveBeenCalledTimes(1);
    else expect(connectOnSelect).toHaveBeenLastCalledWith("ws-1", true);
    expect(result.current.activeThreadWritable).toBe(true);
    expect(result.current.activeItems.map(item => item.id)).toEqual(["reply"]);
  });

  it("leaves a permanent workspace refusal available for manual retry", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const connectOnSelect = vi.fn().mockRejectedValue(new Error("Permission denied"));
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn(), connectOnSelect }),
    );
    await act(async () => result.current.setActiveThreadId("saved"));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(connectOnSelect).toHaveBeenCalledTimes(1);
    expect(resumeThread).not.toHaveBeenCalled();
    expect(result.current.activeThreadOpening).toBe(false);
  });

  it.each(["switch", "release", "stay"])("bounds recovery when the user chooses to %s", async action => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.mocked(resumeThread).mockRejectedValue("workspace not connected");
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    await act(async () => result.current.setActiveThreadId("saved"));
    if (action === "switch") act(() => result.current.setActiveThreadId(null));
    if (action === "release") act(() => result.current.releaseThreadForWorkspace("ws-1", "saved"));
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(resumeThread).toHaveBeenCalledTimes(action === "stay" ? 2 : 1);
    expect(result.current.activeThreadOpening).toBe(false);
    vi.mocked(resumeThread).mockReset();
  });

  it("cancels the delayed preview when leaving a slow chat", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let finish: (value: unknown) => void = () => {};
    vi.mocked(resumeThread).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    await act(async () => result.current.setActiveThreadId("saved"));
    await act(async () => result.current.setActiveThreadId(null));
    await act(async () => vi.advanceTimersByTimeAsync(300));
    await act(async () => finish(savedThread("Latest")));
    expect(readThreadHistory).not.toHaveBeenCalled();
  });

  it("only loads the next older page on demand and ignores stale pages after switching", async () => {
    vi.mocked(resumeThread)
      .mockResolvedValueOnce({ ...savedThread("Latest"), hasEarlierTurns: true, olderCursor: "page2" })
      .mockResolvedValueOnce(savedThread("Another"));
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    await act(async () => result.current.setActiveThreadId("saved"));
    expect(readThreadHistory).not.toHaveBeenCalled();
    expect(result.current.hasOlderMessages).toBe(true);
    let resolvePage: (value: unknown) => void = () => {};
    vi.mocked(readThreadHistory).mockImplementationOnce(() => new Promise(resolve => { resolvePage = resolve; }));
    await act(async () => {
      result.current.onLoadOlderMessages();
      result.current.onLoadOlderMessages();
    });
    expect(readThreadHistory).toHaveBeenCalledExactlyOnceWith("ws-1", "saved", "page2");
    await act(async () => result.current.setActiveThreadId("second"));
    await act(async () => resolvePage(fullSavedThread()));
    await act(async () => result.current.setActiveThreadId("saved"));
    expect(result.current.activeItems.map(item => item.id)).toEqual(["reply"]);
    vi.mocked(readThreadHistory).mockResolvedValueOnce(fullSavedThread());
    await act(async () => result.current.onLoadOlderMessages());
    expect(result.current.activeItems.map(item => item.id)).toEqual(["older", "reply"]);
    expect(result.current.hasOlderMessages).toBe(false);
  });

  it("does not create a thread on a newly selected machine after delayed setup", async () => {
    let finish = () => {};
    const setup = new Promise<void>(resolve => { finish = resolve; });
    const { result, unmount } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs: () => setup }),
    );
    const pending = result.current.startThread();
    unmount();
    finish();
    await pending;
    expect(startThread).not.toHaveBeenCalled();
  });

  it("shows saved history before the writer is ready and then shows the resumed history", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let finishResume: (value: unknown) => void = () => {};
    vi.mocked(readThreadHistory).mockResolvedValueOnce(savedThread("Saved reply"));
    vi.mocked(resumeThread).mockImplementationOnce(() =>
      new Promise(resolve => { finishResume = resolve; }),
    );
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );

    await act(async () => result.current.setActiveThreadId("saved"));
    expect(readThreadHistory).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(readThreadHistory).toHaveBeenCalledWith("ws-1", "saved", "");
    expect(result.current.activeItems).toEqual([
      expect.objectContaining({ id: "reply", text: "Saved reply" }),
    ]);
    expect(result.current.activeThreadWritable).toBe(false);
    expect(result.current.activeThreadOpening).toBe(true);

    await act(async () => result.current.setActiveThreadId("saved"));
    expect(resumeThread).toHaveBeenCalledTimes(1);

    await act(async () => finishResume(savedThread("Latest reply")));
    expect(result.current.activeItems).toEqual([
      expect.objectContaining({ id: "reply", text: "Latest reply" }),
    ]);
    expect(result.current.activeThreadWritable).toBe(true);
    expect(result.current.activeThreadOpening).toBe(false);
  });

  it("ignores a read that finishes after writer resume", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let finishResume: (value: unknown) => void = () => {};
    let finishRead: (value: unknown) => void = () => {};
    vi.mocked(readThreadHistory).mockImplementationOnce(() =>
      new Promise(resolve => { finishRead = resolve; }),
    );
    vi.mocked(resumeThread).mockImplementationOnce(() =>
      new Promise(resolve => { finishResume = resolve; }),
    );
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    await act(async () => result.current.setActiveThreadId("saved"));
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(readThreadHistory).toHaveBeenCalledExactlyOnceWith("ws-1", "saved", "");
    await act(async () => finishResume(savedThread("Latest reply")));
    expect(result.current.activeThreadWritable).toBe(true);
    await act(async () => finishRead(savedThread("Older reply")));
    expect(result.current.activeItems).toEqual([
      expect.objectContaining({ id: "reply", text: "Latest reply" }),
    ]);
  });

  it.each([false, true])("uses the fast resume snapshot with another writer = %s", async (activeWriterElsewhere) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.mocked(resumeThread).mockResolvedValueOnce({
      ...savedThread("Latest reply"),
      activeWriterElsewhere,
    });
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );

    await act(async () => result.current.setActiveThreadId("saved"));
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(result.current.activeWriterElsewhere).toBe(activeWriterElsewhere);
    expect(result.current.activeThreadWritable).toBe(!activeWriterElsewhere);
    expect(result.current.activeItems).toEqual([
      expect.objectContaining({ id: "reply", text: "Latest reply" }),
    ]);
    expect(readThreadHistory).not.toHaveBeenCalled();
  });

  it.each([false, true])("makes a partial resume ready before restoring history, read-only = %s", async (activeWriterElsewhere) => {
    let finishRead: (value: unknown) => void = () => {};
    vi.mocked(resumeThread).mockResolvedValueOnce({
      ...savedThread("Latest reply"), hasEarlierTurns: true, activeWriterElsewhere,
    });
    vi.mocked(readThreadHistory).mockImplementationOnce(() =>
      new Promise(resolve => { finishRead = resolve; }),
    );
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );

    await act(async () => result.current.setActiveThreadId("saved"));
    expect(result.current.activeThreadOpening).toBe(false);
    expect(result.current.activeThreadWritable).toBe(!activeWriterElsewhere);
    expect(result.current.activeItems).toEqual([
      expect.objectContaining({ id: "reply", text: "Latest reply" }),
    ]);
    expect(readThreadHistory).toHaveBeenCalledExactlyOnceWith("ws-1", "saved");

    await act(async () => finishRead(fullSavedThread()));
    expect(result.current.activeItems).toEqual([
      expect.objectContaining({ id: "older", text: "Older reply" }),
      expect.objectContaining({ id: "reply", text: "Latest reply" }),
    ]);
  });

  it.each([false, true])("reuses the fallback read for a partial resume, fallback settled = %s", async (fallbackSettled) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let finishResume: (value: unknown) => void = () => {};
    let finishRead: (value: unknown) => void = () => {};
    vi.mocked(resumeThread).mockImplementationOnce(() =>
      new Promise(resolve => { finishResume = resolve; }),
    );
    vi.mocked(readThreadHistory).mockImplementationOnce(() =>
      new Promise(resolve => { finishRead = resolve; }),
    );
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );

    await act(async () => result.current.setActiveThreadId("saved"));
    await act(async () => vi.advanceTimersByTimeAsync(250));
    if (fallbackSettled) await act(async () => finishRead(fullSavedThread()));
    await act(async () => finishResume({ ...savedThread("Latest reply"), hasEarlierTurns: true }));
    if (!fallbackSettled) await act(async () => finishRead(fullSavedThread()));

    expect(readThreadHistory).toHaveBeenCalledExactlyOnceWith("ws-1", "saved", "");
    expect(result.current.activeItems).toEqual([
      expect.objectContaining({ id: "older", text: "Older reply" }),
      expect.objectContaining({ id: "reply", text: "Latest reply" }),
    ]);
  });

  it.each([false, true])("keeps paginated history after metadata-only resume, preview first = %s", async (previewFirst) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let finishResume: (value: unknown) => void = () => {};
    let finishRead: (value: unknown) => void = () => {};
    vi.mocked(resumeThread).mockImplementationOnce(() =>
      new Promise(resolve => { finishResume = resolve; }),
    );
    vi.mocked(readThreadHistory)
      .mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }))
      .mockResolvedValueOnce(fullSavedThread());
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );

    await act(async () => result.current.setActiveThreadId("saved"));
    await act(async () => vi.advanceTimersByTimeAsync(250));
    const preview = { ...savedThread("Saved reply"), olderCursor: "page2" };
    if (previewFirst) await act(async () => finishRead(preview));
    await act(async () => finishResume({ result: { thread: { id: "saved", turns: [] } }, hasEarlierTurns: true }));
    if (!previewFirst) await act(async () => finishRead(preview));

    expect(readThreadHistory).toHaveBeenCalledExactlyOnceWith("ws-1", "saved", "");
    expect(result.current.hasOlderMessages).toBe(true);
    await act(async () => result.current.onLoadOlderMessages());
    expect(readThreadHistory).toHaveBeenLastCalledWith("ws-1", "saved", "page2");
    expect(result.current.activeItems).toEqual([
      expect.objectContaining({ id: "older", text: "Older reply" }),
      expect.objectContaining({ id: "reply", text: "Saved reply" }),
    ]);
    expect(result.current.hasOlderMessages).toBe(false);
  });

  it("retries restoring earlier history after a forced refresh when the first read fails", async () => {
    vi.mocked(resumeThread)
      .mockResolvedValueOnce(savedThread("Old local reply"))
      .mockResolvedValueOnce({ ...savedThread("Latest reply"), hasEarlierTurns: true });
    vi.mocked(readThreadHistory)
      .mockRejectedValueOnce(new Error("Could not load history"))
      .mockResolvedValueOnce(fullSavedThread());
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );

    await act(async () => result.current.setActiveThreadId("saved"));
    await act(async () => { await result.current.refreshThread("ws-1", "saved"); });

    expect(readThreadHistory).toHaveBeenCalledTimes(2);
    expect(result.current.activeItems).toEqual([
      expect.objectContaining({ id: "older", text: "Older reply" }),
      expect.objectContaining({ id: "reply", text: "Latest reply" }),
    ]);
  });

  it("restores earlier history behind live items received before the first resume", async () => {
    vi.mocked(resumeThread).mockResolvedValueOnce({
      ...savedThread("Latest reply"), hasEarlierTurns: true,
    });
    vi.mocked(readThreadHistory).mockResolvedValueOnce(fullSavedThread());
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    act(() => {
      handlers?.onAgentMessageCompleted?.({
        workspaceId: "ws-1",
        threadId: "saved",
        itemId: "reply",
        text: "Live reply",
      });
    });
    await act(async () => result.current.setActiveThreadId("saved"));

    expect(result.current.activeItems).toEqual([
      expect.objectContaining({ id: "older", text: "Older reply" }),
      expect.objectContaining({ id: "reply", text: "Live reply" }),
    ]);
    expect(readThreadHistory).toHaveBeenCalledExactlyOnceWith("ws-1", "saved");
  });

  it("discards an earlier-history read that resolves after closing and reopening the tab", async () => {
    let finishRead: (value: unknown) => void = () => {};
    vi.mocked(resumeThread)
      .mockResolvedValueOnce({ ...savedThread("Partial reply"), hasEarlierTurns: true })
      .mockResolvedValueOnce(savedThread("Reopened reply"));
    vi.mocked(readThreadHistory).mockImplementationOnce(() =>
      new Promise(resolve => { finishRead = resolve; }),
    );
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );

    await act(async () => result.current.setActiveThreadId("saved"));
    act(() => {
      result.current.releaseThreadForWorkspace("ws-1", "saved");
      result.current.setActiveThreadId(null);
    });
    await act(async () => result.current.setActiveThreadId("saved"));
    await act(async () => finishRead(fullSavedThread()));

    expect(result.current.activeItems).toEqual([
      expect.objectContaining({ id: "reply", text: "Reopened reply" }),
    ]);
  });

  it("restores earlier history when reopening a running conversation that kept its writer", async () => {
    let finishCanceledRead: (value: unknown) => void = () => {};
    vi.mocked(resumeThread).mockResolvedValueOnce({
      ...savedThread("Latest reply"), hasEarlierTurns: true,
    });
    vi.mocked(readThreadHistory)
      .mockImplementationOnce(() => new Promise(resolve => { finishCanceledRead = resolve; }))
      .mockResolvedValueOnce(fullSavedThread());
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );

    await act(async () => result.current.setActiveThreadId("saved"));
    act(() => handlers?.onTurnStarted?.("ws-1", "saved", "turn-1"));
    act(() => {
      result.current.releaseThreadForWorkspace("ws-1", "saved");
      result.current.setActiveThreadId(null);
    });
    await act(async () => result.current.setActiveThreadId("saved"));
    await act(async () => finishCanceledRead(savedThread("Canceled reply")));

    expect(releaseThread).not.toHaveBeenCalled();
    expect(resumeThread).toHaveBeenCalledTimes(1);
    expect(readThreadHistory).toHaveBeenCalledTimes(2);
    expect(result.current.activeItems).toEqual([
      expect.objectContaining({ id: "older", text: "Older reply" }),
      expect.objectContaining({ id: "reply", text: "Latest reply" }),
    ]);
  });

  it("uses the new boundary when a refreshed page has no cached overlap", async () => {
    const latest = savedThread("After handoff");
    latest.result.thread.turns[0].items[0].id = "fresh";
    vi.mocked(resumeThread).mockResolvedValueOnce(savedThread("Before handoff"))
      .mockResolvedValueOnce({ ...latest, hasEarlierTurns: true, olderCursor: "gap" });
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    await act(async () => result.current.setActiveThreadId("saved"));
    await act(async () => { await result.current.refreshThread("ws-1", "saved"); });
    expect(result.current.activeItems.map(item => item.id)).toEqual(["fresh"]);
    expect(result.current.hasOlderMessages).toBe(true);
    vi.mocked(readThreadHistory).mockResolvedValueOnce(fullSavedThread());
    await act(async () => result.current.onLoadOlderMessages());
    expect(readThreadHistory).toHaveBeenCalledWith("ws-1", "saved", "gap");
    expect(result.current.activeItems.map(item => item.id)).toEqual(["older", "reply", "fresh"]);
  });

  it("pages through saved messages if writer resume failed", async () => {
    vi.mocked(resumeThread).mockRejectedValueOnce(new Error("Cannot resume"));
    vi.mocked(readThreadHistory).mockResolvedValueOnce({ ...savedThread("Saved"), olderCursor: "previous" })
      .mockResolvedValueOnce(fullSavedThread());
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    await act(async () => result.current.setActiveThreadId("saved"));
    await act(async () => result.current.onLoadOlderMessages());
    expect(readThreadHistory).toHaveBeenLastCalledWith("ws-1", "saved", "previous");
    expect(result.current.activeItems.map(item => item.id)).toEqual(["older", "reply"]);
    expect(result.current.activeThreadWritable).toBe(false);
  });

  it("keeps saved history available and exposes a retry after writer resume fails", async () => {
    vi.mocked(readThreadHistory).mockResolvedValueOnce(savedThread("Saved reply"));
    vi.mocked(resumeThread)
      .mockRejectedValueOnce(new Error("Cannot resume"))
      .mockResolvedValueOnce(savedThread("Latest reply"));
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    await act(async () => result.current.setActiveThreadId("saved"));
    expect(result.current.activeItems).toEqual([
      expect.objectContaining({ id: "reply", text: "Saved reply" }),
    ]);
    expect(result.current.activeThreadWritable).toBe(false);
    expect(result.current.activeThreadOpening).toBe(false);
    await act(async () => { await result.current.refreshThread("ws-1", "saved"); });
    expect(result.current.activeThreadWritable).toBe(true);
  });

  it("releases a writer when the tab closes during its first resume", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let finishResume: (value: unknown) => void = () => {};
    vi.mocked(resumeThread).mockImplementationOnce(() =>
      new Promise(resolve => { finishResume = resolve; }),
    );
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    await act(async () => result.current.setActiveThreadId("saved"));
    act(() => {
      result.current.releaseThreadForWorkspace("ws-1", "saved");
      result.current.setActiveThreadId(null);
    });
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(readThreadHistory).not.toHaveBeenCalled();
    expect(releaseThread).not.toHaveBeenCalled();
    await act(async () => finishResume(savedThread("Latest reply")));
    expect(releaseThread).toHaveBeenCalledExactlyOnceWith("ws-1", "saved");
  });

  it("resumes a closed writer even when its old messages are still visible", async () => {
    vi.mocked(resumeThread)
      .mockResolvedValueOnce(savedThread("First reply"))
      .mockResolvedValueOnce(savedThread("Current reply"));
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    await act(async () => result.current.setActiveThreadId("saved"));
    act(() => handlers?.onThreadClosed?.("ws-1", "saved"));
    expect(result.current.activeThreadWritable).toBe(false);
    await act(async () => result.current.setActiveThreadId("saved"));
    expect(resumeThread).toHaveBeenCalledTimes(2);
    expect(result.current.activeThreadWritable).toBe(true);
  });

  it("releases a background tab after refreshing the project list", async () => {
    vi.mocked(resumeThread).mockResolvedValueOnce(savedThread("First reply"));
    vi.mocked(listThreads).mockResolvedValueOnce({
      result: { data: [{ id: "saved", cwd: workspace.path, preview: "First" }] },
    });
    const { result } = renderHook(() => {
      const threads = useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() });
      const sidebar = useThreadListActions({
        threadListSortKey: "updated_at",
        setThreadListSortKey: vi.fn(),
        workspaces: [workspace],
        refreshWorkspaces: async () => [workspace],
        listThreadsForWorkspaces: threads.listThreadsForWorkspaces,
      });
      return { ...threads, ...sidebar };
    });
    await act(async () => result.current.setActiveThreadId("saved"));
    expect(result.current.activeThreadWritable).toBe(true);
    act(() => result.current.setActiveThreadId(null));
    await act(async () => result.current.handleRefreshAllWorkspaceThreads());
    act(() => result.current.releaseThreadForWorkspace("ws-1", "saved"));
    expect(releaseThread).toHaveBeenCalledExactlyOnceWith("ws-1", "saved");
  });

  it("releases an idle conversation and resumes the original ID again on reopen", async () => {
    vi.mocked(resumeThread).mockResolvedValue({
      result: { thread: { id: "saved", turns: [{ items: [
        { id: "reply", type: "agentMessage", text: "From Codex" },
      ] }] } },
    });
    const { result, rerender } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    act(() => result.current.setActiveThreadId("saved"));
    await waitFor(() => expect(result.current.activeItems.length).toBe(1));
    act(() => result.current.resetWorkspaceThreads("ws-1"));
    rerender();
    expect(result.current.activeThreadWritable).toBe(true);
    act(() => {
      result.current.releaseThreadForWorkspace("ws-1", "saved");
      result.current.setActiveThreadId(null);
    });
    await waitFor(() => expect(releaseThread).toHaveBeenCalledWith("ws-1", "saved"));
    act(() => result.current.setActiveThreadId("saved"));
    await waitFor(() => expect(resumeThread).toHaveBeenCalledTimes(2));
    expect(resumeThread).toHaveBeenLastCalledWith("ws-1", "saved");
    expect(startThread).not.toHaveBeenCalled();
    expect(archiveThread).not.toHaveBeenCalled();
  });

  it("does not reopen a tab closed while connecting to a discovered project", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let finish = () => {};
    const connection = new Promise<void>(resolve => { finish = resolve; });
    const { result } = renderHook(() => useThreads({
      activeWorkspace: workspace, onWorkspaceConnected: vi.fn(), connectOnSelect: () => connection,
    }));
    act(() => result.current.setActiveThreadId("pending"));
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(readThreadHistory).not.toHaveBeenCalled();
    await act(async () => {
      result.current.releaseThreadForWorkspace("ws-1", "pending");
      result.current.setActiveThreadId(null);
      finish();
      await connection;
    });
    expect(resumeThread).not.toHaveBeenCalled();
    expect(readThreadHistory).not.toHaveBeenCalled();
  });

  it("keeps a running conversation attached until the turn finishes", async () => {
    vi.mocked(resumeThread).mockResolvedValue({ result: { thread: { id: "thread-1", turns: [] } } });
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    await act(async () => result.current.setActiveThreadId("thread-1"));
    act(() => handlers?.onTurnStarted?.("ws-1", "thread-1", "turn-1"));
    act(() => result.current.releaseThreadForWorkspace("ws-1", "thread-1"));
    expect(releaseThread).not.toHaveBeenCalled();
    act(() => handlers?.onTurnCompleted?.("ws-1", "thread-1", "turn-1"));
    await waitFor(() => expect(releaseThread).toHaveBeenCalledWith("ws-1", "thread-1"));
  });

  it("shows the original history while another app owns the writer and retries the same ID", async () => {
    const resultData = { thread: { id: "busy", turns: [{ items: [
      { id: "reply", type: "agentMessage", text: "From Codex" },
    ] }] } };
    vi.mocked(resumeThread)
      .mockResolvedValueOnce({ result: resultData, activeWriterElsewhere: true })
      .mockResolvedValueOnce({ result: resultData });
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    await act(async () => result.current.setActiveThreadId("busy"));
    expect(result.current.activeItems.length).toBe(1);
    expect(result.current.activeWriterElsewhere).toBe(true);
    await act(async () => { await result.current.refreshThread("ws-1", "busy"); });
    expect(result.current.activeWriterElsewhere).toBe(false);
    expect(resumeThread).toHaveBeenLastCalledWith("ws-1", "busy");
    expect(startThread).not.toHaveBeenCalled();
  });

  it("refreshes the latest reply when returning to a previously read-only tab", async () => {
    vi.mocked(resumeThread)
      .mockResolvedValueOnce({ ...savedThread("Before handoff"), activeWriterElsewhere: true })
      .mockResolvedValueOnce({ ...savedThread("After handoff"), hasEarlierTurns: true });
    vi.mocked(readThreadHistory).mockResolvedValueOnce(fullSavedThread());
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    await act(async () => result.current.setActiveThreadId("saved"));
    expect(result.current.activeWriterElsewhere).toBe(true);
    act(() => result.current.setActiveThreadId(null));
    await act(async () => result.current.setActiveThreadId("saved"));
    expect(result.current.activeThreadWritable).toBe(true);
    expect(result.current.activeItems).toEqual([
      expect.objectContaining({ text: "Older reply" }),
      expect.objectContaining({ text: "After handoff" }),
    ]);
  });

  it("releases a writer acquired by a retry after the tab was closed", async () => {
    const saved = { result: { thread: { id: "retry", turns: [] } } };
    let finish = () => {};
    vi.mocked(resumeThread)
      .mockResolvedValueOnce({ ...saved, activeWriterElsewhere: true })
      .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(saved); }));
    const { result } = renderHook(() =>
      useThreads({ activeWorkspace: workspace, onWorkspaceConnected: vi.fn() }),
    );
    await act(async () => result.current.setActiveThreadId("retry"));
    act(() => { void result.current.refreshThread("ws-1", "retry"); });
    act(() => {
      result.current.releaseThreadForWorkspace("ws-1", "retry");
      result.current.setActiveThreadId(null);
    });
    expect(releaseThread).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(releaseThread).toHaveBeenCalledWith("ws-1", "retry");
  });

  it("resumes selected threads when no local items exist", async () => {
    vi.mocked(resumeThread).mockResolvedValue({
      result: {
        thread: {
          id: "thread-2",
          preview: "Remote preview",
          updated_at: 9999,
          turns: [
            {
              items: [
                {
                  type: "userMessage",
                  id: "server-user-1",
                  content: [{ type: "text", text: "Hello" }],
                },
                {
                  type: "agentMessage",
                  id: "assistant-1",
                  text: "Hello world",
                },
                {
                  type: "enteredReviewMode",
                  id: "review-1",
                },
              ],
            },
          ],
        },
      },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    expect(handlers).not.toBeNull();

    act(() => {
      result.current.setActiveThreadId("thread-2");
    });

    await waitFor(() => {
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith("ws-1", "thread-2");
    });

    await waitFor(() => {
      expect(result.current.threadStatusById["thread-2"]?.isReviewing).toBe(true);
    });

    const activeItems = result.current.activeItems;
    const assistantMerged = activeItems.find(
      (item) =>
        item.kind === "message" &&
        item.role === "assistant" &&
        item.id === "assistant-1",
    );
    expect(assistantMerged?.kind).toBe("message");
    if (assistantMerged?.kind === "message") {
      expect(assistantMerged.text).toBe("Hello world");
    }
  });

  it("applies runtime codex args before start and selection resume", async () => {
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => undefined);
    vi.mocked(startThread).mockResolvedValue({
      result: { thread: { id: "thread-new" } },
    } as Awaited<ReturnType<typeof startThread>>);
    vi.mocked(resumeThread).mockResolvedValue({
      result: {
        thread: {
          id: "thread-2",
          preview: "Remote preview",
          updated_at: 9999,
          turns: [],
        },
      },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    await act(async () => {
      await result.current.startThread();
    });

    expect(ensureWorkspaceRuntimeCodexArgs).toHaveBeenCalledWith("ws-1", null);
    expect(vi.mocked(startThread)).toHaveBeenCalledWith("ws-1");
    const startEnsureCallOrder = ensureWorkspaceRuntimeCodexArgs.mock.invocationCallOrder[0];
    const startThreadCallOrder = vi.mocked(startThread).mock.invocationCallOrder[0];
    expect(startEnsureCallOrder).toBeLessThan(startThreadCallOrder);

    act(() => {
      result.current.setActiveThreadId("thread-2");
    });

    await waitFor(() => {
      expect(ensureWorkspaceRuntimeCodexArgs).toHaveBeenCalledWith("ws-1", "thread-2");
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith("ws-1", "thread-2");
    });

    const selectEnsureCallOrder = ensureWorkspaceRuntimeCodexArgs.mock.invocationCallOrder[1];
    const resumeThreadCallOrder = vi.mocked(resumeThread).mock.invocationCallOrder[0];
    expect(selectEnsureCallOrder).toBeLessThan(resumeThreadCallOrder);
  });

  it("applies runtime codex args before direct startThreadForWorkspace calls", async () => {
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => undefined);
    vi.mocked(startThread).mockResolvedValue({
      result: { thread: { id: "thread-direct-new" } },
    } as Awaited<ReturnType<typeof startThread>>);

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    await act(async () => {
      await result.current.startThreadForWorkspace("ws-1", { activate: false });
    });

    expect(ensureWorkspaceRuntimeCodexArgs).toHaveBeenCalledWith("ws-1", null);
    expect(vi.mocked(startThread)).toHaveBeenCalledWith("ws-1");

    const ensureCallOrder = ensureWorkspaceRuntimeCodexArgs.mock.invocationCallOrder[0];
    const startThreadCallOrder = vi.mocked(startThread).mock.invocationCallOrder[0];
    expect(ensureCallOrder).toBeLessThan(startThreadCallOrder);
  });

  it("still resumes selected thread when runtime codex args sync fails", async () => {
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => {
      throw new Error("runtime sync failed");
    });
    vi.mocked(resumeThread).mockResolvedValue({
      result: {
        thread: {
          id: "thread-2",
          preview: "Remote preview",
          updated_at: 9999,
          turns: [],
        },
      },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-2");
    });

    await waitFor(() => {
      expect(ensureWorkspaceRuntimeCodexArgs).toHaveBeenCalledWith("ws-1", "thread-2");
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith("ws-1", "thread-2");
    });
  });

  it("does not preflight runtime codex args on selection while a workspace thread is processing", async () => {
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => undefined);
    vi.mocked(resumeThread).mockImplementation(async (_workspaceId, threadId) => ({
      result: {
        thread: {
          id: threadId,
          preview: `Thread ${threadId}`,
          updated_at: 9999,
          turns: [],
        },
      },
    }));

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-1");
    });

    await waitFor(() => {
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith("ws-1", "thread-1");
    });

    vi.mocked(resumeThread).mockClear();
    ensureWorkspaceRuntimeCodexArgs.mockClear();

    act(() => {
      handlers?.onTurnStarted?.("ws-1", "thread-1", "turn-1");
    });

    await waitFor(() => {
      expect(result.current.threadStatusById["thread-1"]?.isProcessing).toBe(true);
    });

    act(() => {
      result.current.setActiveThreadId("thread-2");
    });

    await waitFor(() => {
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith("ws-1", "thread-2");
    });

    expect(ensureWorkspaceRuntimeCodexArgs).not.toHaveBeenCalled();
  });

  it("does not preflight runtime codex args on selection when a hidden thread is processing", async () => {
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => undefined);
    vi.mocked(resumeThread).mockImplementation(async (_workspaceId, threadId) => ({
      result: {
        thread: {
          id: threadId,
          preview: `Thread ${threadId}`,
          updated_at: 9999,
          turns: [],
        },
      },
    }));

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    act(() => {
      handlers?.onTurnStarted?.("ws-1", "thread-hidden", "turn-hidden-1");
      handlers?.onBackgroundThreadAction?.("ws-1", "thread-hidden", "hide");
    });

    await waitFor(() => {
      expect(result.current.threadStatusById["thread-hidden"]?.isProcessing).toBe(true);
    });

    act(() => {
      result.current.setActiveThreadId("thread-2");
    });

    await waitFor(() => {
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith("ws-1", "thread-2");
    });

    expect(ensureWorkspaceRuntimeCodexArgs).not.toHaveBeenCalled();
  });

  it("does not preflight runtime codex args on send when another workspace thread is processing", async () => {
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => undefined);
    vi.mocked(resumeThread).mockImplementation(async (_workspaceId, threadId) => ({
      result: {
        thread: {
          id: threadId,
          preview: `Thread ${threadId}`,
          updated_at: 9999,
          turns: [],
        },
      },
    }));
    vi.mocked(sendUserMessageService).mockResolvedValue({
      result: { turn: { id: "turn-target-1" } },
    } as Awaited<ReturnType<typeof sendUserMessageService>>);

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-busy");
    });

    await waitFor(() => {
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith("ws-1", "thread-busy");
    });

    act(() => {
      handlers?.onTurnStarted?.("ws-1", "thread-busy", "turn-busy-1");
    });

    await waitFor(() => {
      expect(result.current.threadStatusById["thread-busy"]?.isProcessing).toBe(true);
    });

    ensureWorkspaceRuntimeCodexArgs.mockClear();

    await act(async () => {
      await result.current.sendUserMessageToThread(
        workspace,
        "thread-target",
        "hello target",
      );
    });

    expect(ensureWorkspaceRuntimeCodexArgs).not.toHaveBeenCalled();
    const sendCalls = vi.mocked(sendUserMessageService).mock.calls;
    const sendCall = sendCalls[sendCalls.length - 1];
    expect(sendCall?.[0]).toBe("ws-1");
    expect(sendCall?.[1]).toBe("thread-target");
    expect(sendCall?.[2]).toBe("hello target");
  });

  it("still starts thread when runtime codex args sync fails", async () => {
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => {
      throw new Error("runtime sync failed");
    });
    vi.mocked(startThread).mockResolvedValue({
      result: { thread: { id: "thread-new" } },
    } as Awaited<ReturnType<typeof startThread>>);

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    let threadId: string | null = null;
    await act(async () => {
      threadId = await result.current.startThread();
    });

    expect(ensureWorkspaceRuntimeCodexArgs).toHaveBeenCalledWith("ws-1", null);
    expect(vi.mocked(startThread)).toHaveBeenCalledWith("ws-1");
    expect(threadId).toBe("thread-new");
  });

  it("defers trimming until scrollback settings hydrate", async () => {
    const totalItems = 240;
    const items = Array.from({ length: totalItems }, (_, index) =>
      index % 2 === 0
        ? {
            type: "userMessage",
            id: `server-user-${index}`,
            content: [{ type: "text", text: `User ${index}` }],
          }
        : {
            type: "agentMessage",
            id: `server-assistant-${index}`,
            text: `Assistant ${index}`,
          },
    );

    vi.mocked(resumeThread).mockResolvedValue({
      result: {
        thread: {
          id: "thread-scrollback",
          preview: "Remote preview",
          updated_at: 9999,
          turns: [
            {
              items,
            },
          ],
        },
      },
    });

    const { result, rerender } = renderHook(
      ({ scrollbackItems }) =>
        useThreads({
          activeWorkspace: workspace,
          onWorkspaceConnected: vi.fn(),
          chatHistoryScrollbackItems: scrollbackItems,
        }),
      {
        initialProps: {
          scrollbackItems: null as number | null,
        },
      },
    );

    expect(handlers).not.toBeNull();

    act(() => {
      result.current.setActiveThreadId("thread-scrollback");
    });

    await waitFor(() => {
      expect(vi.mocked(resumeThread)).toHaveBeenCalledWith(
        "ws-1",
        "thread-scrollback",
      );
    });

    await waitFor(() => {
      expect(result.current.activeItems).toHaveLength(totalItems);
    });

    rerender({ scrollbackItems: 200 });

    await waitFor(() => {
      expect(result.current.activeItems).toHaveLength(200);
    });
  });

  it("keeps the latest plan visible when a new turn starts", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-1", {
        explanation: " Plan note ",
        plan: [{ step: "Do it", status: "in_progress" }],
      });
    });

    expect(result.current.planByThread["thread-1"]).toEqual({
      turnId: "turn-1",
      explanation: "Plan note",
      steps: [{ step: "Do it", status: "inProgress" }],
    });

    act(() => {
      handlers?.onTurnStarted?.("ws-1", "thread-1", "turn-2");
    });

    expect(result.current.planByThread["thread-1"]).toEqual({
      turnId: "turn-1",
      explanation: "Plan note",
      steps: [{ step: "Do it", status: "inProgress" }],
    });
  });

  it("stores turn diff updates from app-server events", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnDiffUpdated?.(
        "ws-1",
        "thread-1",
        "diff --git a/src/a.ts b/src/a.ts",
      );
    });

    expect(result.current.turnDiffByThread["thread-1"]).toBe(
      "diff --git a/src/a.ts b/src/a.ts",
    );
  });

  it("confirms the writer once when only local events have populated the chat", async () => {
    vi.mocked(resumeThread).mockResolvedValue({
      result: {
        thread: {
          id: "thread-3",
          preview: "Remote preview",
          updated_at: 9999,
          turns: [
            {
              items: [
                {
                  type: "userMessage",
                  id: "server-user-1",
                  content: [{ type: "text", text: "Remote hello" }],
                },
                {
                  type: "agentMessage",
                  id: "server-assistant-1",
                  text: "Remote response",
                },
              ],
            },
          ],
        },
      },
    });
    const ensureWorkspaceRuntimeCodexArgs = vi.fn(async () => undefined);

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        ensureWorkspaceRuntimeCodexArgs,
      }),
    );

    expect(handlers).not.toBeNull();

    act(() => {
      handlers?.onAgentMessageCompleted?.({
        workspaceId: "ws-1",
        threadId: "thread-3",
        itemId: "local-assistant-1",
        text: "Local response",
      });
    });

    act(() => {
      result.current.setActiveThreadId("thread-3");
    });

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.activeThreadWritable).toBe(true);
    await act(async () => result.current.setActiveThreadId("thread-3"));
    expect(resumeThread).toHaveBeenCalledExactlyOnceWith("ws-1", "thread-3");
    expect(ensureWorkspaceRuntimeCodexArgs).toHaveBeenCalledTimes(1);

    const activeItems = result.current.activeItems;
    const hasLocal = activeItems.some(
      (item) =>
        item.kind === "message" &&
        item.role === "assistant" &&
        item.id === "local-assistant-1",
    );
    const hasRemote = activeItems.some(
      (item) => item.kind === "message" && item.id === "server-user-1",
    );
    expect(hasLocal).toBe(true);
    expect(hasRemote).toBe(false);
  });

  it("clears empty plan updates to null", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-1", {
        explanation: "   ",
        plan: [],
      });
    });

    expect(result.current.planByThread["thread-1"]).toBeNull();
  });

  it("normalizes plan step status values", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-1", {
        explanation: "",
        plan: [
          { step: "Step 1", status: "in_progress" },
          { step: "Step 2", status: "in-progress" },
          { step: "Step 3", status: "in progress" },
          { step: "Step 4", status: "completed" },
          { step: "Step 5", status: "unknown" },
        ],
      });
    });

    expect(result.current.planByThread["thread-1"]).toEqual({
      turnId: "turn-1",
      explanation: null,
      steps: [
        { step: "Step 1", status: "inProgress" },
        { step: "Step 2", status: "inProgress" },
        { step: "Step 3", status: "inProgress" },
        { step: "Step 4", status: "completed" },
        { step: "Step 5", status: "pending" },
      ],
    });
  });

  it("replaces the plan when a new turn updates it", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-1", {
        explanation: "First plan",
        plan: [{ step: "Step 1", status: "pending" }],
      });
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-2", {
        explanation: "Next plan",
        plan: [{ step: "Step 2", status: "completed" }],
      });
    });

    expect(result.current.planByThread["thread-1"]).toEqual({
      turnId: "turn-2",
      explanation: "Next plan",
      steps: [{ step: "Step 2", status: "completed" }],
    });
  });

  it("keeps plans isolated per thread", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-1", {
        explanation: "Thread 1 plan",
        plan: [{ step: "Step 1", status: "pending" }],
      });
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-2", "turn-2", {
        explanation: "Thread 2 plan",
        plan: [{ step: "Step 2", status: "completed" }],
      });
    });

    expect(result.current.planByThread["thread-1"]).toEqual({
      turnId: "turn-1",
      explanation: "Thread 1 plan",
      steps: [{ step: "Step 1", status: "pending" }],
    });
    expect(result.current.planByThread["thread-2"]).toEqual({
      turnId: "turn-2",
      explanation: "Thread 2 plan",
      steps: [{ step: "Step 2", status: "completed" }],
    });
  });

  it("clears completed plans when a turn finishes", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-1", {
        explanation: "All done",
        plan: [{ step: "Step 1", status: "completed" }],
      });
    });

    expect(result.current.planByThread["thread-1"]).toEqual({
      turnId: "turn-1",
      explanation: "All done",
      steps: [{ step: "Step 1", status: "completed" }],
    });

    act(() => {
      handlers?.onTurnCompleted?.("ws-1", "thread-1", "turn-1");
    });

    expect(result.current.planByThread["thread-1"]).toBeNull();
  });

  it("keeps plans visible on turn completion when steps remain", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onTurnPlanUpdated?.("ws-1", "thread-1", "turn-1", {
        explanation: "Still in progress",
        plan: [{ step: "Step 1", status: "in_progress" }],
      });
    });

    act(() => {
      handlers?.onTurnCompleted?.("ws-1", "thread-1", "turn-1");
    });

    expect(result.current.planByThread["thread-1"]).toEqual({
      turnId: "turn-1",
      explanation: "Still in progress",
      steps: [{ step: "Step 1", status: "inProgress" }],
    });
  });

  it("interrupts immediately even before a turn id is available", async () => {
    const interruptMock = vi.mocked(interruptTurn);
    interruptMock.mockResolvedValue({ result: {} });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-1");
    });

    await act(async () => {
      await result.current.interruptTurn();
    });

    expect(interruptMock).toHaveBeenCalledWith("ws-1", "thread-1", "pending");

    act(() => {
      handlers?.onTurnStarted?.("ws-1", "thread-1", "turn-1");
    });

    await waitFor(() => {
      expect(interruptMock).toHaveBeenCalledWith("ws-1", "thread-1", "turn-1");
    });
    expect(interruptMock).toHaveBeenCalledTimes(2);
  });

  it("keeps queued sends blocked while request user input is pending", async () => {
    vi.mocked(sendUserMessageService)
      .mockResolvedValueOnce({
        result: { turn: { id: "turn-1" } },
      } as Awaited<ReturnType<typeof sendUserMessageService>>)
      .mockResolvedValueOnce({
        result: { turn: { id: "turn-2" } },
      } as Awaited<ReturnType<typeof sendUserMessageService>>);
    const connectWorkspace = vi.fn().mockResolvedValue(undefined);
    const clearActiveImages = vi.fn();

    const { result } = renderHook(() => {
      const threads = useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      });
      const threadId = threads.activeThreadId;
      const status = threadId ? threads.threadStatusById[threadId] : undefined;
      const queued = useQueuedSend({
        activeThreadId: threadId,
        activeTurnId: threadId ? threads.activeTurnIdByThread[threadId] ?? null : null,
        isProcessing: status?.isProcessing ?? false,
        isReviewing: status?.isReviewing ?? false,
        steerEnabled: false,
        followUpMessageBehavior: "queue",
        appsEnabled: true,
        activeWorkspace: workspace,
        connectWorkspace,
        startThreadForWorkspace: threads.startThreadForWorkspace,
        sendUserMessage: threads.sendUserMessage,
        sendUserMessageToThread: threads.sendUserMessageToThread,
        startFork: threads.startFork,
        startReview: threads.startReview,
        startResume: threads.startResume,
        startCompact: threads.startCompact,
        startApps: threads.startApps,
        startMcp: threads.startMcp,
        startFast: threads.startFast,
        startStatus: threads.startStatus,
        clearActiveImages,
      });
      return { threads, queued };
    });

    expect(handlers).not.toBeNull();

    act(() => {
      result.current.threads.setActiveThreadId("thread-1");
    });

    await act(async () => {
      await result.current.threads.sendUserMessage("Start running turn");
    });

    await waitFor(() => {
      expect(result.current.threads.threadStatusById["thread-1"]?.isProcessing).toBe(true);
      expect(result.current.threads.activeTurnIdByThread["thread-1"]).toBe("turn-1");
      expect(sendUserMessageService).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      await result.current.queued.handleSend("Queued during turn");
    });

    expect(result.current.queued.activeQueue).toHaveLength(1);
    expect(sendUserMessageService).toHaveBeenCalledTimes(1);

    act(() => {
      handlers?.onRequestUserInput?.({
        workspace_id: "ws-1",
        request_id: "request-1",
        params: {
          thread_id: "thread-1",
          turn_id: "turn-1",
          item_id: "item-1",
          questions: [],
        },
      });
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.queued.activeQueue).toHaveLength(1);
    expect(sendUserMessageService).toHaveBeenCalledTimes(1);

    act(() => {
      handlers?.onTurnCompleted?.("ws-1", "thread-1", "turn-1");
    });

    await waitFor(() => {
      expect(sendUserMessageService).toHaveBeenCalledTimes(2);
    });
    const queuedCall = vi.mocked(sendUserMessageService).mock.calls[1];
    expect(queuedCall?.[0]).toBe("ws-1");
    expect(queuedCall?.[1]).toBe("thread-1");
    expect(queuedCall?.[2]).toBe("Queued during turn");
  });

  it("keeps active turn id after request user input so interrupt targets the running turn", async () => {
    const interruptMock = vi.mocked(interruptTurn);
    interruptMock.mockResolvedValue({ result: {} });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-1");
      handlers?.onTurnStarted?.("ws-1", "thread-1", "turn-1");
      handlers?.onRequestUserInput?.({
        workspace_id: "ws-1",
        request_id: "request-1",
        params: {
          thread_id: "thread-1",
          turn_id: "turn-1",
          item_id: "item-1",
          questions: [],
        },
      });
    });

    await act(async () => {
      await result.current.interruptTurn();
    });

    expect(interruptMock).toHaveBeenCalledWith("ws-1", "thread-1", "turn-1");
    expect(interruptMock).not.toHaveBeenCalledWith("ws-1", "thread-1", "pending");
  });

  it("uses turn steer after request user input when the turn is still active", async () => {
    vi.mocked(steerTurn).mockResolvedValue({
      result: { turnId: "turn-1" },
    } as Awaited<ReturnType<typeof steerTurn>>);
    vi.mocked(sendUserMessageService).mockResolvedValue({
      result: { turn: { id: "turn-2" } },
    } as Awaited<ReturnType<typeof sendUserMessageService>>);

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        steerEnabled: true,
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-1");
      handlers?.onTurnStarted?.("ws-1", "thread-1", "turn-1");
      handlers?.onRequestUserInput?.({
        workspace_id: "ws-1",
        request_id: "request-1",
        params: {
          thread_id: "thread-1",
          turn_id: "turn-1",
          item_id: "item-1",
          questions: [],
        },
      });
    });

    expect(result.current.threadStatusById["thread-1"]?.isProcessing).toBe(true);
    expect(result.current.activeTurnIdByThread["thread-1"]).toBe("turn-1");

    await act(async () => {
      await result.current.sendUserMessage("Steer after user input");
    });

    expect(steerTurn).toHaveBeenCalledWith(
      "ws-1",
      "thread-1",
      "turn-1",
      "Steer after user input",
      [],
      undefined,
      expect.any(Function),
    );
    expect(sendUserMessageService).not.toHaveBeenCalled();
  });

  it("links detached review thread to its parent", async () => {
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    await waitFor(() => {
      expect(vi.mocked(startReview)).toHaveBeenCalledWith(
        "ws-1",
        "thread-parent",
        expect.any(Object),
        "detached",
      );
    });

    expect(result.current.threadParentById["thread-review-1"]).toBe("thread-parent");
  });

  it("keeps detached collab review threads under the original parent", async () => {
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    expect(result.current.threadParentById["thread-review-1"]).toBe("thread-parent");

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-parent", {
        type: "collabToolCall",
        id: "item-collab-1",
        senderThreadId: "thread-review-1",
        newThreadId: "thread-review-2",
      });
    });

    expect(result.current.threadParentById["thread-review-2"]).toBe("thread-review-1");

    const { result: threadRowsResult } = renderHook(() =>
      useThreadRows(result.current.threadParentById),
    );
    const rows = threadRowsResult.current.getThreadRows(
      [
        { id: "thread-parent", name: "Parent", updatedAt: 3 },
        { id: "thread-review-2", name: "Review Child", updatedAt: 2 },
      ],
      true,
      "ws-1",
      () => null,
    );
    expect(rows.unpinnedRows.map((row) => [row.thread.id, row.depth])).toEqual([
      ["thread-parent", 0],
      ["thread-review-2", 1],
    ]);
  });

  it("classifies live spawned threads from thread source metadata", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-child-live",
        preview: "Child live",
        source: {
          subAgent: {
            thread_spawn: {
              parent_thread_id: "thread-parent-live",
              depth: 1,
            },
          },
        },
      });
    });

    expect(result.current.threadParentById["thread-child-live"]).toBe("thread-parent-live");
    expect(result.current.isSubagentThread("ws-1", "thread-child-live")).toBe(true);
  });

  it("keeps live subagent nickname and role in sidebar summaries from thread started", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-child-live-meta",
        preview: "Review helper",
        agent_nickname: "Atlas",
        agent_role: "reviewer",
        source: {
          subAgent: {
            thread_spawn: {
              parent_thread_id: "thread-parent-live",
              depth: 1,
            },
          },
        },
      });
    });

    expect(
      result.current.threadsByWorkspace["ws-1"]?.find(
        (thread) => thread.id === "thread-child-live-meta",
      ),
    ).toMatchObject({
      id: "thread-child-live-meta",
      isSubagent: true,
      subagentNickname: "Atlas",
      subagentRole: "reviewer",
    });
  });

  it("classifies live spawned threads from top-level parent thread metadata", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-child-live-flat-parent",
        preview: "Child live flat parent",
        parent_thread_id: "thread-parent-live-flat",
      });
    });

    expect(result.current.threadParentById["thread-child-live-flat-parent"]).toBe(
      "thread-parent-live-flat",
    );
    expect(result.current.isSubagentThread("ws-1", "thread-child-live-flat-parent")).toBe(
      true,
    );
  });

  it("classifies live spawned threads from collab tool events", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-parent-live", {
        type: "collabToolCall",
        id: "item-collab-live",
        senderThreadId: "thread-parent-live",
        newThreadId: "thread-child-live-collab",
      });
    });

    expect(result.current.threadParentById["thread-child-live-collab"]).toBe(
      "thread-parent-live",
    );
    expect(result.current.isSubagentThread("ws-1", "thread-child-live-collab")).toBe(true);
  });

  it("classifies live spawned threads from spawn tool payloads with link hints", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-parent-live", {
        type: "mcpToolCall",
        id: "item-spawn-link-hints",
        tool: "spawn_agent",
        sender_thread_id: "thread-parent-live",
        new_thread_id: "thread-child-live-spawn-hint",
      });
    });

    expect(result.current.threadParentById["thread-child-live-spawn-hint"]).toBe(
      "thread-parent-live",
    );
    expect(result.current.isSubagentThread("ws-1", "thread-child-live-spawn-hint")).toBe(
      true,
    );
  });

  it("classifies collab receivers from receiver_agents metadata", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-parent-live", {
        type: "collabToolCall",
        id: "item-collab-receiver-agents",
        sender_thread_id: "thread-parent-live",
        receiver_agents: [
          {
            thread_id: "thread-child-live-agent-ref",
            agent_nickname: "Robie",
            agent_role: "explorer",
          },
        ],
      });
    });

    expect(result.current.threadParentById["thread-child-live-agent-ref"]).toBe(
      "thread-parent-live",
    );
    expect(result.current.isSubagentThread("ws-1", "thread-child-live-agent-ref")).toBe(
      true,
    );
  });

  it("enriches live collab spawn rows as soon as thread started metadata arrives", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-parent-live",
        preview: "Parent thread",
        updatedAt: 1_700_000_000_100,
      });
      result.current.setActiveThreadId("thread-parent-live");
    });

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-parent-live", {
        type: "collabAgentToolCall",
        id: "item-spawn-live",
        tool: "spawn_agent",
        status: "completed",
        sender_thread_id: "thread-parent-live",
        receiver_thread_ids: ["thread-child-live"],
        prompt: "Inspect the failing tests",
        agent_statuses: [
          {
            thread_id: "thread-child-live",
            status: "completed",
          },
        ],
      });
    });

    expect(result.current.activeItems).toContainEqual(
      expect.objectContaining({
        id: "item-spawn-live",
        kind: "tool",
        detail: "From thread-parent-live → thread-child-live",
        output: "Inspect the failing tests\n\nthread-child-live: completed",
      }),
    );

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-child-live",
        preview: "Review helper",
        updatedAt: 1_700_000_000_200,
        agentNickname: "Atlas",
        agentRole: "reviewer",
        source: {
          subAgent: "thread_spawn",
        },
      });
    });

    expect(result.current.threadsByWorkspace["ws-1"]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "thread-child-live",
          isSubagent: true,
          subagentNickname: "Atlas",
          subagentRole: "reviewer",
        }),
      ]),
    );

    expect(result.current.activeItems).toContainEqual(
      expect.objectContaining({
        id: "item-spawn-live",
        kind: "tool",
        detail: "From thread-parent-live → Atlas [reviewer]",
        output: "Inspect the failing tests\n\nAtlas [reviewer]: completed",
        collabReceiver: {
          threadId: "thread-child-live",
          nickname: "Atlas",
          role: "reviewer",
        },
      }),
    );
  });

  it("hydrates live collab spawn rows from thread/read when the event only has ids", async () => {
    vi.mocked(resumeThread).mockResolvedValue({
      result: {
        thread: {
          id: "thread-parent-read",
          preview: "Parent thread",
          updatedAt: 1_700_000_000_100,
          turns: [],
        },
      },
    });
    vi.mocked(readThread).mockResolvedValue({
      result: {
        thread: {
          id: "thread-child-read",
          preview: "Review helper",
          updatedAt: 1_700_000_000_300,
          agentNickname: "Atlas",
          agentRole: "reviewer",
          source: {
            subAgent: {
              thread_spawn: {
                parent_thread_id: "thread-parent-read",
                depth: 1,
              },
            },
          },
        },
      },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-parent-read",
        preview: "Parent thread",
        updatedAt: 1_700_000_000_100,
      });
      result.current.setActiveThreadId("thread-parent-read");
    });

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-parent-read", {
        type: "collabAgentToolCall",
        id: "item-spawn-read",
        tool: "spawn_agent",
        status: "completed",
        sender_thread_id: "thread-parent-read",
        receiver_thread_ids: ["thread-child-read"],
        prompt: "Inspect the failing tests",
        agent_statuses: [
          {
            thread_id: "thread-child-read",
            status: "completed",
          },
        ],
      });
    });

    await waitFor(() => {
      expect(vi.mocked(readThread)).toHaveBeenCalledWith("ws-1", "thread-child-read");
    });

    await waitFor(() => {
      expect(result.current.threadsByWorkspace["ws-1"]).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "thread-child-read",
            isSubagent: true,
            subagentNickname: "Atlas",
            subagentRole: "reviewer",
          }),
        ]),
      );
    });

    expect(result.current.activeItems).toContainEqual(
      expect.objectContaining({
        id: "item-spawn-read",
        kind: "tool",
        detail: "From thread-parent-read → Atlas [reviewer]",
        output: "Inspect the failing tests\n\nAtlas [reviewer]: completed",
        collabReceiver: {
          threadId: "thread-child-read",
          nickname: "Atlas",
          role: "reviewer",
        },
      }),
    );
  });

  it("cascades archive to subagent descendants when parent archived", async () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    act(() => {
      handlers?.onThreadStarted?.("ws-1", { id: "thread-parent", preview: "Parent" });
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-child",
        preview: "Child",
        source: {
          subAgent: {
            thread_spawn: { parent_thread_id: "thread-parent", depth: 1 },
          },
        },
      });
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-grandchild",
        preview: "Grandchild",
        source: {
          subAgent: {
            thread_spawn: { parent_thread_id: "thread-child", depth: 2 },
          },
        },
      });
    });

    expect(result.current.threadParentById["thread-child"]).toBe("thread-parent");
    expect(result.current.threadParentById["thread-grandchild"]).toBe("thread-child");
    expect(result.current.isSubagentThread("ws-1", "thread-child")).toBe(true);
    expect(result.current.isSubagentThread("ws-1", "thread-grandchild")).toBe(true);

    act(() => {
      handlers?.onThreadArchived?.("ws-1", "thread-parent");
    });

    await waitFor(() => {
      expect(vi.mocked(archiveThread)).toHaveBeenCalledWith("ws-1", "thread-child");
      expect(vi.mocked(archiveThread)).toHaveBeenCalledWith(
        "ws-1",
        "thread-grandchild",
      );
    });
    expect(vi.mocked(archiveThread)).not.toHaveBeenCalledWith("ws-1", "thread-parent");
    expect(vi.mocked(archiveThread)).toHaveBeenCalledTimes(2);

    vi.mocked(archiveThread).mockClear();

    act(() => {
      handlers?.onThreadArchived?.("ws-1", "thread-child");
    });

    expect(vi.mocked(archiveThread)).not.toHaveBeenCalled();
  });

  it("does not archive detached review children when parent archived", async () => {
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    await waitFor(() => {
      expect(result.current.threadParentById["thread-review-1"]).toBe("thread-parent");
    });
    expect(result.current.isSubagentThread("ws-1", "thread-review-1")).toBe(false);

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-child",
        preview: "Child",
        source: {
          subAgent: {
            thread_spawn: { parent_thread_id: "thread-parent", depth: 1 },
          },
        },
      });
    });

    vi.mocked(archiveThread).mockClear();

    act(() => {
      handlers?.onThreadArchived?.("ws-1", "thread-parent");
    });

    await waitFor(() => {
      expect(vi.mocked(archiveThread)).toHaveBeenCalledWith("ws-1", "thread-child");
    });
    expect(vi.mocked(archiveThread)).not.toHaveBeenCalledWith("ws-1", "thread-review-1");
  });

  it("archives subagent descendants spawned from detached review threads when parent archived", async () => {
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    await waitFor(() => {
      expect(result.current.threadParentById["thread-review-1"]).toBe("thread-parent");
    });

    act(() => {
      handlers?.onThreadStarted?.("ws-1", {
        id: "thread-review-subagent",
        preview: "Review subagent",
        source: {
          subAgent: {
            thread_spawn: { parent_thread_id: "thread-review-1", depth: 1 },
          },
        },
      });
    });

    expect(result.current.isSubagentThread("ws-1", "thread-review-subagent")).toBe(true);
    expect(result.current.threadParentById["thread-review-subagent"]).toBe("thread-review-1");

    vi.mocked(archiveThread).mockClear();

    act(() => {
      handlers?.onThreadArchived?.("ws-1", "thread-parent");
    });

    await waitFor(() => {
      expect(vi.mocked(archiveThread)).toHaveBeenCalledWith(
        "ws-1",
        "thread-review-subagent",
      );
    });
    expect(vi.mocked(archiveThread)).not.toHaveBeenCalledWith("ws-1", "thread-review-1");
  });

  it("keeps parent unlocked and pings parent when detached child exits", async () => {
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    expect(result.current.threadStatusById["thread-parent"]?.isReviewing).toBe(false);
    expect(result.current.threadStatusById["thread-parent"]?.isProcessing).toBe(false);
    expect(
      result.current.activeItems.some(
        (item) =>
          item.kind === "message" &&
          item.role === "assistant" &&
          item.text.includes("Detached review started.") &&
          item.text.includes("[Open review thread](/thread/thread-review-1)"),
      ),
    ).toBe(true);

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-review-1", {
        type: "exitedReviewMode",
        id: "review-exit-1",
      });
    });

    expect(result.current.threadStatusById["thread-parent"]?.isReviewing).toBe(false);
    expect(result.current.threadStatusById["thread-parent"]?.isProcessing).toBe(false);
    expect(
      result.current.activeItems.some(
        (item) =>
          item.kind === "message" &&
          item.role === "assistant" &&
          item.text.includes("Detached review completed.") &&
          item.text.includes("[Open review thread](/thread/thread-review-1)"),
      ),
    ).toBe(true);
  });

  it("preserves parent turn state when detached child exits", async () => {
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    act(() => {
      handlers?.onTurnStarted?.("ws-1", "thread-parent", "turn-parent-1");
    });

    expect(result.current.threadStatusById["thread-parent"]?.isProcessing).toBe(true);
    expect(result.current.activeTurnIdByThread["thread-parent"]).toBe("turn-parent-1");

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-review-1", {
        type: "exitedReviewMode",
        id: "review-exit-1",
      });
    });

    expect(result.current.threadStatusById["thread-parent"]?.isProcessing).toBe(true);
    expect(result.current.activeTurnIdByThread["thread-parent"]).toBe("turn-parent-1");
    expect(
      result.current.activeItems.some(
        (item) =>
          item.kind === "message" &&
          item.role === "assistant" &&
          item.text.includes("Detached review completed.") &&
          item.text.includes("[Open review thread](/thread/thread-review-1)"),
      ),
    ).toBe(true);
  });

  it("does not stack detached completion messages when exit is emitted multiple times", async () => {
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-review-1", {
        type: "exitedReviewMode",
        id: "review-exit-1",
      });
      handlers?.onItemCompleted?.("ws-1", "thread-review-1", {
        type: "exitedReviewMode",
        id: "review-exit-1",
      });
    });

    const notices = result.current.activeItems.filter(
      (item) =>
        item.kind === "message" &&
        item.role === "assistant" &&
        item.text.includes("Detached review completed.") &&
        item.text.includes("[Open review thread](/thread/thread-review-1)"),
    );
    expect(notices).toHaveLength(1);
  });

  it("does not post detached completion notice for generic linked child reviews", () => {
    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-parent", {
        type: "collabToolCall",
        id: "item-collab-link-1",
        senderThreadId: "thread-parent",
        newThreadId: "thread-linked-1",
      });
    });

    act(() => {
      handlers?.onItemCompleted?.("ws-1", "thread-linked-1", {
        type: "exitedReviewMode",
        id: "review-exit-linked-1",
      });
    });

    expect(
      result.current.activeItems.some(
        (item) =>
          item.kind === "message" &&
          item.role === "assistant" &&
          item.text.includes("[Open review thread](/thread/thread-linked-1)"),
      ),
    ).toBe(false);
  });

  it("restores detached review parent links after relaunch", async () => {
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-review-1" },
    });
    vi.mocked(listThreads).mockResolvedValue({
      result: {
        data: [
          {
            id: "thread-parent",
            preview: "Parent",
            updated_at: 10,
            cwd: workspace.path,
          },
          {
            id: "thread-review-1",
            preview: "Detached review",
            updated_at: 9,
            cwd: workspace.path,
          },
        ],
        nextCursor: null,
      },
    });

    const first = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "detached",
      }),
    );

    act(() => {
      first.result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await first.result.current.startReview("/review check this");
    });

    expect(first.result.current.threadParentById["thread-review-1"]).toBe("thread-parent");
    expect(localStorage.getItem(STORAGE_KEY_DETACHED_REVIEW_LINKS)).toContain(
      "thread-review-1",
    );

    first.unmount();

    const second = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    await act(async () => {
      await second.result.current.listThreadsForWorkspace(workspace);
    });

    await waitFor(() => {
      expect(second.result.current.threadParentById["thread-review-1"]).toBe(
        "thread-parent",
      );
    });
  });

  it("does not create a parent link for inline reviews", async () => {
    vi.mocked(startReview).mockResolvedValue({
      result: { reviewThreadId: "thread-parent" },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
        reviewDeliveryMode: "inline",
      }),
    );

    act(() => {
      result.current.setActiveThreadId("thread-parent");
    });

    await act(async () => {
      await result.current.startReview("/review check this");
    });

    await waitFor(() => {
      expect(vi.mocked(startReview)).toHaveBeenCalledWith(
        "ws-1",
        "thread-parent",
        expect.any(Object),
        "inline",
      );
    });

    expect(result.current.threadParentById["thread-parent"]).toBeUndefined();
    expect(localStorage.getItem(STORAGE_KEY_DETACHED_REVIEW_LINKS)).toBeNull();
  });

  it("orders thread lists, applies custom names, and keeps pin ordering stable", async () => {
    const listThreadsMock = vi.mocked(listThreads);
    listThreadsMock.mockResolvedValue({
      result: {
        data: [
          {
            id: "thread-a",
            preview: "Alpha",
            updated_at: 1000,
            cwd: workspace.path,
          },
          {
            id: "thread-b",
            preview: "Beta",
            updated_at: 3000,
            cwd: workspace.path,
          },
          {
            id: "thread-c",
            preview: "Gamma",
            updated_at: 2000,
            cwd: workspace.path,
          },
        ],
        nextCursor: null,
      },
    });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    const { result: threadRowsResult } = renderHook(() =>
      useThreadRows(result.current.threadParentById),
    );

    await act(async () => {
      await result.current.listThreadsForWorkspace(workspace);
    });

    const initialOrder =
      result.current.threadsByWorkspace["ws-1"]?.map((thread) => thread.id) ?? [];
    expect(initialOrder).toEqual(["thread-b", "thread-c", "thread-a"]);

    act(() => {
      result.current.renameThread("ws-1", "thread-b", "Custom Beta");
    });
    expect(vi.mocked(setThreadName)).toHaveBeenCalledWith(
      "ws-1",
      "thread-b",
      "Custom Beta",
    );

    await act(async () => {
      await result.current.listThreadsForWorkspace(workspace);
    });

    const renamed = result.current.threadsByWorkspace["ws-1"]?.find(
      (thread) => thread.id === "thread-b",
    );
    expect(renamed?.name).toBe("Custom Beta");

    now = 5000;
    act(() => {
      result.current.pinThread("ws-1", "thread-c");
    });
    now = 6000;
    act(() => {
      result.current.pinThread("ws-1", "thread-a");
    });

    const { pinnedRows, unpinnedRows } = threadRowsResult.current.getThreadRows(
      result.current.threadsByWorkspace["ws-1"] ?? [],
      true,
      "ws-1",
      result.current.getPinTimestamp,
    );

    expect(pinnedRows.map((row) => row.thread.id)).toEqual([
      "thread-c",
      "thread-a",
    ]);
    expect(unpinnedRows.map((row) => row.thread.id)).toEqual(["thread-b"]);
  });

  it("keeps parent rows anchored when refresh only returns subagent children", async () => {
    vi.mocked(listThreads)
      .mockResolvedValueOnce({
        result: {
          data: [
            {
              id: "thread-parent-anchor",
              preview: "Parent",
              updated_at: 2000,
              cwd: workspace.path,
            },
            {
              id: "thread-child-anchor",
              preview: "Child",
              updated_at: 3000,
              cwd: workspace.path,
              source: {
                subAgent: {
                  thread_spawn: {
                    parent_thread_id: "thread-parent-anchor",
                    depth: 1,
                  },
                },
              },
            },
          ],
          nextCursor: null,
        },
      })
      .mockResolvedValueOnce({
        result: {
          data: [
            {
              id: "thread-child-anchor",
              preview: "Child",
              updated_at: 3500,
              cwd: workspace.path,
              source: {
                subAgent: {
                  thread_spawn: {
                    parent_thread_id: "thread-parent-anchor",
                    depth: 1,
                  },
                },
              },
            },
          ],
          nextCursor: null,
        },
      });

    const { result } = renderHook(() =>
      useThreads({
        activeWorkspace: workspace,
        onWorkspaceConnected: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.listThreadsForWorkspace(workspace);
    });

    await waitFor(() => {
      expect(result.current.threadParentById["thread-child-anchor"]).toBe(
        "thread-parent-anchor",
      );
    });

    await act(async () => {
      await result.current.listThreadsForWorkspace(workspace);
    });

    expect(vi.mocked(listThreads)).toHaveBeenCalledTimes(2);
    expect(result.current.threadsByWorkspace["ws-1"]?.map((thread) => thread.id)).toEqual(
      ["thread-child-anchor", "thread-parent-anchor"],
    );

    const { result: threadRowsResult } = renderHook(() =>
      useThreadRows(result.current.threadParentById),
    );
    const rows = threadRowsResult.current.getThreadRows(
      result.current.threadsByWorkspace["ws-1"] ?? [],
      true,
      "ws-1",
      () => null,
    );
    expect(rows.unpinnedRows.map((row) => [row.thread.id, row.depth])).toEqual([
      ["thread-parent-anchor", 0],
      ["thread-child-anchor", 1],
    ]);
  });
});
