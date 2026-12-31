import { useWindowDrag } from "@/features/layout/hooks/useWindowDrag";
import {
  REMOTE_WORKSPACE_REFRESH_INTERVAL_MS,
  useWorkspaceRefreshOnFocus,
} from "@/features/workspaces/hooks/useWorkspaceRefreshOnFocus";
import { useWorkspaceRestore } from "@/features/workspaces/hooks/useWorkspaceRestore";
import { useTabActivationGuard } from "@app/hooks/useTabActivationGuard";
import {
  useRemoteThreadRefreshOnFocus,
} from "@app/hooks/useRemoteThreadRefreshOnFocus";
import type { WorkspaceInfo } from "@/types";
import { paired } from "@services/tauri";
import { pairedHost } from "@services/pairedHost";

const currentHost = pairedHost;
const reopenPairedBackend = currentHost
  ? () => paired.open(currentHost.environmentId, currentHost.scope)
  : undefined;

type UseMainAppWorkspaceLifecycleArgs = {
  activeTab: "home" | "projects" | "codex" | "git" | "log";
  isTablet: boolean;
  setActiveTab: (tab: "home" | "projects" | "codex" | "git" | "log") => void;
  workspaces: WorkspaceInfo[];
  hasLoaded: boolean;
  deferWorkspaceRestore: boolean;
  initialLoadFailed: boolean;
  connectWorkspace: (workspace: WorkspaceInfo) => Promise<void>;
  listThreadsForWorkspaces: (workspaces: WorkspaceInfo[]) => Promise<void>;
  refreshWorkspaces: () => Promise<void | WorkspaceInfo[]>;
  backendMode: "local" | "remote";
  activeWorkspace: WorkspaceInfo | null;
  activeThreadId: string | null;
  threadStatusById: Record<string, { isProcessing: boolean }>;
  remoteThreadConnectionState: "live" | "polling" | "disconnected";
  refreshThread: (workspaceId: string, threadId: string) => Promise<unknown>;
  invalidateThreadConnections: () => void;
  restoreThreadAfterReconnect: (workspaceId: string, threadId: string) => Promise<boolean>;
};

export function useMainAppWorkspaceLifecycle({
  activeTab,
  isTablet,
  setActiveTab,
  workspaces,
  hasLoaded,
  deferWorkspaceRestore,
  initialLoadFailed,
  connectWorkspace,
  listThreadsForWorkspaces,
  refreshWorkspaces,
  backendMode,
  activeWorkspace,
  activeThreadId,
  threadStatusById,
  remoteThreadConnectionState,
  refreshThread,
  invalidateThreadConnections,
  restoreThreadAfterReconnect,
}: UseMainAppWorkspaceLifecycleArgs) {
  useTabActivationGuard({
    activeTab,
    isTablet,
    setActiveTab,
  });

  useWindowDrag("titlebar");

  useWorkspaceRestore({
    workspaces,
    hasLoaded,
    deferred: deferWorkspaceRestore,
    connectWorkspace,
    listThreadsForWorkspaces,
  });

  const connection = useWorkspaceRefreshOnFocus({
    initialLoadFailed,
    deferRefresh: (!hasLoaded && !initialLoadFailed) || deferWorkspaceRestore,
    activeWorkspaceId: activeWorkspace?.id,
    activeThreadId,
    connectWorkspace,
    workspaces,
    refreshWorkspaces,
    listThreadsForWorkspaces,
    backendMode,
    pollIntervalMs: REMOTE_WORKSPACE_REFRESH_INTERVAL_MS,
    reopenBackend: reopenPairedBackend,
    onBackendDisconnected: reopenPairedBackend ? invalidateThreadConnections : undefined,
    restoreActiveThread: reopenPairedBackend && activeWorkspace && activeThreadId
      ? () => restoreThreadAfterReconnect(activeWorkspace.id, activeThreadId)
      : undefined,
  });

  useRemoteThreadRefreshOnFocus({
    backendMode,
    activeWorkspace,
    activeThreadId,
    activeThreadIsProcessing: Boolean(
      activeThreadId && threadStatusById[activeThreadId]?.isProcessing,
    ),
    suspendPolling:
      backendMode === "remote" && remoteThreadConnectionState === "live",
    reconnectWorkspace: connectWorkspace,
    refreshThread,
  });
  return connection;
}
