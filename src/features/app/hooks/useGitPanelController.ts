import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ConversationItem,
  GitHubPullRequest,
  GitHubPullRequestDiff,
  WorkspaceInfo,
} from "../../../types";
import { pairedHost } from "@services/pairedHost";
import { parseGitTarget } from "../../git/chatRepositories";
import { useGitStatus } from "../../git/hooks/useGitStatus";
import { useGitDiffs } from "../../git/hooks/useGitDiffs";
import { useGitLog } from "../../git/hooks/useGitLog";
import { useGitCommitDiffs } from "../../git/hooks/useGitCommitDiffs";
import type { GitDiffSource, GitPanelMode } from "../../git/types";
import { buildPerFileThreadDiffs } from "../../git/utils/perFileThreadDiffs";

export function useGitPanelController({
  filePanelMode = "git",
  activeWorkspace,
  activeItems,
  gitDiffPreloadEnabled,
  gitDiffIgnoreWhitespaceChanges,
  splitChatDiffView,
  rightPanelCollapsed = false,
  isWindowFocused = true,
  chatBusy = false,
  isCompact,
  isTablet,
  activeTab,
  tabletTab,
  setActiveTab,
  prDiffs,
  prDiffsLoading,
  prDiffsError,
}: {
  filePanelMode?: "git" | "files" | "prompts";
  activeWorkspace: WorkspaceInfo | null;
  activeItems: ConversationItem[];
  gitDiffPreloadEnabled: boolean;
  gitDiffIgnoreWhitespaceChanges: boolean;
  splitChatDiffView: boolean;
  rightPanelCollapsed?: boolean;
  isWindowFocused?: boolean;
  chatBusy?: boolean;
  isCompact: boolean;
  isTablet: boolean;
  activeTab: "home" | "projects" | "codex" | "git" | "log";
  tabletTab: "codex" | "git" | "log";
  setActiveTab: (tab: "home" | "projects" | "codex" | "git" | "log") => void;
  prDiffs: GitHubPullRequestDiff[];
  prDiffsLoading: boolean;
  prDiffsError: string | null;
}) {
  const [centerMode, setCenterMode] = useState<"chat" | "diff">("chat");
  const [selectedSection, setSelectedSection] = useState<"staged" | "unstaged">("unstaged");
  const [selectedDiffPath, setSelectedDiffPath] = useState<string | null>(null);
  const [diffScrollRequestId, setDiffScrollRequestId] = useState(0);
  const pendingDiffScrollRef = useRef(false);
  const [gitPanelMode, setGitPanelMode] = useState<GitPanelMode>("diff");
  const [gitDiffViewStyle, setGitDiffViewStyle] = useState<
    "split" | "unified"
  >("split");
  const [selectedPullRequest, setSelectedPullRequest] =
    useState<GitHubPullRequest | null>(null);
  const [selectedCommitSha, setSelectedCommitSha] = useState<string | null>(
    null,
  );
  const [diffSource, setDiffSource] = useState<GitDiffSource>("local");

  const { groups: perFileDiffGroups, viewerEntries: perFileDiffs } = useMemo(
    () => buildPerFileThreadDiffs(activeItems),
    [activeItems],
  );

  const compactTab = isTablet ? tabletTab : activeTab;
  const sideVisible = isCompact ? compactTab === "git" : !rightPanelCollapsed;
  const panelVisible = sideVisible && filePanelMode === "git";
  const filesVisible = sideVisible && filePanelMode === "files";
  const changesVisible = panelVisible && gitPanelMode === "diff";
  const viewerVisible = (!isCompact || panelVisible) && (centerMode === "diff" || splitChatDiffView);
  const diffUiVisible = isWindowFocused && (changesVisible || viewerVisible);
  const pollStatus = isWindowFocused && (!chatBusy || viewerVisible) &&
    (changesVisible || filesVisible || (viewerVisible && diffSource === "local"));
  // The folder picker or paired webview can receive a selection before native focus returns.
  const loadOnce = (isWindowFocused && (!isCompact || compactTab === "codex" || panelVisible)) ||
    (changesVisible && Boolean(parseGitTarget(activeWorkspace?.id ?? "")));
  const logVisible = isWindowFocused && panelVisible && gitPanelMode === "log";
  const { status: gitStatus, verified: gitVerified, refresh: refreshGitStatus } = useGitStatus(
    activeWorkspace,
    pollStatus || (logVisible ? "verify" : loadOnce ? "once" : false),
  );
  const gitStatusRefreshTimeoutRef = useRef<number | null>(null);
  const activeWorkspaceIdRef = useRef<string | null>(activeWorkspace?.id ?? null);
  const activeWorkspaceRef = useRef(activeWorkspace);

  useEffect(() => {
    activeWorkspaceIdRef.current = activeWorkspace?.id ?? null;
  }, [activeWorkspace?.id]);

  useEffect(() => {
    activeWorkspaceRef.current = activeWorkspace;
  }, [activeWorkspace]);

  useEffect(() => {
    return () => {
      if (gitStatusRefreshTimeoutRef.current !== null) {
        window.clearTimeout(gitStatusRefreshTimeoutRef.current);
      }
    };
  }, [pollStatus, refreshGitStatus]);

  const queueGitStatusRefresh = useCallback(() => {
    const workspaceId = activeWorkspaceIdRef.current;
    if (!pollStatus || !workspaceId) {
      return;
    }
    if (gitStatusRefreshTimeoutRef.current !== null) {
      window.clearTimeout(gitStatusRefreshTimeoutRef.current);
    }
    gitStatusRefreshTimeoutRef.current = window.setTimeout(() => {
      gitStatusRefreshTimeoutRef.current = null;
      if (activeWorkspaceIdRef.current !== workspaceId) {
        return;
      }
      refreshGitStatus();
    }, 500);
  }, [pollStatus, refreshGitStatus]);

  const shouldLoadLocalDiffs = gitStatus.isRepository && diffUiVisible &&
    ((gitDiffPreloadEnabled && !chatBusy) || (viewerVisible && diffSource === "local" && (splitChatDiffView || Boolean(selectedDiffPath))));
  const shouldLoadDiffs =
    Boolean(activeWorkspace) &&
    (diffSource === "local" ? shouldLoadLocalDiffs : diffUiVisible);
  const shouldLoadGitLog = gitStatus.isRepository && isWindowFocused &&
    panelVisible && (gitPanelMode === "log" || (!chatBusy && gitPanelMode === "diff"));

  // Only fetch one paired patch. A project switch or commit may remove the
  // selected file while the diff viewer is still open.
  const remotePath = pairedHost && (
    gitStatus.files.some(file => file.path === selectedDiffPath)
      ? selectedDiffPath
      : gitStatus.files[0]?.path
  );
  const staged = pairedHost && gitStatus.stagedFiles.find(file => file.path === remotePath);
  const unstaged = pairedHost && gitStatus.unstagedFiles.find(file => file.path === remotePath);
  const showIndex = staged && (selectedSection === "staged" || !unstaged);
  const remoteFile = showIndex ? staged : unstaged;
  const remoteSection = showIndex ? "staged" : unstaged?.status === "?" ? "new" : "unstaged";
  const showRemoteDiff = Boolean(
    remoteFile && diffSource === "local" && viewerVisible && isWindowFocused,
  );

  const {
    diffs: gitDiffs,
    isLoading: isDiffLoading,
    error: diffError,
    refresh: refreshGitDiffs,
  } = useGitDiffs(
    activeWorkspace,
    pairedHost ? (remoteFile ? [remoteFile] : []) : gitStatus.files,
    pairedHost ? showRemoteDiff : shouldLoadLocalDiffs,
    gitDiffIgnoreWhitespaceChanges,
    remoteFile?.path,
    pairedHost ? remoteSection : undefined,
    gitStatus.diffVersion,
  );

  const {
    entries: gitLogEntries,
    total: gitLogTotal,
    ahead: gitLogAhead,
    behind: gitLogBehind,
    aheadEntries: gitLogAheadEntries,
    behindEntries: gitLogBehindEntries,
    upstream: gitLogUpstream,
    isLoading: gitLogLoading,
    error: gitLogError,
    refresh: refreshGitLog,
  } = useGitLog(gitStatus.isRepository ? activeWorkspace : null, shouldLoadGitLog);

  const {
    diffs: gitCommitDiffs,
    isLoading: gitCommitDiffsLoading,
    error: gitCommitDiffsError,
  } = useGitCommitDiffs(
    activeWorkspace,
    selectedCommitSha,
    shouldLoadDiffs && diffSource === "commit",
    gitDiffIgnoreWhitespaceChanges,
  );

  const activeDiffs =
    diffSource === "commit"
      ? gitCommitDiffs
      : diffSource === "perFile"
        ? perFileDiffs
      : diffSource === "pr"
        ? prDiffs
        : gitDiffs;
  const activeDiffLoading =
    diffSource === "commit"
      ? gitCommitDiffsLoading
      : diffSource === "perFile"
        ? false
      : diffSource === "pr"
        ? prDiffsLoading
        : isDiffLoading;
  const activeDiffError =
    diffSource === "commit"
      ? gitCommitDiffsError
      : diffSource === "perFile"
        ? null
      : diffSource === "pr"
        ? prDiffsError
        : diffError;

  const handleSelectDiff = useCallback(
    (path: string, section: "staged" | "unstaged" = "unstaged") => {
      setSelectedSection(section);
      setSelectedDiffPath(path);
      pendingDiffScrollRef.current = true;
      setCenterMode("diff");
      setGitPanelMode("diff");
      setDiffSource("local");
      setSelectedCommitSha(null);
      setSelectedPullRequest(null);
      if (isCompact) {
        setActiveTab("git");
      }
    },
    [isCompact, setActiveTab],
  );

  const handleSelectCommit = useCallback(
    (sha: string) => {
      setSelectedCommitSha(sha);
      setSelectedDiffPath(null);
      pendingDiffScrollRef.current = true;
      setCenterMode("diff");
      setGitPanelMode("log");
      setDiffSource("commit");
      setSelectedPullRequest(null);
      if (isCompact) {
        setActiveTab("git");
      }
    },
    [isCompact, setActiveTab],
  );

  const handleActiveDiffPath = useCallback((path: string) => {
    setSelectedDiffPath(path);
  }, []);

  const handleSelectPerFileDiff = useCallback(
    (path: string, section: "staged" | "unstaged" = "unstaged") => {
      setSelectedSection(section);
      setSelectedDiffPath(path);
      pendingDiffScrollRef.current = true;
      setCenterMode("diff");
      setGitPanelMode("perFile");
      setDiffSource("perFile");
      setSelectedCommitSha(null);
      setSelectedPullRequest(null);
      if (isCompact) {
        setActiveTab("git");
      }
    },
    [isCompact, setActiveTab],
  );

  const handleGitPanelModeChange = useCallback(
    (mode: GitPanelMode) => {
      setGitPanelMode(mode);
      if (mode === "perFile") {
        if (diffSource !== "perFile") {
          setSelectedDiffPath(null);
        }
        setDiffSource("perFile");
        setSelectedPullRequest(null);
        setSelectedCommitSha(null);
        return;
      }
      if (mode !== "prs") {
        if (diffSource === "pr" || diffSource === "perFile") {
          setSelectedDiffPath(null);
        }
        setDiffSource("local");
        setSelectedPullRequest(null);
      }
      if (mode !== "log") {
        if (diffSource === "commit") {
          setSelectedDiffPath(null);
          setDiffSource("local");
        }
        setSelectedCommitSha(null);
      }
    },
    [diffSource],
  );

  useEffect(() => {
    if (!selectedDiffPath) {
      pendingDiffScrollRef.current = false;
    }
  }, [selectedDiffPath]);

  useEffect(() => {
    if (!pendingDiffScrollRef.current) {
      return;
    }
    if (!selectedDiffPath) {
      return;
    }
    if (centerMode !== "diff") {
      return;
    }
    if (!activeDiffs.some((entry) => entry.path === selectedDiffPath)) {
      return;
    }
    setDiffScrollRequestId((current) => current + 1);
    pendingDiffScrollRef.current = false;
  }, [activeDiffs, centerMode, selectedDiffPath]);

  return {
    centerMode,
    setCenterMode,
    selectedDiffPath,
    setSelectedDiffPath,
    diffScrollRequestId,
    gitPanelMode,
    setGitPanelMode,
    gitDiffViewStyle,
    setGitDiffViewStyle,

    selectedPullRequest,
    setSelectedPullRequest,
    selectedCommitSha,
    setSelectedCommitSha,
    diffSource,
    setDiffSource,
    gitStatus,
    gitVerified,
    refreshGitStatus,
    queueGitStatusRefresh,
    gitDiffs,
    isDiffLoading,
    diffError,
    refreshGitDiffs,
    gitLogEntries,
    gitLogTotal,
    gitLogAhead,
    gitLogBehind,
    gitLogAheadEntries,
    gitLogBehindEntries,
    gitLogUpstream,
    gitLogLoading: gitLogLoading || (logVisible && !gitStatus.isRepository && !gitStatus.error),
    gitLogError: gitStatus.isRepository ? gitLogError : gitStatus.error,
    refreshGitLog,
    gitCommitDiffs,
    gitCommitDiffsLoading,
    gitCommitDiffsError,
    shouldLoadDiffs,
    activeDiffs,
    activeDiffLoading,
    activeDiffError,
    handleSelectDiff,
    handleSelectPerFileDiff,
    handleSelectCommit,
    handleActiveDiffPath,
    handleGitPanelModeChange,
    perFileDiffGroups,
    compactTab,
    activeWorkspaceIdRef,
    activeWorkspaceRef,
  };
}
