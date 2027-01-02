import { useCallback, useEffect, useMemo, useState } from "react";
import { useMachinePrefix } from "@app/hooks/machineSession";
import { withoutInternalWorkspaceFiles } from "@utils/workspaceFilePaths";
import type { DebugEntry, WorkspaceInfo } from "../../../types";
import { useWindowFocusState } from "../../layout/hooks/useWindowFocusState";
import { useWorkspaceFiles } from "../../workspaces/hooks/useWorkspaceFiles";

type FilePanelMode = "git" | "files" | "prompts";
type TabKey = "home" | "projects" | "codex" | "git" | "log";
type TabletTabKey = "codex" | "git" | "log";

type UseWorkspaceFileListingArgs = {
  activeWorkspace: WorkspaceInfo | null;
  activeWorkspaceId: string | null;
  filePanelMode: FilePanelMode;
  isCompact: boolean;
  isTablet: boolean;
  activeTab: TabKey;
  tabletTab: TabletTabKey;
  rightPanelCollapsed: boolean;
  hasComposerSurface: boolean;
  reconnecting?: boolean;
  isProcessing?: boolean;
  onDebug?: (entry: DebugEntry) => void;
};

type UseWorkspaceFileListingResult = {
  files: string[];
  treeFiles: string[];
  showInternal: boolean;
  setShowInternal: (show: boolean) => void;
  canLoadFolders: boolean;
  isLoading: boolean;
  listingError: string | null;
  retryListing?: () => void;
  setFileAutocompleteActive: (active: boolean) => void;
};

export function useWorkspaceFileListing({
  activeWorkspace,
  activeWorkspaceId,
  filePanelMode,
  isCompact,
  isTablet,
  activeTab,
  tabletTab,
  rightPanelCollapsed,
  hasComposerSurface,
  reconnecting,
  isProcessing,
  onDebug,
}: UseWorkspaceFileListingArgs): UseWorkspaceFileListingResult {
  const [fileAutocompleteActive, setFileAutocompleteActive] = useState(false);
  const machinePrefix = useMachinePrefix();
  const projectKey = JSON.stringify([machinePrefix, activeWorkspaceId, activeWorkspace?.path]);
  const [internalFilesProject, setInternalFilesProject] = useState<string | null>(null);
  const showInternal = internalFilesProject === projectKey;
  const setShowInternal = useCallback((show: boolean) => {
    setInternalFilesProject(show ? projectKey : null);
  }, [projectKey]);
  const windowFocused = useWindowFocusState();

  const compactTab = isTablet ? tabletTab : activeTab;
  const filePanelVisible =
    filePanelMode === "files" &&
    (isCompact ? compactTab === "git" : !rightPanelCollapsed);
  const shouldFetchFiles =
    Boolean(activeWorkspace) && (filePanelVisible || (hasComposerSurface && fileAutocompleteActive));

  useEffect(() => {
    if (!activeWorkspaceId) {
      setFileAutocompleteActive(false);
    }
  }, [activeWorkspaceId]);

  useEffect(() => {
    if (!hasComposerSurface) {
      setFileAutocompleteActive(false);
    }
  }, [hasComposerSurface]);

  const { files, isLoading, error, canRetry, refreshFiles } = useWorkspaceFiles({
    reconnecting,
    activeWorkspace,
    onDebug,
    enabled: shouldFetchFiles,
    pollingEnabled: filePanelVisible && !isProcessing,
    automaticRefreshEnabled: windowFocused,
    showInternal: filePanelVisible && showInternal,
  });
  const autocompleteFiles = useMemo(() => withoutInternalWorkspaceFiles(files), [files]);

  return {
    files: autocompleteFiles,
    treeFiles: files,
    showInternal, setShowInternal, isLoading, setFileAutocompleteActive,
    canLoadFolders: filePanelVisible && windowFocused,
    listingError: error,
    retryListing: canRetry ? refreshFiles : undefined,
  };
}
