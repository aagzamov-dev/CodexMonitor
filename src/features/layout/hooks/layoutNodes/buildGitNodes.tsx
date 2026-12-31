import { pairedHost } from "@services/pairedHost";
import { FileTreePanel } from "../../../files/components/FileTreePanel";
import { GitDiffPanel } from "../../../git/components/GitDiffPanel";
import { GitDiffViewer } from "../../../git/components/GitDiffViewer";
import { PromptPanel } from "../../../prompts/components/PromptPanel";
import type {
  LayoutGitSurface,
  LayoutNodesResult,
} from "./types";

export type GitLayoutNodesOptions = LayoutGitSurface;

type GitLayoutNodes = Pick<LayoutNodesResult, "gitDiffPanelNode" | "gitDiffViewerNode">;

function resolveGitDiffStyle({
  isPhone,
  splitChatDiffView,
  centerMode,
  userPreference,
}: {
  isPhone: boolean;
  splitChatDiffView: boolean;
  centerMode: GitLayoutNodesOptions["diffViewProps"]["centerMode"];
  userPreference: GitLayoutNodesOptions["diffViewProps"]["gitDiffViewStyle"];
}): GitLayoutNodesOptions["diffViewProps"]["gitDiffViewStyle"] {
  const shouldForceSingleColumn =
    isPhone || (splitChatDiffView && centerMode === "chat");
  return shouldForceSingleColumn ? "unified" : userPreference;
}

function buildGitDiffPanelNode(options: GitLayoutNodesOptions) {
  const selectedDiffPath =
    options.diffViewProps.centerMode === "diff"
      ? options.gitDiffViewerProps.selectedPath
      : null;

  if (options.filePanelMode === "files" && options.fileTreeProps) {
    return <FileTreePanel {...options.fileTreeProps} />;
  }
  if (options.filePanelMode === "prompts") {
    return <PromptPanel {...options.promptPanelProps} />;
  }
  return (
    <GitDiffPanel
      key={options.gitDiffPanelProps.repository?.targets?.workspace?.id}
      {...options.gitDiffPanelProps}
      {...(pairedHost && {
        allowPublish: true,
        onSync: undefined,
        onRevertFile: undefined,
        onRevertAllChanges: undefined,
        onInitGitRepo: undefined,
        onGenerateCommitMessage: undefined,
        onReviewUncommittedChanges: undefined,
        onApplyWorktreeChanges: undefined,
        onPickGitRoot: undefined,
      })}
      selectedPath={selectedDiffPath}
    />
  );
}

function buildGitDiffViewerNode(options: GitLayoutNodesOptions) {
  return (
    <GitDiffViewer
      {...options.gitDiffViewerProps}
      {...(pairedHost && { canRevert: false, onRevertFile: undefined })}
      diffStyle={resolveGitDiffStyle({
        isPhone: options.diffViewProps.isPhone,
        splitChatDiffView: options.diffViewProps.splitChatDiffView,
        centerMode: options.diffViewProps.centerMode,
        userPreference: options.diffViewProps.gitDiffViewStyle,
      })}
    />
  );
}

export function buildGitNodes(options: GitLayoutNodesOptions): GitLayoutNodes {
  return {
    gitDiffPanelNode: buildGitDiffPanelNode(options),
    gitDiffViewerNode: buildGitDiffViewerNode(options),
  };
}
