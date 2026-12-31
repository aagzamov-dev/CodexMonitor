import { useEffect, useMemo, useState } from "react";
import { useProjectOrder } from "../hooks/useProjectOrder";
import type { WorkspaceGroupSection } from "@/features/workspaces/domain/workspaceGroups";
import type { WorkspaceInfo } from "@/types";
import { useLocalUsage } from "@/features/home/hooks/useLocalUsage";

type ThreadSummary = {
  id: string;
  name?: string | null;
  updatedAt: number;
};

type LastAgentMessage = {
  text: string;
  timestamp: number;
};

type ThreadStatus = {
  isProcessing?: boolean;
};

type UseWorkspaceInsightsOrchestrationOptions = {
  workspaces: WorkspaceInfo[];
  workspacesById: Map<string, WorkspaceInfo>;
  hasLoaded: boolean;
  showHome: boolean;
  threadsByWorkspace: Record<string, ThreadSummary[]>;
  lastAgentMessageByThread: Record<string, LastAgentMessage | undefined>;
  threadStatusById: Record<string, ThreadStatus | undefined>;
  threadListLoadingByWorkspace: Record<string, boolean | undefined>;
  getWorkspaceGroupName: (workspaceId: string) => string | null | undefined;
};

type UseWorkspaceOrderingOrchestrationOptions = {
  groupedWorkspaces: WorkspaceGroupSection[];
  updateWorkspaceSettings: (
    workspaceId: string,
    settings: Partial<WorkspaceInfo["settings"]>,
  ) => Promise<unknown>;
};

export function useWorkspaceInsightsOrchestration({
  workspaces,
  workspacesById,
  hasLoaded,
  showHome,
  threadsByWorkspace,
  lastAgentMessageByThread,
  threadStatusById,
  threadListLoadingByWorkspace,
  getWorkspaceGroupName,
}: UseWorkspaceInsightsOrchestrationOptions) {
  const latestAgentRuns = useMemo(() => {
    const entries: Array<{
      threadId: string;
      message: string;
      timestamp: number;
      projectName: string;
      groupName?: string | null;
      workspaceId: string;
      isProcessing: boolean;
    }> = [];

    workspaces.forEach((workspace) => {
      const threads = threadsByWorkspace[workspace.id] ?? [];
      threads.forEach((thread) => {
        const entry = lastAgentMessageByThread[thread.id];
        if (!entry) {
          return;
        }
        entries.push({
          threadId: thread.id,
          message: entry.text,
          timestamp: entry.timestamp,
          projectName: workspace.name,
          groupName: getWorkspaceGroupName(workspace.id),
          workspaceId: workspace.id,
          isProcessing: threadStatusById[thread.id]?.isProcessing ?? false,
        });
      });
    });

    return entries.sort((a, b) => b.timestamp - a.timestamp).slice(0, 3);
  }, [
    getWorkspaceGroupName,
    lastAgentMessageByThread,
    threadStatusById,
    threadsByWorkspace,
    workspaces,
  ]);

  const isLoadingLatestAgents = useMemo(
    () =>
      !hasLoaded || workspaces.some((workspace) => threadListLoadingByWorkspace[workspace.id] ?? false),
    [hasLoaded, threadListLoadingByWorkspace, workspaces],
  );

  const [usageMetric, setUsageMetric] = useState<"tokens" | "time">("tokens");
  const [usageWorkspaceId, setUsageWorkspaceId] = useState<string | null>(null);

  const usageWorkspaceOptions = useMemo(
    () =>
      workspaces.map((workspace) => {
        const groupName = getWorkspaceGroupName(workspace.id);
        const label = groupName ? `${groupName} / ${workspace.name}` : workspace.name;
        return { id: workspace.id, label };
      }),
    [getWorkspaceGroupName, workspaces],
  );

  const usageWorkspacePath = useMemo(() => {
    if (!usageWorkspaceId) {
      return null;
    }
    return workspacesById.get(usageWorkspaceId)?.path ?? null;
  }, [usageWorkspaceId, workspacesById]);

  useEffect(() => {
    if (!usageWorkspaceId) {
      return;
    }
    if (workspaces.some((workspace) => workspace.id === usageWorkspaceId)) {
      return;
    }
    setUsageWorkspaceId(null);
  }, [usageWorkspaceId, workspaces]);

  const {
    snapshot: localUsageSnapshot,
    isLoading: isLoadingLocalUsage,
    error: localUsageError,
    refresh: refreshLocalUsage,
  } = useLocalUsage(showHome, usageWorkspacePath);

  return {
    latestAgentRuns,
    isLoadingLatestAgents,
    usageMetric,
    setUsageMetric,
    usageWorkspaceId,
    setUsageWorkspaceId,
    usageWorkspaceOptions,
    localUsageSnapshot,
    isLoadingLocalUsage,
    localUsageError,
    refreshLocalUsage,
  };
}

export function useWorkspaceOrderingOrchestration({
  groupedWorkspaces,
  updateWorkspaceSettings,
}: UseWorkspaceOrderingOrchestrationOptions) {
  const { orderedGroups, moveProject, hasGroupOrder } = useProjectOrder(groupedWorkspaces);

  async function handleMoveWorkspace(workspaceId: string, direction: "up" | "down") {
    const group = orderedGroups.find(entry =>
      entry.workspaces.some(workspace => workspace.id === workspaceId),
    );
    if (!group) return;
    const index = group.workspaces.findIndex(entry => entry.id === workspaceId);
    const destination = index + (direction === "up" ? -1 : 1);
    if (!group.workspaces[destination]) return;

    if (hasGroupOrder(group.id)) {
      moveProject(group.id, index, destination);
      return;
    }

    // Keep the original Settings order as the fallback when manual sorting is reset.
    const next = group.workspaces.slice();
    [next[index], next[destination]] = [next[destination], next[index]];
    await Promise.all(next.map((entry, sortOrder) =>
      updateWorkspaceSettings(entry.id, { sortOrder }),
    ));
  }

  return { handleMoveWorkspace, orderedGroups };
}
