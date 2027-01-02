import { useCallback, useEffect, useMemo, useState } from "react";
import { useMachinePrefix } from "@app/hooks/machineSession";
import { withoutInternalWorkspaceFiles } from "@utils/workspaceFilePaths";
import { pairedHost } from "@services/pairedHost";
import { isMobilePlatform } from "@utils/platformPaths";
import type { AppSettings, DebugEntry, WorkspaceInfo } from "../../../types";
import { useWindowFocusState } from "../../layout/hooks/useWindowFocusState";
import { useWorkspaceFiles } from "../../workspaces/hooks/useWorkspaceFiles";

type FilePanelMode = "git" | "files" | "prompts";
type TabKey = "home" | "projects" | "codex" | "git" | "log";
type TabletTabKey = "codex" | "git" | "log";

type UseWorkspaceFileListingArgs = {
  activeWorkspace: WorkspaceInfo | null;
  activeWorkspaceId: string | null;
  backendMode: AppSettings["backendMode"];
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
  shallow: boolean;
  pollFolders: boolean;
  searchListing?: {
    files: string[];
    isLoading: boolean;
    error: string | null;
    onActiveChange: (active: boolean) => void;
    onRetry?: () => void;
  };
  isLoading: boolean;
  listingError: string | null;
  retryListing?: () => void;
  setFileAutocompleteActive: (active: boolean) => void;
};

export function useWorkspaceFileListing({
  activeWorkspace,
  activeWorkspaceId,
  backendMode,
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
  const [fileFilterProject, setFileFilterProject] = useState<string | null>(null);
  const setFileFilterActive = useCallback((active: boolean) => {
    setFileFilterProject((current) => active ? projectKey : current === projectKey ? null : current);
  }, [projectKey]);
  const setShowInternal = useCallback((show: boolean) => {
    setInternalFilesProject(show ? projectKey : null);
  }, [projectKey]);
  const windowFocused = useWindowFocusState();

  const compactTab = isTablet ? tabletTab : activeTab;
  const filePanelVisible =
    filePanelMode === "files" &&
    (isCompact ? compactTab === "git" : !rightPanelCollapsed);
  const shallow = backendMode === "local" && !pairedHost && !isMobilePlatform();
  const autocompleteVisible = hasComposerSurface && fileAutocompleteActive;
  const fileFilterActive = filePanelVisible && fileFilterProject === projectKey;
  const pollFolders = shallow && filePanelVisible && windowFocused && !isProcessing;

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

  const tree = useWorkspaceFiles({
    reconnecting,
    activeWorkspace,
    onDebug,
    enabled: filePanelVisible || (!shallow && autocompleteVisible),
    pollingEnabled: filePanelVisible && windowFocused && !isProcessing,
    shallow,
    showInternal: filePanelVisible && showInternal,
  });
  const index = useWorkspaceFiles({
    reconnecting,
    activeWorkspace,
    onDebug,
    enabled: shallow && (autocompleteVisible || fileFilterActive),
    pollingEnabled: fileFilterActive && windowFocused && !isProcessing,
    showInternal: fileFilterActive && showInternal,
  });
  const suggestionFiles = shallow ? index.files : tree.files;
  const autocompleteFiles = useMemo(() => withoutInternalWorkspaceFiles(suggestionFiles), [suggestionFiles]);

  return {
    files: autocompleteFiles,
    treeFiles: tree.files,
    showInternal,
    setShowInternal,
    isLoading: tree.isLoading,
    setFileAutocompleteActive,
    canLoadFolders: filePanelVisible,
    shallow,
    pollFolders,
    listingError: tree.error,
    retryListing: tree.canRetry ? tree.refreshFiles : undefined,
    searchListing: shallow ? {
      files: index.files,
      isLoading: index.isLoading,
      error: index.error,
      onActiveChange: setFileFilterActive,
      onRetry: index.canRetry ? index.refreshFiles : undefined,
    } : undefined,
  };
}
