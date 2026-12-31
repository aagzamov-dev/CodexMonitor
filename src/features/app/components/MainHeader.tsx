import { useEffect, useMemo, useRef, useState } from "react";
import Check from "lucide-react/dist/esm/icons/check";
import Play from "lucide-react/dist/esm/icons/play";
import Copy from "lucide-react/dist/esm/icons/copy";
import Terminal from "lucide-react/dist/esm/icons/terminal";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import type { BranchInfo, OpenAppTarget, WorkspaceInfo } from "../../../types";
import type { ReactNode } from "react";
import { revealInFileManagerLabel } from "../../../utils/platformPaths";
import { BranchPicker, type GitRepositoryActions } from "../../git/components/GitRepositorySections";
import {
  MenuTrigger,
  PopoverSurface,
} from "../../design-system/components/popover/PopoverPrimitives";
import { OpenAppMenu } from "./OpenAppMenu";
import { LaunchScriptButton } from "./LaunchScriptButton";
import { LaunchScriptEntryButton } from "./LaunchScriptEntryButton";
import type { WorkspaceLaunchScriptsState } from "../hooks/useWorkspaceLaunchScripts";
import { useMenuController } from "../hooks/useMenuController";

type MainHeaderProps = {
  workspace: WorkspaceInfo;
  projectSelector?: ReactNode;
  parentName?: string | null;
  worktreeLabel?: string | null;
  disableBranchMenu?: boolean;
  parentPath?: string | null;
  worktreePath?: string | null;
  openTargets: OpenAppTarget[];
  openAppIconById: Record<string, string>;
  selectedOpenAppId: string;
  onSelectOpenAppId: (id: string) => void;
  branchName: string;
  branchVerified?: boolean;
  branchActions?: Pick<GitRepositoryActions, "worktrees" | "onRefresh" | "branchError" | "onOpenRemote" | "targets">;
  onFetch?: () => Promise<void>;
  fetchLoading?: boolean;
  branches: BranchInfo[];
  onCheckoutBranch: (name: string) => Promise<void> | void;
  onCreateBranch: (name: string) => Promise<void> | void;
  canCopyThread?: boolean;
  onCopyThread?: (full?: boolean) => void | Promise<void>;
  onToggleTerminal: () => void;
  isTerminalOpen: boolean;
  showTerminalButton?: boolean;
  showWorkspaceTools?: boolean;
  extraActionsNode?: ReactNode;
  launchScript?: string | null;
  launchScriptEditorOpen?: boolean;
  launchScriptDraft?: string;
  launchScriptSaving?: boolean;
  launchScriptError?: string | null;
  onRunLaunchScript?: () => void;
  onOpenLaunchScriptEditor?: () => void;
  onCloseLaunchScriptEditor?: () => void;
  onLaunchScriptDraftChange?: (value: string) => void;
  onSaveLaunchScript?: () => void;
  launchScriptsState?: WorkspaceLaunchScriptsState;
  worktreeRename?: {
    name: string;
    error: string | null;
    notice: string | null;
    isSubmitting: boolean;
    isDirty: boolean;
    upstream?: {
      oldBranch: string;
      newBranch: string;
      error: string | null;
      isSubmitting: boolean;
      onConfirm: () => void;
    } | null;
    onFocus: () => void;
    onChange: (value: string) => void;
    onCancel: () => void;
    onCommit: () => void;
  };
};

export function MainHeader({
  workspace,
  projectSelector,
  parentName = null,
  worktreeLabel = null,
  disableBranchMenu = false,
  parentPath = null,
  worktreePath = null,
  openTargets,
  openAppIconById,
  selectedOpenAppId,
  onSelectOpenAppId,
  branchName,
  branchVerified = true, branchActions, onFetch, fetchLoading,
  branches,
  onCheckoutBranch,
  onCreateBranch,
  canCopyThread = false,
  onCopyThread,
  onToggleTerminal,
  isTerminalOpen,
  showTerminalButton = true,
  showWorkspaceTools = true,
  extraActionsNode,
  launchScript = null,
  launchScriptEditorOpen = false,
  launchScriptDraft = "",
  launchScriptSaving = false,
  launchScriptError = null,
  onRunLaunchScript,
  onOpenLaunchScriptEditor,
  onCloseLaunchScriptEditor,
  onLaunchScriptDraftChange,
  onSaveLaunchScript,
  launchScriptsState,
  worktreeRename,
}: MainHeaderProps) {
  const [copyFeedback, setCopyFeedback] = useState(false);
  const copyTimeoutRef = useRef<number | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameConfirmRef = useRef<HTMLButtonElement | null>(null);
  const renameOnCancel = worktreeRename?.onCancel;
  const scriptsMenu = useMenuController({
    onDismiss: () => {
      if (launchScriptEditorOpen) onCloseLaunchScriptEditor?.();
      if (launchScriptsState?.newEditorOpen) launchScriptsState.onCloseNew();
      if (launchScriptsState?.editorOpenId) launchScriptsState.onCloseEditor();
    },
  });
  const branchMenu = useMenuController();
  const infoMenu = useMenuController();
  const { isOpen: menuOpen, setOpen: setMenuOpen, containerRef: menuRef } = branchMenu;
  const { isOpen: infoOpen, containerRef: infoRef } = infoMenu;

  const resolvedWorktreePath = worktreePath ?? workspace.path;
  const relativeWorktreePath = useMemo(() => {
    if (!parentPath) {
      return resolvedWorktreePath;
    }
    return resolvedWorktreePath.startsWith(`${parentPath}/`)
      ? resolvedWorktreePath.slice(parentPath.length + 1)
      : resolvedWorktreePath;
  }, [parentPath, resolvedWorktreePath]);
  const cdCommand = useMemo(
    () => `cd "${relativeWorktreePath}"`,
    [relativeWorktreePath],
  );

  useEffect(() => {
    if (!infoOpen && renameOnCancel) {
      renameOnCancel();
    }
  }, [infoOpen, renameOnCancel]);

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) {
        window.clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  const handleCopyClick = async (event: React.MouseEvent<HTMLButtonElement>) => {
    if (!onCopyThread) {
      return;
    }
    try {
      await onCopyThread(event.shiftKey);
      setCopyFeedback(true);
      if (copyTimeoutRef.current) {
        window.clearTimeout(copyTimeoutRef.current);
      }
      copyTimeoutRef.current = window.setTimeout(() => {
        setCopyFeedback(false);
      }, 1200);
    } catch {
      // Errors are handled upstream in the copy handler.
    }
  };

  const launchButton = showWorkspaceTools &&
    onRunLaunchScript &&
    onOpenLaunchScriptEditor &&
    onCloseLaunchScriptEditor &&
    onLaunchScriptDraftChange &&
    onSaveLaunchScript && (
      <LaunchScriptButton
        launchScript={launchScript}
        editorOpen={launchScriptEditorOpen}
        draftScript={launchScriptDraft}
        isSaving={launchScriptSaving}
        error={launchScriptError}
        onRun={() => {
          scriptsMenu.close();
          onRunLaunchScript();
        }}
        onOpenEditor={() => {
          scriptsMenu.close();
          onOpenLaunchScriptEditor();
        }}
        onCloseEditor={onCloseLaunchScriptEditor}
        onDraftChange={onLaunchScriptDraftChange}
        onSave={onSaveLaunchScript}
        showNew={Boolean(launchScriptsState)}
        newEditorOpen={launchScriptsState?.newEditorOpen}
        newDraftScript={launchScriptsState?.newDraftScript}
        newDraftIcon={launchScriptsState?.newDraftIcon}
        newDraftLabel={launchScriptsState?.newDraftLabel}
        newError={launchScriptsState?.newError ?? null}
        onOpenNew={launchScriptsState?.onOpenNew}
        onCloseNew={launchScriptsState?.onCloseNew}
        onNewDraftChange={launchScriptsState?.onNewDraftScriptChange}
        onNewDraftIconChange={launchScriptsState?.onNewDraftIconChange}
        onNewDraftLabelChange={launchScriptsState?.onNewDraftLabelChange}
        onCreateNew={launchScriptsState?.onCreateNew}
      />
    );

  return (
    <header className="main-header" data-tauri-drag-region>
      <div className="workspace-header">
        <div className="workspace-title-line">
          {projectSelector ?? <span className="workspace-title" title={parentName || workspace.name}>
            {parentName ? parentName : workspace.name}
          </span>}
          {(branchName || disableBranchMenu) && (
            <span className="workspace-separator" aria-hidden>
              ›
            </span>
          )}
          {disableBranchMenu ? (
            <div className="workspace-branch-static-row" ref={infoRef}>
              <MenuTrigger
                isOpen={infoOpen}
                popupRole="dialog"
                className="workspace-branch-static-button"
                onClick={infoMenu.toggle}
                data-tauri-drag-region="false"
                title={worktreeLabel || branchName || "Worktree info"}
                aria-label="Worktree info"
              >
                <span className="workspace-branch">{worktreeLabel || branchName}</span>
              </MenuTrigger>
              {infoOpen && (
                <PopoverSurface className="worktree-info-popover" role="dialog">
                  {worktreeRename && (
                    <div className="worktree-info-rename">
                      <span className="worktree-info-label">Name</span>
                      <div className="worktree-info-command">
                        <input
                          ref={renameInputRef}
                          className="worktree-info-input"
                          value={worktreeRename.name}
                          onFocus={() => {
                            worktreeRename.onFocus();
                            renameInputRef.current?.select();
                          }}
                          onChange={(event) => worktreeRename.onChange(event.target.value)}
                          onBlur={(event) => {
                            const nextTarget = event.relatedTarget as Node | null;
                            if (
                              renameConfirmRef.current &&
                              nextTarget &&
                              renameConfirmRef.current.contains(nextTarget)
                            ) {
                              return;
                            }
                            if (!worktreeRename.isSubmitting && worktreeRename.isDirty) {
                              worktreeRename.onCommit();
                            }
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") {
                              event.preventDefault();
                              if (!worktreeRename.isSubmitting) {
                                worktreeRename.onCancel();
                              }
                            }
                            if (event.key === "Enter" && !worktreeRename.isSubmitting) {
                              event.preventDefault();
                              worktreeRename.onCommit();
                            }
                          }}
                          data-tauri-drag-region="false"
                          disabled={worktreeRename.isSubmitting}
                        />
                        <button
                          type="button"
                          className="icon-button worktree-info-confirm"
                          ref={renameConfirmRef}
                          onClick={() => worktreeRename.onCommit()}
                          disabled={
                            worktreeRename.isSubmitting || !worktreeRename.isDirty
                          }
                          aria-label="Confirm rename"
                          title="Confirm rename"
                        >
                          <Check aria-hidden />
                        </button>
                      </div>
                      {worktreeRename.error && (
                        <div className="worktree-info-error">{worktreeRename.error}</div>
                      )}
                      {worktreeRename.notice && (
                        <span className="worktree-info-subtle">
                          {worktreeRename.notice}
                        </span>
                      )}
                      {worktreeRename.upstream && (
                        <div className="worktree-info-upstream">
                          <span className="worktree-info-subtle">
                            Do you want to update the upstream branch to{" "}
                            <strong>{worktreeRename.upstream.newBranch}</strong>?
                          </span>
                          <button
                            type="button"
                            className="ghost worktree-info-upstream-button"
                            onClick={worktreeRename.upstream.onConfirm}
                            disabled={worktreeRename.upstream.isSubmitting}
                          >
                            Update upstream
                          </button>
                          {worktreeRename.upstream.error && (
                            <div className="worktree-info-error">
                              {worktreeRename.upstream.error}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  <div className="worktree-info-title">Worktree</div>
                  <div className="worktree-info-row">
                    <span className="worktree-info-label">
                      Terminal{parentPath ? " (repo root)" : ""}
                    </span>
                    <div className="worktree-info-command">
                      <code className="worktree-info-code">
                        {cdCommand}
                      </code>
                      <button
                        type="button"
                        className="worktree-info-copy"
                        onClick={async () => {
                          await navigator.clipboard.writeText(cdCommand);
                        }}
                        data-tauri-drag-region="false"
                        aria-label="Copy command"
                        title="Copy command"
                      >
                        <Copy aria-hidden />
                      </button>
                    </div>
                    <span className="worktree-info-subtle">
                      Open this worktree in your terminal.
                    </span>
                  </div>
                  <div className="worktree-info-row">
                    <span className="worktree-info-label">Reveal</span>
                    <button
                      type="button"
                      className="worktree-info-reveal"
                      onClick={async () => {
                        await revealItemInDir(resolvedWorktreePath);
                      }}
                      data-tauri-drag-region="false"
                    >
                      {revealInFileManagerLabel()}
                    </button>
                  </div>
                </PopoverSurface>
              )}
            </div>
          ) : branchName ? (
            <div className="workspace-branch-menu" ref={menuRef}>
              <MenuTrigger
                isOpen={menuOpen}
                className="workspace-branch-button"
                title={branchName}
                disabled={!branchVerified}
                onClick={() => { if (!menuOpen) branchActions?.onRefresh(); branchMenu.toggle(); }}
                data-tauri-drag-region="false"
              >
                <span className="workspace-branch">{branchName}</span>
                <span className="workspace-branch-caret" aria-hidden>
                  ›
                </span>
              </MenuTrigger>
              {menuOpen && branchVerified && (
                <PopoverSurface
                  className="workspace-branch-dropdown git-toolbar-menu"
                  role="menu"
                  data-tauri-drag-region="false"
                >
                  <BranchPicker key={branchActions?.targets?.currentPath ?? workspace.id}
                    branches={branches} branchName={branchName} worktrees={branchActions?.worktrees ?? []}
                    branchError={branchActions?.branchError} onOpenRemote={branchActions?.onOpenRemote}
                    onFetch={onFetch} fetchLoading={fetchLoading}
                    onCheckout={async name => { await onCheckoutBranch(name); }}
                    onCreateBranch={async name => { await onCreateBranch(name); }}
                    close={() => setMenuOpen(false)} />
                </PopoverSurface>
              )}
            </div>
          ) : null}
        </div>
      </div>
      <div className="main-header-actions">
        {launchButton && launchScriptsState && launchScriptsState.launchScripts.length > 0 && !launchScriptEditorOpen ? (
          <div className="launch-script-overflow" ref={scriptsMenu.containerRef}>
            <MenuTrigger
              className="ghost main-header-action"
              aria-label="Launch scripts"
              title="Launch scripts"
              isOpen={scriptsMenu.isOpen}
              popupRole="dialog"
              onClick={scriptsMenu.toggle}
              onContextMenu={(event) => {
                event.preventDefault();
                scriptsMenu.close();
                onOpenLaunchScriptEditor?.();
              }}
              data-tauri-drag-region="false"
            >
              <Play size={14} aria-hidden />
            </MenuTrigger>
            {scriptsMenu.isOpen && (
              <PopoverSurface className="launch-script-cluster" role="dialog" aria-label="Launch scripts">
                {launchButton}
                {launchScriptsState.launchScripts.map((entry) => (
                  <LaunchScriptEntryButton
                    key={entry.id}
                    entry={entry}
                    editorOpen={launchScriptsState.editorOpenId === entry.id}
                    draftScript={launchScriptsState.draftScript}
                    draftIcon={launchScriptsState.draftIcon}
                    draftLabel={launchScriptsState.draftLabel}
                    isSaving={launchScriptsState.isSaving}
                    error={launchScriptsState.errorById[entry.id] ?? null}
                    onRun={() => {
                      scriptsMenu.close();
                      launchScriptsState.onRunScript(entry.id);
                    }}
                    onOpenEditor={() => launchScriptsState.onOpenEditor(entry.id)}
                    onCloseEditor={launchScriptsState.onCloseEditor}
                    onDraftChange={launchScriptsState.onDraftScriptChange}
                    onDraftIconChange={launchScriptsState.onDraftIconChange}
                    onDraftLabelChange={launchScriptsState.onDraftLabelChange}
                    onSave={launchScriptsState.onSaveScript}
                    onDelete={launchScriptsState.onDeleteScript}
                  />
                ))}
              </PopoverSurface>
            )}
          </div>
        ) : launchButton}
        {showWorkspaceTools ? (
          <OpenAppMenu
            path={resolvedWorktreePath}
            openTargets={openTargets}
            selectedOpenAppId={selectedOpenAppId}
            onSelectOpenAppId={onSelectOpenAppId}
            iconById={openAppIconById}
          />
        ) : null}
        {showTerminalButton && (
          <button
            type="button"
            className={`ghost main-header-action ds-tooltip-trigger${isTerminalOpen ? " is-active" : ""}`}
            onClick={onToggleTerminal}
            data-tauri-drag-region="false"
            aria-label="Toggle terminal panel"
            title="Terminal"
            data-tooltip="Terminal"
            data-tooltip-placement="bottom"
          >
            <Terminal size={14} aria-hidden />
          </button>
        )}
        <button
          type="button"
          className={`ghost main-header-action ds-tooltip-trigger${copyFeedback ? " is-copied" : ""}`}
          onClick={handleCopyClick}
          disabled={!canCopyThread || !onCopyThread}
          data-tauri-drag-region="false"
          aria-label="Copy context"
          title="Copy context · Shift-click for full thread"
          data-tooltip="Copy context · Shift-click for full thread"
          data-tooltip-placement="bottom"
        >
          <span className="main-header-icon" aria-hidden>
            <Copy className="main-header-icon-copy" size={14} />
            <Check className="main-header-icon-check" size={14} />
          </span>
        </button>
        {extraActionsNode}
      </div>
    </header>
  );
}
