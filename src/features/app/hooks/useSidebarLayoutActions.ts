import { useCallback } from "react";

import { useMachineActive } from "./machineSession";
import { showWorkspaceConnectionError } from "../../workspaces/hooks/workspaceConnectionError";
import type { WorkspaceInfo, WorkspaceSettings } from "../../../types";

type AppTab = "home" | "projects" | "codex" | "git" | "log";

type UseSidebarLayoutActionsOptions = {
  openSettings: (section?: "shortcuts" | "about") => void;
  resetPullRequestSelection: () => void;
  clearDraftState: () => void;
  clearDraftStateIfDifferentWorkspace: (workspaceId: string) => void;
  selectHome: () => void;
  exitDiffView: () => void;
  selectWorkspace: (workspaceId: string) => void;
  setActiveThreadId: (threadId: string | null, workspaceId?: string) => void;
  connectWorkspace: (workspace: WorkspaceInfo) => Promise<void>;
  isCompact: boolean;
  setActiveTab: (tab: AppTab) => void;
  workspacesById: Map<string, WorkspaceInfo>;
  updateWorkspaceSettings: (
    workspaceId: string,
    patch: Partial<WorkspaceSettings>,
  ) => void | Promise<unknown>;
  removeThread: (workspaceId: string, threadId: string) => void;
  clearDraftForThread: (threadId: string) => void;
  removeImagesForThread: (threadId: string) => void;
  refreshThread: (workspaceId: string, threadId: string) => void | Promise<unknown>;
  handleRenameThread: (workspaceId: string, threadId: string) => void;
  removeWorkspace: (workspaceId: string) => void | Promise<unknown>;
  removeWorktree: (workspaceId: string) => void | Promise<unknown>;
  loadOlderThreadsForWorkspace: (workspace: WorkspaceInfo) => void | Promise<unknown>;
  listThreadsForWorkspace: (workspace: WorkspaceInfo, options?: { preserveState?: boolean }) => void | Promise<unknown>;
};

export function useSidebarLayoutActions({
  openSettings,
  resetPullRequestSelection,
  clearDraftState,
  clearDraftStateIfDifferentWorkspace,
  selectHome,
  exitDiffView,
  selectWorkspace,
  setActiveThreadId,
  connectWorkspace,
  isCompact,
  setActiveTab,
  workspacesById,
  updateWorkspaceSettings,
  removeThread,
  clearDraftForThread,
  removeImagesForThread,
  refreshThread,
  handleRenameThread,
  removeWorkspace,
  removeWorktree,
  loadOlderThreadsForWorkspace,
  listThreadsForWorkspace,
}: UseSidebarLayoutActionsOptions) {
  const onOpenSettings = openSettings;
  const machineActive = useMachineActive();
  const tryConnect = useCallback(async (workspace: WorkspaceInfo) => {
    try {
      await connectWorkspace(workspace);
      return machineActive();
    } catch (error) {
      if (machineActive()) showWorkspaceConnectionError(error, workspace.name);
      return false;
    }
  }, [connectWorkspace, machineActive]);

  const onSelectHome = useCallback(() => {
    resetPullRequestSelection();
    clearDraftState();
    selectHome();
  }, [resetPullRequestSelection, clearDraftState, selectHome]);

  const onSelectWorkspace = useCallback(
    (workspaceId: string) => {
      exitDiffView();
      resetPullRequestSelection();
      clearDraftStateIfDifferentWorkspace(workspaceId);
      selectWorkspace(workspaceId);
      const workspace = workspacesById.get(workspaceId);
      if (workspace?.codexProject?.discovered && !workspace.connected) {
        void tryConnect(workspace);
      }
      setActiveThreadId(null, workspaceId);
    },
    [
      exitDiffView,
      resetPullRequestSelection,
      clearDraftStateIfDifferentWorkspace,
      tryConnect,
      workspacesById,
      selectWorkspace,
      setActiveThreadId,
    ],
  );

  const onConnectWorkspace = useCallback(
    async (workspace: WorkspaceInfo) => {
      if (!(await tryConnect(workspace))) return;
      void listThreadsForWorkspace({ ...workspace, connected: true }, { preserveState: true });
      if (isCompact) {
        setActiveTab("codex");
      }
    },
    [tryConnect, isCompact, setActiveTab, listThreadsForWorkspace],
  );

  const onToggleWorkspaceCollapse = useCallback(
    (workspaceId: string, collapsed: boolean) => {
      const target = workspacesById.get(workspaceId);
      if (!target) {
        return;
      }
      if (!collapsed && target.codexProject?.discovered && !target.connected) {
        void tryConnect(target);
      }
      void updateWorkspaceSettings(workspaceId, {
        sidebarCollapsed: collapsed,
      });
    },
    [tryConnect, updateWorkspaceSettings, workspacesById],
  );

  const onSelectThread = useCallback(
    (workspaceId: string, threadId: string) => {
      exitDiffView();
      resetPullRequestSelection();
      clearDraftState();
      selectWorkspace(workspaceId);
      setActiveThreadId(threadId, workspaceId);
    },
    [
      clearDraftState,
      exitDiffView,
      resetPullRequestSelection,
      selectWorkspace,
      setActiveThreadId,
    ],
  );

  const onDeleteThread = useCallback(
    (workspaceId: string, threadId: string) => {
      removeThread(workspaceId, threadId);
      clearDraftForThread(threadId);
      removeImagesForThread(threadId);
    },
    [clearDraftForThread, removeImagesForThread, removeThread],
  );

  const onSyncThread = useCallback(
    (workspaceId: string, threadId: string) => {
      void refreshThread(workspaceId, threadId);
    },
    [refreshThread],
  );

  const onRenameThread = useCallback(
    (workspaceId: string, threadId: string) => {
      handleRenameThread(workspaceId, threadId);
    },
    [handleRenameThread],
  );

  const onDeleteWorkspace = useCallback(
    (workspaceId: string) => {
      void removeWorkspace(workspaceId);
    },
    [removeWorkspace],
  );

  const onDeleteWorktree = useCallback(
    (workspaceId: string) => {
      void removeWorktree(workspaceId);
    },
    [removeWorktree],
  );

  const onLoadOlderThreads = useCallback(
    (workspaceId: string) => {
      const workspace = workspacesById.get(workspaceId);
      if (!workspace) {
        return;
      }
      void loadOlderThreadsForWorkspace(workspace);
    },
    [loadOlderThreadsForWorkspace, workspacesById],
  );

  const onReloadWorkspaceThreads = useCallback(
    (workspaceId: string) => {
      const workspace = workspacesById.get(workspaceId);
      if (!workspace) {
        return;
      }
      void listThreadsForWorkspace(workspace);
    },
    [listThreadsForWorkspace, workspacesById],
  );

  return {
    onOpenSettings,
    onSelectHome,
    onSelectWorkspace,
    onConnectWorkspace,
    onToggleWorkspaceCollapse,
    onSelectThread,
    onDeleteThread,
    onSyncThread,
    onRenameThread,
    onDeleteWorkspace,
    onDeleteWorktree,
    onLoadOlderThreads,
    onReloadWorkspaceThreads,
  };
}
