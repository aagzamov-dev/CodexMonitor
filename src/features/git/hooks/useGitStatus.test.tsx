// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceInfo } from "../../../types";
import { getGitStatus } from "../../../services/tauri";
import { useGitStatus } from "./useGitStatus";

vi.mock("../../../services/tauri", () => ({
  getGitStatus: vi.fn(),
}));

const workspace: WorkspaceInfo = {
  id: "workspace-1",
  name: "CodexMonitor",
  path: "/tmp/codex",
  connected: true,
  settings: { sidebarCollapsed: false },
};

const secondaryWorkspace: WorkspaceInfo = {
  id: "workspace-2",
  name: "CodexMonitor Secondary",
  path: "/tmp/codex-secondary",
  connected: true,
  settings: { sidebarCollapsed: false },
};

const makeStatus = (branchName: string, additions = 0, deletions = 0) => ({
  branchName,
  files: [],
  stagedFiles: [],
  unstagedFiles: [],
  totalAdditions: additions,
  totalDeletions: deletions,
});

describe("useGitStatus", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
  });

  it("reuses unchanged results but updates file-level counts even when totals match", async () => {
    const status = (first: number) => ({
      ...makeStatus("main", 3),
      unstagedFiles: [first, 3 - first].map((additions, i) =>
        ({ path: String(i), status: "?", additions, deletions: 0 })),
    });
    vi.mocked(getGitStatus).mockResolvedValueOnce(status(1))
      .mockResolvedValueOnce(status(1)).mockResolvedValueOnce(status(2));
    const { result, unmount } = renderHook(() => useGitStatus(workspace));
    await act(async () => { await Promise.resolve(); });
    const original = result.current.status;
    await act(async () => { await result.current.refresh(); });
    expect(result.current.status).toBe(original);
    await act(async () => { await result.current.refresh(); });
    expect(result.current.status.unstagedFiles[0].additions).toBe(2);
    unmount();
  });

  it("loads a branch once for a collapsed panel without polling", async () => {
    vi.mocked(getGitStatus).mockResolvedValue(makeStatus("topic", 1));
    const { result, unmount } = renderHook(() => useGitStatus(workspace, "once"));
    await act(async () => {});
    expect(result.current.status.branchName).toBe("topic");
    await act(async () => { vi.advanceTimersByTime(30000); });
    expect(getGitStatus).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("retries detection for a visible log and stops after confirming the repository", async () => {
    vi.mocked(getGitStatus).mockRejectedValueOnce(new Error("offline")).mockResolvedValue(makeStatus("main"));
    const { result, unmount } = renderHook(() => useGitStatus(workspace, "verify"));
    await act(async () => {});
    expect(result.current.status.error).toBe("offline");
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(result.current.status.isRepository).toBe(true);
    await act(async () => { vi.advanceTimersByTime(30000); });
    expect(getGitStatus).toHaveBeenCalledTimes(2);
    unmount();
  });

  it("polls on interval and updates status", async () => {
    const getGitStatusMock = vi.mocked(getGitStatus);
    getGitStatusMock
      .mockResolvedValueOnce(makeStatus("main", 2, 1))
      .mockResolvedValueOnce(makeStatus("next", 3, 4));

    const { result, unmount } = renderHook(
      ({ active }: { active: WorkspaceInfo | null }) => useGitStatus(active),
      { initialProps: { active: workspace } },
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(getGitStatusMock).toHaveBeenCalledTimes(1);
    expect(result.current.status.branchName).toBe("main");
    expect(result.current.status.totalAdditions).toBe(2);

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(getGitStatusMock).toHaveBeenCalledTimes(2);
    expect(result.current.status.branchName).toBe("next");
    expect(result.current.status.totalDeletions).toBe(4);

    unmount();
  });

  it("lets a slow status request finish before polling again", async () => {
    const getGitStatusMock = vi.mocked(getGitStatus);
    let resolveStatus!: (status: ReturnType<typeof makeStatus>) => void;
    const pendingStatus = new Promise<ReturnType<typeof makeStatus>>((resolve) => {
      resolveStatus = resolve;
    });
    getGitStatusMock
      .mockReturnValueOnce(pendingStatus)
      .mockResolvedValue(makeStatus("next", 3, 4));

    const { result } = renderHook(() => useGitStatus(workspace));

    await act(async () => {
      vi.advanceTimersByTime(6000);
    });

    expect(getGitStatusMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveStatus(makeStatus("slow", 2, 1));
    });

    expect(result.current.status.branchName).toBe("slow");

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });

    expect(getGitStatusMock).toHaveBeenCalledTimes(2);
    expect(result.current.status.branchName).toBe("next");
  });

  it.each(["success", "error"])("ignores a superseded poll %s while the follow-up is pending", async (outcome) => {
    let rejectPoll!: (error: Error) => void;
    let resolveManual!: (status: ReturnType<typeof makeStatus>) => void;
    let resolvePoll!: (status: ReturnType<typeof makeStatus>) => void;
    const pendingPoll = new Promise<ReturnType<typeof makeStatus>>((resolve, reject) => {
      rejectPoll = reject;
      resolvePoll = resolve;
    });
    vi.mocked(getGitStatus)
      .mockResolvedValueOnce(makeStatus("cached"))
      .mockReturnValueOnce(pendingPoll)
      .mockReturnValueOnce(new Promise((resolve) => { resolveManual = resolve; }));

    const { result } = renderHook(() => useGitStatus(workspace));
    await act(async () => {});
    const cached = result.current.status;
    await act(async () => { vi.advanceTimersByTime(3000); });

    let first: ReturnType<typeof result.current.refresh>;
    let second: ReturnType<typeof result.current.refresh>;
    act(() => {
      first = result.current.refresh();
      second = result.current.refresh();
    });
    expect(getGitStatus).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe(cached);

    await act(async () => {
      if (outcome === "error") rejectPoll(new Error("not a git repository"));
      else resolvePoll(makeStatus("older"));
    });
    expect(getGitStatus).toHaveBeenCalledTimes(3);
    expect(result.current.status).toBe(cached);
    await act(async () => {
      resolveManual(makeStatus("manual", 5, 6));
      await Promise.all([first, second]);
    });
    expect(getGitStatus).toHaveBeenCalledTimes(3);
    expect(result.current.status.branchName).toBe("manual");
  });

  it("backs off unchanged status and returns to the initial cadence after a change", async () => {
    vi.mocked(getGitStatus)
      .mockResolvedValueOnce(makeStatus("main"))
      .mockResolvedValueOnce(makeStatus("main"))
      .mockResolvedValue(makeStatus("next"));

    const { result } = renderHook(() => useGitStatus(workspace));
    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(getGitStatus).toHaveBeenCalledTimes(2);
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(getGitStatus).toHaveBeenCalledTimes(2);
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(result.current.status.branchName).toBe("next");
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(getGitStatus).toHaveBeenCalledTimes(4);
  });

  it("refreshes on workspace changes and ignores stale results", async () => {
    const getGitStatusMock = vi.mocked(getGitStatus);
    let resolveFirst: (value: ReturnType<typeof makeStatus>) => void;
    let resolveSecond: (value: ReturnType<typeof makeStatus>) => void;
    const firstPromise = new Promise<ReturnType<typeof makeStatus>>(
      (resolve) => {
        resolveFirst = resolve;
      },
    );
    const secondPromise = new Promise<ReturnType<typeof makeStatus>>(
      (resolve) => {
        resolveSecond = resolve;
      },
    );
    getGitStatusMock
      .mockReturnValueOnce(firstPromise)
      .mockReturnValueOnce(secondPromise);

    const { result, rerender, unmount } = renderHook(
      ({ active }: { active: WorkspaceInfo | null }) => useGitStatus(active),
      { initialProps: { active: workspace } },
    );

    await act(async () => {
      await Promise.resolve();
    });

    rerender({ active: secondaryWorkspace });

    await act(async () => {
      await Promise.resolve();
    });

    expect(getGitStatusMock).toHaveBeenCalledWith("workspace-1");
    expect(getGitStatusMock).toHaveBeenCalledWith("workspace-2");

    await act(async () => {
      resolveSecond(makeStatus("secondary", 4, 0));
      await Promise.resolve();
    });

    expect(result.current.status.branchName).toBe("secondary");

    await act(async () => {
      resolveFirst(makeStatus("primary", 1, 1));
      await Promise.resolve();
    });

    expect(result.current.status.branchName).toBe("secondary");

    unmount();
  });

  it("ignores a refresh captured before switching workspaces", async () => {
    const getGitStatusMock = vi.mocked(getGitStatus);
    let resolveStatus!: (status: ReturnType<typeof makeStatus>) => void;
    const pendingStatus = new Promise<ReturnType<typeof makeStatus>>((resolve) => {
      resolveStatus = resolve;
    });
    getGitStatusMock
      .mockResolvedValueOnce(makeStatus("primary"))
      .mockReturnValueOnce(pendingStatus)
      .mockResolvedValue(makeStatus("updated"));

    const { result, rerender } = renderHook(
      ({ active }) => useGitStatus(active),
      { initialProps: { active: workspace } },
    );
    const refreshPrimary = result.current.refresh;

    rerender({ active: secondaryWorkspace });
    await act(async () => {
      await refreshPrimary();
      resolveStatus(makeStatus("secondary"));
    });

    expect(result.current.status.branchName).toBe("secondary");

    await act(async () => {
      vi.advanceTimersByTime(3000);
    });

    expect(getGitStatusMock.mock.calls).toEqual([
      [workspace.id],
      [secondaryWorkspace.id],
      [secondaryWorkspace.id],
    ]);
    expect(result.current.status.branchName).toBe("updated");
  });

  it("checks missing repositories slowly and resumes polling after external initialization", async () => {
    vi.mocked(getGitStatus)
      .mockRejectedValueOnce(new Error("not a git repository"))
      .mockResolvedValue(makeStatus("main"));
    const { result, unmount } = renderHook(() => useGitStatus(workspace));
    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(29000); });
    expect(getGitStatus).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(result.current.status.branchName).toBe("main");
    await act(async () => { vi.advanceTimersByTime(3000); });
    expect(getGitStatus).toHaveBeenCalledTimes(3);
    unmount();
  });

  it("drops cached changes when a project stops being a Git repository", async () => {
    const missing = "could not find repository at '/tmp/project'; class=Repository (6); code=NotFound (-3)";
    vi.mocked(getGitStatus)
      .mockResolvedValueOnce({ ...makeStatus("main"), stagedFiles: [
        { path: "file.ts", status: "M", additions: 1, deletions: 0 },
      ] })
      .mockRejectedValueOnce(new Error(missing));
    const { result, unmount } = renderHook(() => useGitStatus(workspace));
    await act(async () => { await Promise.resolve(); });
    expect(result.current.status.stagedFiles).toHaveLength(1);
    await act(async () => { await result.current.refresh(); });
    expect(result.current.status).toMatchObject({ stagedFiles: [], branchName: "", error: missing });
    unmount();
  });

  it("keeps cached branch on error", async () => {
    const getGitStatusMock = vi.mocked(getGitStatus);
    getGitStatusMock
      .mockResolvedValueOnce(makeStatus("main", 1, 0))
      .mockRejectedValueOnce(new Error("boom"));

    const { result, unmount } = renderHook(
      ({ active }: { active: WorkspaceInfo | null }) => useGitStatus(active),
      { initialProps: { active: workspace } },
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.status.branchName).toBe("main");

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.status.branchName).toBe("main");
    expect(result.current.status.error).toBe("boom");

    unmount();
  });
});

it("pauses polling and restores only the matching repository on switch", async () => {
  const data = { ...makeStatus("topic", 1), diffVersion: "one" };
  vi.mocked(getGitStatus).mockReset().mockResolvedValue(data);
  const { result, rerender, unmount } = renderHook(
    ({ current, enabled }) => useGitStatus(current, enabled),
    { initialProps: { current: workspace, enabled: true } },
  );
  await act(async () => {});
  const first = result.current.status;
  rerender({ current: secondaryWorkspace, enabled: false });
  await act(async () => {});
  expect(getGitStatus).toHaveBeenCalledTimes(1);
  rerender({ current: workspace, enabled: false });
  expect(result.current.status).toBe(first);
  rerender({ current: { ...workspace, settings: { ...workspace.settings, gitRoot: "nested" } }, enabled: false });
  expect(result.current.status.branchName).toBe("");
  vi.mocked(getGitStatus).mockResolvedValue({ ...data, diffVersion: "two" });
  rerender({ current: workspace, enabled: true });
  await act(async () => {});
  expect(result.current.status.diffVersion).toBe("two");
  unmount();
});

it("shows all twelve cached checkouts immediately but verifies each before enabling writes",async()=>{
  vi.mocked(getGitStatus).mockImplementation(async id=>makeStatus("branch-"+id));
  const {result,rerender,unmount}=renderHook((id:string)=>useGitStatus({...workspace,id}),{initialProps:"0"});
  await act(async()=>{});
  for(let i=1;i<12;i++) {
    rerender(String(i));
    await act(async()=>{});
  }
  rerender("0");
  expect(result.current.status.branchName).toBe("branch-0");
  expect(result.current.verified).toBe(false);
  await act(async()=>{});
  expect(result.current.verified).toBe(true);
  unmount();
});
