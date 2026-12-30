import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BranchInfo, DebugEntry, GitWorktreeInfo, WorkspaceInfo } from "../../../types";
import {
  checkoutGitHubPullRequest,
  checkoutGitBranch,
  createGitBranch,
  listGitBranches,
} from "../../../services/tauri";

type UseGitBranchesOptions = {
  activeWorkspace: WorkspaceInfo | null;
  onDebug?: (entry: DebugEntry) => void;
};

type GitRepositoryScope = {
  workspaceId: string | null;
  gitRoot: string | null;
};

type GitBranchesState = {
  repository: GitRepositoryScope | null;
  branches: BranchInfo[];
  worktrees: GitWorktreeInfo[];
  error: string | null;
};

const emptyState: GitBranchesState = {
  repository: null,
  branches: [],
  worktrees: [],
  error: null,
};

export function useGitBranches({ activeWorkspace, onDebug }: UseGitBranchesOptions) {
  const [state, setState] = useState(emptyState);
  const requestIdRef = useRef(0);
  const activeRepositoryRef = useRef<GitRepositoryScope | null>(null);
  const onDebugRef = useRef(onDebug);

  const workspaceId = activeWorkspace?.id ?? null;
  const gitRoot = activeWorkspace?.settings.gitRoot ?? null;
  const repository = useMemo(() => ({ workspaceId, gitRoot }), [workspaceId, gitRoot]);

  useEffect(() => {
    onDebugRef.current = onDebug;
  }, [onDebug]);

  const refreshBranches = useCallback(async () => {
    if (!repository.workspaceId || activeRepositoryRef.current !== repository) {
      return;
    }
    const requestId = ++requestIdRef.current;
    onDebugRef.current?.({
      id: `${Date.now()}-client-branches-list`,
      timestamp: Date.now(),
      source: "client",
      label: "git/branches/list",
      payload: { workspaceId: repository.workspaceId },
    });
    try {
      const response = await listGitBranches(repository.workspaceId);
      if (requestIdRef.current !== requestId) {
        return;
      }
      onDebugRef.current?.({
        id: `${Date.now()}-server-branches-list`,
        timestamp: Date.now(),
        source: "server",
        label: "git/branches/list response",
        payload: response,
      });
      const entries = Array.isArray(response)
        ? response
        : response?.branches ?? response?.result?.branches;
      const worktrees = Array.isArray(response)
        ? []
        : response?.worktrees ?? response?.result?.worktrees;
      const branches = Array.isArray(entries)
        ? entries
            .map((item) => ({
              name: String(item?.name ?? ""),
              lastCommit: Number(item?.lastCommit ?? item?.last_commit ?? 0),
            }))
            .filter((branch) => branch.name)
        : [];
      setState({
        repository,
        branches,
        worktrees: Array.isArray(worktrees) ? worktrees : [],
        error: null,
      });
    } catch (err) {
      if (requestIdRef.current !== requestId) {
        return;
      }
      const error = err instanceof Error ? err.message : String(err);
      setState((previous) => ({ ...previous, repository, error }));
      onDebugRef.current?.({
        id: `${Date.now()}-client-branches-list-error`,
        timestamp: Date.now(),
        source: "error",
        label: "git/branches/list error",
        payload: error,
      });
    }
  }, [repository]);

  useEffect(() => {
    activeRepositoryRef.current = repository;
    setState(emptyState);
    void refreshBranches();
    return () => {
      activeRepositoryRef.current = null;
      requestIdRef.current += 1;
    };
  }, [repository, refreshBranches]);

  const { branches, worktrees, error } = state.repository === repository ? state : emptyState;
  const recentBranches = useMemo(
    () => branches.slice().sort((a, b) => b.lastCommit - a.lastCommit),
    [branches],
  );

  const checkoutBranch = useCallback(
    async (name: string) => {
      if (!workspaceId || !name) {
        return;
      }
      onDebug?.({
        id: `${Date.now()}-client-branch-checkout`,
        timestamp: Date.now(),
        source: "client",
        label: "git/branch/checkout",
        payload: { workspaceId, name },
      });
      await checkoutGitBranch(workspaceId, name);
      void refreshBranches();
    },
    [onDebug, refreshBranches, workspaceId],
  );

  const checkoutPullRequest = useCallback(
    async (prNumber: number) => {
      if (!workspaceId || !Number.isFinite(prNumber)) {
        return;
      }
      onDebug?.({
        id: `${Date.now()}-client-pr-checkout`,
        timestamp: Date.now(),
        source: "client",
        label: "git/pr/checkout",
        payload: { workspaceId, prNumber },
      });
      await checkoutGitHubPullRequest(workspaceId, prNumber);
      void refreshBranches();
    },
    [onDebug, refreshBranches, workspaceId],
  );

  const createBranch = useCallback(
    async (name: string) => {
      if (!workspaceId || !name) {
        return;
      }
      onDebug?.({
        id: `${Date.now()}-client-branch-create`,
        timestamp: Date.now(),
        source: "client",
        label: "git/branch/create",
        payload: { workspaceId, name },
      });
      await createGitBranch(workspaceId, name);
      void refreshBranches();
    },
    [onDebug, refreshBranches, workspaceId],
  );

  return {
    branches: recentBranches,
    worktrees,
    error,
    refreshBranches,
    checkoutBranch,
    checkoutPullRequest,
    createBranch,
  };
}
