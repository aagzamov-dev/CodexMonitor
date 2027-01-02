// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceInfo } from "../../../types";
import { useState } from "react";
import { useGitPanelController as useController } from "./useGitPanelController";

function useGitPanelController(options: Parameters<typeof useController>[0]) {
  const [filePanelMode,setFilePanelMode] = useState<"git"|"files"|"prompts">("git");
  return {...useController({...options,filePanelMode}),setFilePanelMode};
}

const pairedWindow = vi.hoisted(() => ({ active: false }));
vi.mock("@services/pairedHost", () => ({
  get pairedHost() { return pairedWindow.active ? { environmentId: "office" } : undefined; },
}));

const useGitDiffsMock = vi.fn();
const useGitStatusMock = vi.fn();
const useGitLogMock = vi.fn();
const useGitCommitDiffsMock = vi.fn();

vi.mock("../../git/hooks/useGitDiffs", () => ({
  useGitDiffs: (...args: unknown[]) => useGitDiffsMock(...args),
}));

vi.mock("../../git/hooks/useGitStatus", () => ({
  useGitStatus: (...args: unknown[]) => useGitStatusMock(...args),
}));

vi.mock("../../git/hooks/useGitLog", () => ({
  useGitLog: (...args: unknown[]) => useGitLogMock(...args),
}));

vi.mock("../../git/hooks/useGitCommitDiffs", () => ({
  useGitCommitDiffs: (...args: unknown[]) => useGitCommitDiffsMock(...args),
}));

const workspace: WorkspaceInfo = {
  id: "workspace-1",
  name: "CodexMonitor",
  path: "/tmp/codex-monitor",
  connected: true,
  settings: { sidebarCollapsed: false },
};

function makeProps(overrides?: Partial<Parameters<typeof useGitPanelController>[0]>) {
  return {
    activeWorkspace: workspace,
    activeItems: [],
    gitDiffPreloadEnabled: false,
    gitDiffIgnoreWhitespaceChanges: false,
    splitChatDiffView: false,
    isCompact: false,
    isTablet: false,
    activeTab: "codex" as const,
    tabletTab: "codex" as const,
    setActiveTab: vi.fn(),
    prDiffs: [],
    prDiffsLoading: false,
    prDiffsError: null,
    ...overrides,
  };
}

function getLastEnabledArg() {
  const { calls } = useGitDiffsMock.mock;
  if (calls.length === 0) {
    return undefined;
  }
  return calls[calls.length - 1]?.[2];
}

beforeEach(() => {
  useGitStatusMock.mockReturnValue({
    status: {
      isRepository: true,
      branchName: "main",
      files: [],
      stagedFiles: [],
      unstagedFiles: [],
      totalAdditions: 0,
      totalDeletions: 0,
    },
    refresh: vi.fn(),
  });
  useGitDiffsMock.mockReturnValue({
    diffs: [],
    isLoading: false,
    error: null,
    refresh: vi.fn(),
  });
  useGitLogMock.mockReturnValue({
    entries: [],
    total: 0,
    ahead: 0,
    behind: 0,
    aheadEntries: [],
    behindEntries: [],
    upstream: null,
    isLoading: false,
    error: null,
    refresh: vi.fn(),
  });
  useGitCommitDiffsMock.mockReturnValue({
    diffs: [],
    isLoading: false,
    error: null,
  });
  useGitDiffsMock.mockClear();
});

describe("useGitPanelController preload behavior", () => {
  it("does not preload diffs when disabled and panel is hidden", () => {
    const { result } = renderHook(() => useGitPanelController(makeProps()));

    const initialEnabled = getLastEnabledArg();
    expect(initialEnabled).toBe(false);

    act(() => {
      result.current.setGitPanelMode("issues");
    });

    const lastEnabled = getLastEnabledArg();
    expect(lastEnabled).toBe(false);
  });

  it("does not load diffs when the panel becomes visible if preload is disabled", () => {
    const { result } = renderHook(() => useGitPanelController(makeProps()));

    act(() => {
      result.current.setGitPanelMode("issues");
    });

    const hiddenEnabled = getLastEnabledArg();
    expect(hiddenEnabled).toBe(false);

    act(() => {
      result.current.setGitPanelMode("diff");
    });

    const visibleEnabled = getLastEnabledArg();
    expect(visibleEnabled).toBe(false);
  });

  it("loads diffs after selecting a file when preload is disabled", () => {
    const { result } = renderHook(() => useGitPanelController(makeProps()));

    const hiddenEnabled = getLastEnabledArg();
    expect(hiddenEnabled).toBe(false);

    act(() => {
      result.current.handleSelectDiff("src/main.ts");
    });

    const selectedEnabled = getLastEnabledArg();
    expect(selectedEnabled).toBe(true);
  });

  it("loads local diffs when split view is enabled and preload is disabled", () => {
    renderHook(() =>
      useGitPanelController(
        makeProps({
          splitChatDiffView: true,
        }),
      ),
    );

    const enabled = getLastEnabledArg();
    expect(enabled).toBe(true);
  });

  it("derives per-file diffs from active thread fileChange items", () => {
    const { result } = renderHook(() =>
      useGitPanelController(
        makeProps({
          activeItems: [
            {
              id: "change-1",
              kind: "tool",
              toolType: "fileChange",
              title: "File changes",
              detail: "",
              changes: [
                {
                  path: "src/main.ts",
                  kind: "modify",
                  diff: "diff --git a/src/main.ts b/src/main.ts",
                },
              ],
            },
          ],
        }),
      ),
    );

    act(() => {
      result.current.handleGitPanelModeChange("perFile");
    });

    expect(result.current.diffSource).toBe("perFile");
    expect(result.current.perFileDiffGroups).toHaveLength(1);
    expect(result.current.perFileDiffGroups[0]?.path).toBe("src/main.ts");
    expect(result.current.perFileDiffGroups[0]?.edits[0]?.label).toBe("Edit 1");
    expect(result.current.activeDiffs[0]?.path).toBe(
      "src/main.ts@@item-change-1@@change-0",
    );
  });

  it("opens per-file diff selection in center diff mode", () => {
    const { result } = renderHook(() =>
      useGitPanelController(
        makeProps({
          activeItems: [
            {
              id: "change-1",
              kind: "tool",
              toolType: "fileChange",
              title: "File changes",
              detail: "",
              changes: [
                {
                  path: "src/main.ts",
                  kind: "modify",
                  diff: "diff --git a/src/main.ts b/src/main.ts",
                },
              ],
            },
          ],
        }),
      ),
    );

    act(() => {
      result.current.handleSelectPerFileDiff(
        "src/main.ts@@item-change-1@@change-0",
      );
    });

    expect(result.current.centerMode).toBe("diff");
    expect(result.current.gitPanelMode).toBe("perFile");
    expect(result.current.diffSource).toBe("perFile");
    expect(result.current.selectedDiffPath).toBe(
      "src/main.ts@@item-change-1@@change-0",
    );
  });
});

it("keeps a paired diff visible when the selected path disappears after switching projects", () => {
  const other = { path: "other.txt", status: "?", additions: 1, deletions: 0 };
  const status = { isRepository: true, files: [other], stagedFiles: [], unstagedFiles: [other] };
  useGitStatusMock.mockReturnValue({ status, refresh: vi.fn() });
  pairedWindow.active = true;
  try {
    const { result } = renderHook(() => useGitPanelController(makeProps()));
    act(() => result.current.handleSelectDiff("previous.txt", "staged"));
    expect(useGitDiffsMock).toHaveBeenLastCalledWith(workspace, [other], true, false, "other.txt", "new", undefined);
  } finally {
    pairedWindow.active = false;
  }
});

it("pauses background work for hidden panels and keeps a visible patch live", () => {
  const { result, rerender, unmount } = renderHook(
    (props) => useGitPanelController(props),
    { initialProps: makeProps({ rightPanelCollapsed: true, gitDiffPreloadEnabled: true }) },
  );
  expect(useGitStatusMock).toHaveBeenLastCalledWith(workspace, "once");
  expect(useGitLogMock).toHaveBeenLastCalledWith(workspace, false);
  expect(getLastEnabledArg()).toBe(false);
  act(() => result.current.handleSelectDiff("file"));
  expect(useGitStatusMock).toHaveBeenLastCalledWith(workspace, true);
  rerender(makeProps({ isWindowFocused: false }));
  expect(useGitStatusMock).toHaveBeenLastCalledWith(workspace, false);
  expect(getLastEnabledArg()).toBe(false);
  unmount();
});

it("cancels queued status requests on blur and only refreshes visible file badges", () => {
  vi.useFakeTimers();
  const { result, rerender, unmount } = renderHook(
    (props) => useGitPanelController(props),
    { initialProps: makeProps() },
  );
  try {
    const refresh = result.current.refreshGitStatus;
    act(() => result.current.queueGitStatusRefresh());
    rerender(makeProps({ isWindowFocused: false }));
    act(() => {
      result.current.queueGitStatusRefresh();
      vi.advanceTimersByTime(1000);
    });
    expect(refresh).not.toHaveBeenCalled();

    rerender(makeProps({ isCompact: true, activeTab: "git", gitDiffPreloadEnabled: true }));
    act(() => result.current.setFilePanelMode("files"));
    expect(useGitStatusMock).toHaveBeenLastCalledWith(workspace, true);
    expect(useGitLogMock).toHaveBeenLastCalledWith(workspace, false);
    expect(getLastEnabledArg()).toBe(false);
    act(() => result.current.setFilePanelMode("prompts"));
    expect(useGitStatusMock).toHaveBeenLastCalledWith(workspace, false);
    act(() => result.current.setFilePanelMode("git"));
    act(() => {
      result.current.queueGitStatusRefresh();
      result.current.queueGitStatusRefresh();
      vi.advanceTimersByTime(1000);
    });
    expect(refresh).toHaveBeenCalledTimes(1);
  } finally {
    unmount();
    vi.useRealTimers();
  }
});

it.each([false, true])("loads the compact chat branch once with tablet=%s", (isTablet) => {
  const props = makeProps({ isCompact: true, isTablet, activeTab: isTablet ? "home" : "codex" });
  const { rerender, unmount } = renderHook(
    (options) => useGitPanelController(options),
    { initialProps: props },
  );
  expect(useGitStatusMock).toHaveBeenLastCalledWith(workspace, "once");
  expect(useGitLogMock).toHaveBeenLastCalledWith(workspace, false);
  rerender({ ...props, isWindowFocused: false });
  expect(useGitStatusMock).toHaveBeenLastCalledWith(workspace, false);
  unmount();
});

it("loads a selected chat repository once when panel interaction precedes window focus", () => {
  const selected = { ...workspace, id: 'monitor-git:["project","/repo"]' };
  const props = makeProps({ activeWorkspace: selected, isWindowFocused: false });
  const { rerender, unmount } = renderHook(
    options => useGitPanelController(options), { initialProps: props },
  );
  expect(useGitStatusMock).toHaveBeenLastCalledWith(selected, "once");
  expect(useGitLogMock).toHaveBeenLastCalledWith(selected, false);
  rerender({ ...props, rightPanelCollapsed: true });
  expect(useGitStatusMock).toHaveBeenLastCalledWith(selected, false);
  unmount();
});

it("does not poll history or preload patches for a non-repository folder", () => {
  useGitStatusMock.mockReturnValue({
    status: { isRepository: false, files: [], stagedFiles: [], unstagedFiles: [] },
    refresh: vi.fn(),
  });
  renderHook(() => useGitPanelController(makeProps({ gitDiffPreloadEnabled: true })));
  expect(useGitLogMock).toHaveBeenLastCalledWith(null, false);
  expect(getLastEnabledArg()).toBe(false);
});

it("surfaces a failed status check in Git Log and loads history after recovery", () => {
  const status = { files: [], stagedFiles: [], unstagedFiles: [], isRepository: false, error: "offline" };
  useGitStatusMock.mockReturnValue({ status, refresh: vi.fn() });
  const { result, rerender } = renderHook(() => useGitPanelController(makeProps()));
  act(() => result.current.setGitPanelMode("log"));
  expect(result.current.gitLogError).toBe("offline");
  expect(useGitStatusMock).toHaveBeenLastCalledWith(workspace, "verify");
  useGitStatusMock.mockReturnValue({ status: { ...status, isRepository: true, error: null }, refresh: vi.fn() });
  rerender();
  expect(useGitLogMock).toHaveBeenLastCalledWith(workspace, true);
  expect(result.current.gitLogError).toBeNull();
});

it("pauses background status polling and speculative diffs during active chat work", () => {
  const {rerender} = renderHook((busy: boolean) =>
    useGitPanelController(makeProps({ chatBusy: busy, gitDiffPreloadEnabled: true })),
    {initialProps:true});
  expect(useGitStatusMock).toHaveBeenLastCalledWith(workspace, "once");
  expect(getLastEnabledArg()).toBe(false);
  rerender(false);
  expect(useGitStatusMock).toHaveBeenLastCalledWith(workspace, true);
  expect(getLastEnabledArg()).toBe(true);
});
