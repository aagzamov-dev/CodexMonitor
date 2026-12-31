// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { openGitRemoteBranch, getGitRemote, getGitStatus, listGitBranches } from "@/services/tauri";
import { useMainAppGitState } from "./useMainAppGitState";

vi.mock("../../layout/hooks/useWindowFocusState", () => ({ useWindowFocusState: () => true }));
vi.mock("@/services/tauri", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/services/tauri")>(),
  openGitRemoteBranch: vi.fn(),
  getGitStatus: vi.fn(),
  getGitRemote: vi.fn(),
  listGitBranches: vi.fn(),
}));

it("waits for repository status before loading branches and remote across root changes and retries", async () => {
  const status = {
    branchName: "", files: [], stagedFiles: [], unstagedFiles: [],
    totalAdditions: 0, totalDeletions: 0,
  };
  vi.mocked(getGitStatus).mockResolvedValueOnce(status)
    .mockRejectedValueOnce(new Error("not a git repository"))
    .mockResolvedValueOnce(status);
  vi.mocked(getGitRemote).mockResolvedValue(null);
  vi.mocked(listGitBranches).mockResolvedValue({ branches: [] });
  const { result, rerender, unmount } = renderHook(
    (gitRoot: string) => useMainAppGitState({
      activeWorkspace: {
        id: "project", path: "/project", name: "Project", connected: true,
        settings: { gitRoot, sidebarCollapsed: false },
      },
      activeItems: [], activeThreadId: null, activeTab: "codex", tabletTab: "codex",
      isCompact: false, isTablet: false, rightPanelCollapsed: true, setActiveTab: vi.fn(),
      appSettings: {
        preloadGitDiffs: false, gitDiffIgnoreWhitespaceChanges: false,
        splitChatDiffView: false, reviewDeliveryMode: "inline",
      },
      addDebugEntry: vi.fn(), commitMessageModelId: null, connectWorkspace: vi.fn(),
      startThreadForWorkspace: vi.fn(), sendUserMessageToThread: vi.fn(),
    }),
    { initialProps: "repo" },
  );
  expect(listGitBranches).not.toHaveBeenCalled();
  expect(getGitRemote).not.toHaveBeenCalled();
  await waitFor(() => expect(listGitBranches).toHaveBeenCalledTimes(1));
  expect(getGitRemote).toHaveBeenCalledTimes(1);
  rerender("empty");
  await waitFor(() => expect(result.current.gitStatus.error).toContain("not a git repository"));
  await act(() => result.current.refreshBranches());
  expect(listGitBranches).toHaveBeenCalledTimes(1);
  expect(getGitRemote).toHaveBeenCalledTimes(1);
  await act(async () => { await result.current.refreshGitStatus(); });
  expect(listGitBranches).toHaveBeenCalledTimes(2);
  expect(getGitRemote).toHaveBeenCalledTimes(2);
  unmount();
});

it("opens a tracking worktree in the original chat without changing the project folder", async () => {
  vi.mocked(getGitStatus).mockResolvedValue({
    branchName:"main", files:[], stagedFiles:[], unstagedFiles:[], totalAdditions:0, totalDeletions:0,
  });
  const path = "/project/Worktrees/Chat Review/repo";
  vi.mocked(listGitBranches).mockResolvedValue({
    branches:[], worktrees:[{path, branch:"feature", isCurrent:true}],
  });
  const { result, unmount } = renderHook(
    (gitRoot: string) => useMainAppGitState({
      activeWorkspace: {
        id: "project", path: "/project", name: "Project", connected: true,
        settings: { gitRoot, sidebarCollapsed: false },
      },
      activeItems: [], activeThreadId: "review", chatName: "Chat Review", activeTab: "codex", tabletTab: "codex",
      isCompact: false, isTablet: false, rightPanelCollapsed: true, setActiveTab: vi.fn(),
      appSettings: {
        preloadGitDiffs: false, gitDiffIgnoreWhitespaceChanges: false,
        splitChatDiffView: false, reviewDeliveryMode: "inline",
      },
      addDebugEntry: vi.fn(), commitMessageModelId: null, connectWorkspace: vi.fn(),
      startThreadForWorkspace: vi.fn(), sendUserMessageToThread: vi.fn(),
    }),
    { initialProps: "repo" },
  );
  await waitFor(() => expect(result.current.gitVerified).toBe(true));
  await act(async () => result.current.handleOpenRemote("origin","feature","feature",true));
  expect(openGitRemoteBranch).toHaveBeenCalledWith("project","origin","feature","feature",path);
  expect(result.current.repositories.scope).toBe("chat");
  expect(result.current.repositories.currentPath).toBe(path);
  expect(result.current.repositories.primary).toBe("/project/repo");
  unmount();
});
