import { useCallback } from "react";
import type { ThreadListSortKey, WorkspaceInfo } from "../../../types";

type ListThreadsOptions = {
  sortKey?: ThreadListSortKey;
  knownWorkspaces?: WorkspaceInfo[];
};

type UseThreadListActionsOptions = {
  threadListSortKey: ThreadListSortKey;
  setThreadListSortKey: (sortKey: ThreadListSortKey) => void;
  workspaces: WorkspaceInfo[];
  refreshWorkspaces: () => Promise<WorkspaceInfo[] | undefined>;
  listThreadsForWorkspaces: (
    workspaces: WorkspaceInfo[],
    options?: ListThreadsOptions,
  ) => void | Promise<void>;
};

export function useThreadListActions({
  threadListSortKey,
  setThreadListSortKey,
  workspaces,
  refreshWorkspaces,
  listThreadsForWorkspaces,
}: UseThreadListActionsOptions) {
  const handleSetThreadListSortKey = useCallback(
    (nextSortKey: ThreadListSortKey) => {
      if (nextSortKey === threadListSortKey) {
        return;
      }
      setThreadListSortKey(nextSortKey);
      if (workspaces.some(workspace => workspace.connected)) {
        const targets = workspaces.filter(workspace => workspace.connected || workspace.codexProject?.discovered);
        void listThreadsForWorkspaces(targets, { sortKey: nextSortKey });
      }
    },
    [threadListSortKey, setThreadListSortKey, workspaces, listThreadsForWorkspaces],
  );

  const handleRefreshAllWorkspaceThreads = useCallback(async () => {
    const refreshed = await refreshWorkspaces();
    const source = refreshed ?? workspaces;
    const connectedWorkspaces = source.filter((workspace) => workspace.connected);
    if (connectedWorkspaces.length > 0) {
      const targets = source.filter(workspace => workspace.connected || workspace.codexProject?.discovered);
      if (refreshed) {
        await listThreadsForWorkspaces(targets, { knownWorkspaces: refreshed });
      } else {
        await listThreadsForWorkspaces(targets);
      }
    }
  }, [refreshWorkspaces, workspaces, listThreadsForWorkspaces]);

  return {
    handleSetThreadListSortKey,
    handleRefreshAllWorkspaceThreads,
  };
}
