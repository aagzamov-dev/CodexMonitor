// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceInfo } from "../../../types";
import { listGitBranches } from "../../../services/tauri";
import { useGitBranches } from "./useGitBranches";

vi.mock("../../../services/tauri", () => ({
  checkoutGitHubPullRequest: vi.fn(),
  checkoutGitBranch: vi.fn(),
  createGitBranch: vi.fn(),
  listGitBranches: vi.fn(),
}));

const workspace: WorkspaceInfo = {
  id: "main",
  name: "Main",
  path: "/repos/main",
  connected: true,
  settings: { sidebarCollapsed: false },
};
const linkedWorkspace = { ...workspace, id: "linked", path: "/repos/linked" };
const linkedResult = {
  branches: [{ name: "feature", lastCommit: 2 }, { name: "main", lastCommit: 1 }],
  worktrees: [
    { path: workspace.path, branch: "main", isCurrent: false },
    { path: linkedWorkspace.path, branch: "feature", isCurrent: true },
  ],
};

describe("useGitBranches", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("loads repository worktrees and refreshes their current branch", async () => {
    const listBranches = vi.mocked(listGitBranches);
    listBranches.mockResolvedValueOnce(linkedResult);
    const { result } = renderHook(() => useGitBranches({ activeWorkspace: linkedWorkspace }));
    await waitFor(() => expect(result.current.branches).toEqual(linkedResult.branches));
    expect(result.current.worktrees).toEqual(linkedResult.worktrees);

    const detached = { path: linkedWorkspace.path, branch: null, isCurrent: true };
    listBranches.mockResolvedValueOnce({
      ...linkedResult,
      worktrees: [linkedResult.worktrees[0], detached],
    });
    await act(() => result.current.refreshBranches());
    expect(result.current.worktrees).toEqual([linkedResult.worktrees[0], detached]);
  });

  it("keeps local branches available for a legacy response", async () => {
    vi.mocked(listGitBranches).mockResolvedValueOnce({
      result: { branches: [{ name: "main", last_commit: 3 }] },
    });
    const { result } = renderHook(() => useGitBranches({ activeWorkspace: workspace }));
    await waitFor(() => expect(result.current.branches).toEqual([{ name: "main", lastCommit: 3 }]));
    expect(result.current.worktrees).toEqual([]);
  });

  it("loads disconnected workspaces and refreshes when the Git root changes", async () => {
    const listBranches = vi.mocked(listGitBranches);
    listBranches.mockResolvedValueOnce(linkedResult).mockResolvedValueOnce({ branches: [] });
    const disconnected = { ...workspace, connected: false };
    const { result, rerender } = renderHook(
      ({ activeWorkspace }: { activeWorkspace: WorkspaceInfo | null }) =>
        useGitBranches({ activeWorkspace }),
      { initialProps: { activeWorkspace: null as WorkspaceInfo | null } },
    );
    expect(listBranches).not.toHaveBeenCalled();
    rerender({ activeWorkspace: disconnected });
    await waitFor(() => expect(result.current.worktrees).toEqual(linkedResult.worktrees));
    rerender({
      activeWorkspace: {
        ...disconnected,
        settings: { ...disconnected.settings, gitRoot: "nested" },
      },
    });
    expect(result.current.worktrees).toEqual([]);
    await waitFor(() => expect(listBranches).toHaveBeenCalledTimes(2));
  });

  it("starts loading the new workspace while the previous request is pending", async () => {
    const listBranches = vi.mocked(listGitBranches);
    let resolvePrevious: (value: Awaited<ReturnType<typeof listGitBranches>>) => void = () => {};
    listBranches.mockImplementationOnce(
      () => new Promise((resolve) => { resolvePrevious = resolve; }),
    );
    listBranches.mockResolvedValueOnce(linkedResult);
    const { result, rerender } = renderHook(
      ({ activeWorkspace }) => useGitBranches({ activeWorkspace }),
      { initialProps: { activeWorkspace: workspace } },
    );

    rerender({ activeWorkspace: linkedWorkspace });
    expect(listBranches).toHaveBeenLastCalledWith(linkedWorkspace.id);
    await waitFor(() => expect(result.current.worktrees).toEqual(linkedResult.worktrees));
    await act(async () => {
      resolvePrevious({
        branches: [{ name: "old", lastCommit: 1 }],
        worktrees: [{ path: workspace.path, branch: "old", isCurrent: true }],
      });
    });
    expect(result.current.branches).toEqual(linkedResult.branches);
    expect(result.current.worktrees).toEqual(linkedResult.worktrees);
  });
});

it("keeps remote and upstream metadata cached separately for each checkout", async () => {
  const entries = [
    {name:"main", upstream:"origin/main", lastCommit:2},
    {name:"origin/main", remote:"origin", lastCommit:1},
  ];
  vi.mocked(listGitBranches).mockResolvedValueOnce({branches:entries})
    .mockResolvedValueOnce(linkedResult).mockImplementationOnce(() => new Promise(() => {}));
  const { result, rerender, unmount } = renderHook(
    (activeWorkspace) => useGitBranches({activeWorkspace}), { initialProps:workspace });
  await waitFor(() => expect(result.current.branches).toEqual(entries));
  rerender(linkedWorkspace);
  await waitFor(() => expect(result.current.branches).toEqual(linkedResult.branches));
  rerender(workspace);
  expect(result.current.branches).toEqual(entries);
  unmount();
});
