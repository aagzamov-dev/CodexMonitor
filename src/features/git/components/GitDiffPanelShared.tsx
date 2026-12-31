import Folder from "lucide-react/dist/esm/icons/folder";
import { getFileTypeIconUrl } from "@/utils/fileTypeIcons";
import { fileRows, type TreeRow } from "./gitFileTree";
import ListTree from "lucide-react/dist/esm/icons/list-tree";
import List from "lucide-react/dist/esm/icons/list";
import type { GitLogEntry } from "../../../types";
import ChevronRight from "lucide-react/dist/esm/icons/chevron-right";
import { useMemo, useLayoutEffect, useRef, useState, type ReactNode, type MouseEvent as ReactMouseEvent } from "react";
import Check from "lucide-react/dist/esm/icons/check";
import Minus from "lucide-react/dist/esm/icons/minus";
import Plus from "lucide-react/dist/esm/icons/plus";
import RotateCcw from "lucide-react/dist/esm/icons/rotate-ccw";
import Upload from "lucide-react/dist/esm/icons/upload";
import X from "lucide-react/dist/esm/icons/x";
import { MagicSparkleIcon } from "../../shared/components/MagicSparkleIcon";
import { formatRelativeTime } from "../../../utils/time";
import {
  getStatusClass,
  getStatusSymbol,
  splitNameAndExtension,
  splitPath,
} from "./GitDiffPanel.utils";

export type DiffFile = {
  isBinary?: boolean;
  path: string;
  status: string;
  additions: number;
  deletions: number;
};

export type SidebarErrorAction = {
  label: string;
  onAction: () => void | Promise<void>;
  disabled?: boolean;
  loading?: boolean;
};

type CommitButtonProps = {
  commitMessage: string;
  hasStagedFiles: boolean;
  hasUnstagedFiles: boolean;
  commitLoading: boolean;
  onCommit?: () => void | Promise<void>;
};

export function CommitButton({
  commitMessage,
  hasStagedFiles,
  hasUnstagedFiles,
  commitLoading,
  onCommit,
}: CommitButtonProps) {
  const hasMessage = commitMessage.trim().length > 0;
  const hasChanges = hasStagedFiles || hasUnstagedFiles;
  const canCommit = Boolean(onCommit) && hasMessage && hasChanges && !commitLoading;

  const handleCommit = () => {
    if (canCommit) {
      void onCommit?.();
    }
  };

  return (
    <div className="commit-button-container">
      <button
        type="button"
        className="commit-button"
        aria-label={commitLoading ? "Committing..." : "Commit"}
        onClick={handleCommit}
        disabled={!canCommit}
        title={
          !hasMessage
            ? "Enter a commit message"
            : !hasChanges
              ? "No changes to commit"
              : hasStagedFiles
                ? "Commit staged changes"
                : "Commit all unstaged changes"
        }
      >
        {commitLoading ? (
          <span className="commit-button-spinner" aria-hidden />
        ) : (
          <svg
            width={14}
            height={14}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d="M20 6 9 17l-5-5" />
          </svg>
        )}
      </button>
    </div>
  );
}

type SidebarErrorProps = {
  variant?: "diff" | "commit";
  message: string;
  action?: SidebarErrorAction | null;
  onDismiss: () => void;
};

export function SidebarError({
  variant = "diff",
  message,
  action,
  onDismiss,
}: SidebarErrorProps) {
  return (
    <div className={`sidebar-error sidebar-error-${variant}`}>
      <div className="sidebar-error-body">
        <div className={variant === "commit" ? "commit-message-error" : "diff-error"}>
          {message}
        </div>
        {action && (
          <button
            type="button"
            className="ghost sidebar-error-action"
            onClick={() => void action.onAction()}
            disabled={action.disabled || action.loading}
          >
            {action.loading && <span className="commit-button-spinner" aria-hidden />}
            <span>{action.label}</span>
          </button>
        )}
      </div>
      <button
        type="button"
        className="ghost icon-button sidebar-error-dismiss"
        onClick={onDismiss}
        aria-label="Dismiss error"
        title="Dismiss error"
      >
        <X size={12} aria-hidden />
      </button>
    </div>
  );
}

type DiffFileRowProps = {
  file: DiffFile;
  isSelected: boolean;
  isActive: boolean;
  section: "staged" | "unstaged";
  onClick: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onKeySelect: () => void;
  onContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onStageFile?: (path: string) => Promise<void> | void;
  onUnstageFile?: (path: string) => Promise<void> | void;
  onDiscardFile?: (path: string) => Promise<void> | void;
};

function DiffFileRow({
  file,
  isSelected,
  isActive,
  section,
  onClick,
  onKeySelect,
  onContextMenu,
  onStageFile,
  onUnstageFile,
  onDiscardFile,
}: DiffFileRowProps) {
  const { name, dir } = splitPath(file.path);
  const { base, extension } = splitNameAndExtension(name);
  const statusSymbol = getStatusSymbol(file.status);
  const statusClass = getStatusClass(file.status);
  const showStage = section === "unstaged" && Boolean(onStageFile);
  const showUnstage = section === "staged" && Boolean(onUnstageFile);
  const showDiscard = section === "unstaged" && Boolean(onDiscardFile);

  return (
    <div
      className={`diff-row ${isActive ? "active" : ""} ${isSelected ? "selected" : ""}`}
      role="button"
      title={file.isBinary ? file.path + " · Binary" : `${file.path} · +${file.additions} / −${file.deletions}`}
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onKeySelect();
        }
      }}
      onContextMenu={onContextMenu}
    >
      <img className="git-file-type" src={getFileTypeIconUrl(file.path)} alt="" />
      <div className="diff-file">
        <div className="diff-path">
          <span className="diff-name">
            <span className="diff-name-base">{base}</span>
            {extension && <span className="diff-name-ext">.{extension}</span>}
          </span>
        </div>
        {dir && <div className="diff-dir">{dir}</div>}
      </div>
      <div className="diff-row-meta">
        <span className={`diff-icon ${statusClass}`} title={file.status}>{statusSymbol}</span>
        {file.isBinary ? <span className="diff-counts-inline">Binary</span> : <span className="diff-counts-inline" aria-label={`+${file.additions} -${file.deletions}`}>
          <span className="diff-add">+{file.additions}</span>
          <span className="diff-sep">/</span>
          <span className="diff-del">-{file.deletions}</span>
        </span>}
        <div className="diff-row-actions" role="group" aria-label="File actions">
          {showStage && (
            <button
              type="button"
              className="diff-row-action diff-row-action--stage ds-tooltip-trigger"
              onClick={(event) => {
                event.stopPropagation();
                void onStageFile?.(file.path);
              }}
              data-tooltip="Stage Changes"
              data-tooltip-align="end"
              aria-label="Stage file"
            >
              <Plus size={12} aria-hidden />
            </button>
          )}
          {showUnstage && (
            <button
              type="button"
              className="diff-row-action diff-row-action--unstage ds-tooltip-trigger"
              onClick={(event) => {
                event.stopPropagation();
                void onUnstageFile?.(file.path);
              }}
              data-tooltip="Unstage Changes"
              data-tooltip-align="end"
              aria-label="Unstage file"
            >
              <Minus size={12} aria-hidden />
            </button>
          )}
          {showDiscard && (
            <button
              type="button"
              className="diff-row-action diff-row-action--discard ds-tooltip-trigger"
              onClick={(event) => {
                event.stopPropagation();
                void onDiscardFile?.(file.path);
              }}
              data-tooltip="Discard Changes"
              data-tooltip-align="end"
              aria-label="Discard changes"
            >
              <RotateCcw size={12} aria-hidden />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

type DiffSectionProps = {
  tree: boolean;
  onToggleLayout: () => void;
  title: string;
  files: DiffFile[];
  section: "staged" | "unstaged";
  selectedFiles: Set<string>;
  selectedPath: string | null;
  onSelectFile?: (path: string, section?: "staged" | "unstaged") => void;
  onStageAllChanges?: () => Promise<void> | void;
  onUnstageAllChanges?: () => Promise<void> | void;
  onStageFile?: (path: string) => Promise<void> | void;
  onUnstageFile?: (path: string) => Promise<void> | void;
  onDiscardFile?: (path: string) => Promise<void> | void;
  onDiscardFiles?: (paths: string[]) => Promise<void> | void;
  onReviewUncommittedChanges?: () => Promise<void> | void;
  showWorktreeApplyAction?: boolean;
  worktreeApplyTitle?: string | null;
  worktreeApplyLoading?: boolean;
  worktreeApplySuccess?: boolean;
  onApplyWorktreeChanges?: () => Promise<void> | void;
  onFileClick: (
    event: ReactMouseEvent<HTMLDivElement>,
    path: string,
    section: "staged" | "unstaged",
  ) => void;
  onShowFileMenu: (
    event: ReactMouseEvent<HTMLDivElement>,
    path: string,
    section: "staged" | "unstaged",
  ) => void;
};


const OVERSCAN = 10;

// Both sections share the panel scroller. A section can move when its sibling collapses.
function WindowedFiles<T extends {path:string}>({ files, children, rowHeight }: {
  rowHeight: number;
  files: T[];
  children: (file: T) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: OVERSCAN });
  useLayoutEffect(() => {
    const rows = ref.current;
    const panel = rows?.closest(".diff-list");
    if (!rows || !panel) return;
    const update = () => {
      const viewport = panel.getBoundingClientRect();
      const top = rows.getBoundingClientRect().top;
      const start = Math.max(0, Math.floor((viewport.top - top) / rowHeight) - OVERSCAN);
      const end = Math.max(0, Math.ceil((viewport.bottom - top) / rowHeight) + OVERSCAN);
      setRange(prev => prev.start === start && prev.end === end ? prev : { start, end });
    };
    update();
    panel.addEventListener("scroll", update, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(panel);
    for (const child of Array.from(panel.children)) observer?.observe(child);
    return () => {
      panel.removeEventListener("scroll", update);
      observer?.disconnect();
    };
  }, [files, rowHeight]);

  return (
    <div ref={ref} className="diff-section-list diff-section-window" style={{ height: files.length * rowHeight }}>
      <div style={{ transform: `translateY(${Math.min(range.start, files.length) * rowHeight}px)` }}>
        {files.slice(range.start, range.end).map(file => (
          <div key={file.path} style={{ height: rowHeight }}>{children(file)}</div>
        ))}
      </div>
    </div>
  );
}

export function DiffSection({
  tree,
  onToggleLayout,
  title,
  files,
  section,
  selectedFiles,
  selectedPath,
  onSelectFile,
  onStageAllChanges,
  onUnstageAllChanges,
  onStageFile,
  onUnstageFile,
  onDiscardFile,
  onDiscardFiles,
  onReviewUncommittedChanges,
  showWorktreeApplyAction = false,
  worktreeApplyTitle = null,
  worktreeApplyLoading = false,
  worktreeApplySuccess = false,
  onApplyWorktreeChanges,
  onFileClick,
  onShowFileMenu,
}: DiffSectionProps) {
  const [expanded, setExpanded] = useState(true);
  const totals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const file of files) {
      additions += file.additions;
      deletions += file.deletions;
    }
    return { additions, deletions };
  }, [files]);
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const rows = useMemo(() => tree && expanded ? fileRows(files,folded) : null, [tree,expanded,files,folded]);

  const canStageAll =
    section === "unstaged" &&
    (Boolean(onStageAllChanges) || Boolean(onStageFile)) &&
    files.length > 0;
  const canUnstageAll = section === "staged" && Boolean(onUnstageAllChanges) && files.length > 0;
  const canDiscardAll = section === "unstaged" && Boolean(onDiscardFiles) && files.length > 0;
  const canReviewUncommitted =
    section === "unstaged" &&
    Boolean(onReviewUncommittedChanges) &&
    files.length > 0;
  const canApplyWorktree =
    showWorktreeApplyAction && Boolean(onApplyWorktreeChanges) && files.length > 0;
  const showSectionActions =
    canApplyWorktree || canStageAll || canUnstageAll || canDiscardAll || canReviewUncommitted;

  const renderFile = (file: DiffFile) => {
    const isSelected = selectedFiles.size > 1 && selectedFiles.has(file.path);
    const isActive = selectedPath === file.path;
    return (
      <DiffFileRow
        key={`${section}-${file.path}`}
        file={file}
        isSelected={isSelected}
        isActive={isActive}
        section={section}
        onClick={(event) => onFileClick(event, file.path, section)}
        onKeySelect={() => onSelectFile?.(file.path, section)}
        onContextMenu={(event) => onShowFileMenu(event, file.path, section)}
        onStageFile={onStageFile}
        onUnstageFile={onUnstageFile}
        onDiscardFile={onDiscardFile}
      />
    );
  };

  const renderTree = ({file,path,depth}:TreeRow) => (
    <div key={path} className="git-tree-item" style={{paddingInlineStart:Math.min(depth,8)*10}}>
      {file ? renderFile(file) : (
        <button type="button" className="git-reference-row" aria-expanded={!folded.has(path)}
          title={path} onClick={()=>setFolded(previous=>{
            const next = new Set(previous);
            if (next.has(path)) next.delete(path);
            else next.add(path);
            return next;
          })}>
          <ChevronRight size={13} aria-hidden /><Folder size={14} aria-hidden /> <span>{path.slice(0,-1).split("/").pop()}</span>
        </button>
      )}
    </div>
  );

  return (
    <div className="diff-section">
      <div className="diff-section-title diff-section-title--row">
        <button
          type="button"
          className="diff-section-heading"
          aria-label={title}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronRight size={14} aria-hidden />
          <span className="diff-section-label">{title}</span>
          <span className="diff-section-count">{files.length}</span>
        </button>
        <span className="git-change-totals" aria-label={`${totals.additions} additions, ${totals.deletions} deletions`}>
          <span className="diff-add">+{totals.additions}</span>
          <span className="diff-del">−{totals.deletions}</span>
        </span>
        <button type="button" className="diff-row-action" aria-label={tree ? "Show as list" : "Show as tree"}
          title={tree ? "Show as list" : "Show as tree"} onClick={onToggleLayout}>
          {tree ? <List size={14} /> : <ListTree size={14} />}
        </button>
        {showSectionActions && (
          <div className="diff-section-actions" role="group" aria-label={`${title} actions`}>
            {canApplyWorktree && (
              <button
                type="button"
                className="diff-row-action diff-row-action--apply ds-tooltip-trigger"
                onClick={() => {
                  void onApplyWorktreeChanges?.();
                }}
                disabled={worktreeApplyLoading || worktreeApplySuccess}
                data-tooltip={worktreeApplyTitle ?? "Apply changes to parent workspace"}
                data-tooltip-align="end"
                aria-label="Apply worktree changes"
              >
                <WorktreeApplyIcon success={worktreeApplySuccess} />
              </button>
            )}
            {canReviewUncommitted && (
              <button
                type="button"
                className="diff-row-action diff-row-action--review ds-tooltip-trigger"
                onClick={() => {
                  void onReviewUncommittedChanges?.();
                }}
                data-tooltip="Review Uncommitted Changes"
                data-tooltip-align="end"
                aria-label="Review uncommitted changes"
              >
                <MagicSparkleIcon size={12} />
              </button>
            )}
            {canStageAll && (
              <button
                type="button"
                className="diff-row-action diff-row-action--stage ds-tooltip-trigger"
                onClick={() => {
                  if (onStageAllChanges) {
                    void onStageAllChanges();
                    return;
                  }
                  void (async () => {
                    for (const { path } of files) {
                      await onStageFile?.(path);
                    }
                  })();
                }}
                data-tooltip="Stage All Changes"
                data-tooltip-align="end"
                aria-label="Stage all changes"
              >
                <Plus size={12} aria-hidden />
              </button>
            )}
            {canUnstageAll && (
              <button
                type="button"
                className="diff-row-action diff-row-action--unstage ds-tooltip-trigger"
                onClick={() => {
                  void onUnstageAllChanges?.();
                }}
                data-tooltip="Unstage All Changes"
                data-tooltip-align="end"
                aria-label="Unstage all changes"
              >
                <Minus size={12} aria-hidden />
              </button>
            )}
            {canDiscardAll && (
              <button
                type="button"
                className="diff-row-action diff-row-action--discard ds-tooltip-trigger"
                onClick={() => {
                  void onDiscardFiles?.(files.map(file => file.path));
                }}
                data-tooltip="Discard All Changes"
                data-tooltip-align="end"
                aria-label="Discard all changes"
              >
                <RotateCcw size={12} aria-hidden />
              </button>
            )}
          </div>
        )}
      </div>
      {rows && (rows.length > 150 ? <WindowedFiles files={rows} rowHeight={26}>{renderTree}</WindowedFiles>
        : <div className="diff-section-list">{rows.map(renderTree)}</div>)}
      {expanded && !tree && (files.length > 150 ? (
        <WindowedFiles files={files} rowHeight={44}>{renderFile}</WindowedFiles>
      ) : (
        <div className="diff-section-list">{files.map(renderFile)}</div>
      ))}
    </div>
  );
}

type GitLogEntryRowProps = {
  entry: GitLogEntry;
  isSelected: boolean;
  compact?: boolean;
  onSelect?: (entry: GitLogEntry) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLDivElement>) => void;
};

export function GitLogEntryRow({
  entry,
  isSelected,
  compact = false,
  onSelect,
  onContextMenu,
}: GitLogEntryRowProps) {
  return (
    <div
      className={`git-log-entry ${compact ? "git-log-entry-compact" : ""} ${isSelected ? "active" : ""}`}
      onClick={() => onSelect?.(entry)}
      onContextMenu={onContextMenu}
      role="button"
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect?.(entry);
        }
      }}
    >
      <div className="git-log-summary">{entry.summary || "No message"}</div>
      <div className="git-log-meta">
        <span className="git-log-sha">{entry.sha.slice(0, 7)}</span>
        <span className="git-log-sep">·</span>
        <span className="git-log-author">{entry.author || "Unknown"}</span>
        <span className="git-log-sep">·</span>
        <span className="git-log-date">{formatRelativeTime(entry.timestamp * 1000)}</span>
      </div>
    </div>
  );
}

export function WorktreeApplyIcon({ success }: { success: boolean }) {
  if (success) {
    return <Check size={12} aria-hidden />;
  }
  return <Upload size={12} aria-hidden />;
}
