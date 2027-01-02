import { useContext, type MutableRefObject } from "react";
import { UpdaterContext } from "@/features/update/hooks/UpdaterContext";
import { useTauriEvent } from "./useTauriEvent";
import {
  subscribeMenuAddWorkspace,
  subscribeMenuAddWorkspaceFromUrl,
  subscribeMenuNewAgent,
  subscribeMenuNewCloneAgent,
  subscribeMenuNewWorktreeAgent,
  subscribeMenuOpenSettings,
  subscribeMenuPrevAgent,
  subscribeMenuNextAgent,
  subscribeMenuPrevWorkspace,
  subscribeMenuNextWorkspace,
  subscribeMenuToggleDebugPanel,
  subscribeMenuToggleGitSidebar,
  subscribeMenuToggleProjectsSidebar,
  subscribeMenuToggleTerminal,
} from "../../../services/events";
import type { WorkspaceInfo } from "../../../types";

type Params = {
  activeWorkspaceRef: MutableRefObject<WorkspaceInfo | null>;
  baseWorkspaceRef: MutableRefObject<WorkspaceInfo | null>;
  onAddWorkspace: () => void;
  onAddWorkspaceFromUrl: () => void;
  onAddAgent: (workspace: WorkspaceInfo) => void;
  onAddWorktreeAgent: (workspace: WorkspaceInfo) => void;
  onAddCloneAgent: (workspace: WorkspaceInfo) => void;
  onOpenSettings: () => void;
  onCycleAgent: (direction: "next" | "prev") => void;
  onCycleWorkspace: (direction: "next" | "prev") => void;
  onToggleDebug: () => void;
  onToggleTerminal: () => void;
  sidebarCollapsed: boolean;
  rightPanelCollapsed: boolean;
  onExpandSidebar: () => void;
  onCollapseSidebar: () => void;
  onExpandRightPanel: () => void;
  onCollapseRightPanel: () => void;
};

export function useAppMenuEvents({
  activeWorkspaceRef,
  baseWorkspaceRef,
  onAddWorkspace,
  onAddWorkspaceFromUrl,
  onAddAgent,
  onAddWorktreeAgent,
  onAddCloneAgent,
  onOpenSettings,
  onCycleAgent,
  onCycleWorkspace,
  onToggleDebug,
  onToggleTerminal,
  sidebarCollapsed,
  rightPanelCollapsed,
  onExpandSidebar,
  onCollapseSidebar,
  onExpandRightPanel,
  onCollapseRightPanel,
}: Params) {
  const updater = useContext(UpdaterContext);
  const eventOptions = { enabled: !updater?.dialogOpen };
  useTauriEvent(subscribeMenuNewAgent, () => {
    const workspace = activeWorkspaceRef.current;
    if (workspace) {
      onAddAgent(workspace);
    }
  }, eventOptions);

  useTauriEvent(subscribeMenuNewWorktreeAgent, () => {
    const workspace = baseWorkspaceRef.current;
    if (workspace) {
      onAddWorktreeAgent(workspace);
    }
  }, eventOptions);

  useTauriEvent(subscribeMenuNewCloneAgent, () => {
    const workspace = baseWorkspaceRef.current;
    if (workspace) {
      onAddCloneAgent(workspace);
    }
  }, eventOptions);

  useTauriEvent(subscribeMenuAddWorkspace, () => {
    onAddWorkspace();
  }, eventOptions);

  useTauriEvent(subscribeMenuAddWorkspaceFromUrl, () => {
    onAddWorkspaceFromUrl();
  }, eventOptions);

  useTauriEvent(subscribeMenuOpenSettings, () => {
    onOpenSettings();
  }, eventOptions);

  useTauriEvent(subscribeMenuNextAgent, () => {
    onCycleAgent("next");
  }, eventOptions);

  useTauriEvent(subscribeMenuPrevAgent, () => {
    onCycleAgent("prev");
  }, eventOptions);

  useTauriEvent(subscribeMenuNextWorkspace, () => {
    onCycleWorkspace("next");
  }, eventOptions);

  useTauriEvent(subscribeMenuPrevWorkspace, () => {
    onCycleWorkspace("prev");
  }, eventOptions);

  useTauriEvent(subscribeMenuToggleDebugPanel, () => {
    onToggleDebug();
  }, eventOptions);

  useTauriEvent(subscribeMenuToggleTerminal, () => {
    onToggleTerminal();
  }, eventOptions);

  useTauriEvent(subscribeMenuToggleProjectsSidebar, () => {
    if (sidebarCollapsed) {
      onExpandSidebar();
    } else {
      onCollapseSidebar();
    }
  }, eventOptions);

  useTauriEvent(subscribeMenuToggleGitSidebar, () => {
    if (rightPanelCollapsed) {
      onExpandRightPanel();
    } else {
      onCollapseRightPanel();
    }
  }, eventOptions);
}
