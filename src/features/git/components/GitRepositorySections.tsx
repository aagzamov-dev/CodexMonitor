import type { ChatTargets } from "./ChatRepositories";
import { useState, type ReactNode } from "react";
import Check from "lucide-react/dist/esm/icons/check";
import ChevronRight from "lucide-react/dist/esm/icons/chevron-right";
import FolderGit2 from "lucide-react/dist/esm/icons/folder-git-2";
import GitBranch from "lucide-react/dist/esm/icons/git-branch";
import Plus from "lucide-react/dist/esm/icons/plus";
import type { BranchInfo, GitWorktreeInfo } from "@/types";
import { pushErrorToast } from "@/services/toasts";
import { normalizeRootPath, splitPath } from "./GitDiffPanel.utils";

export type GitRepositoryActions = {
  targets?: ChatTargets;
  branches: BranchInfo[];
  worktrees: GitWorktreeInfo[];
  onRefresh: () => void;
  onCheckout?: (name: string) => Promise<void>;
  onOpenWorktree: (path: string) => void;
  onAddWorktree?: () => void;
};

function ReferenceSection({ title, count, onRefresh, onAdd, children }: {
  title: string;
  count: number;
  onRefresh: () => void;
  onAdd?: () => void;
  children: () => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="git-reference-section">
      <div className="diff-section-title--row">
        <button
          type="button"
          className="diff-section-heading"
          aria-label={title}
          aria-expanded={expanded}
          onClick={() => {
            if (!expanded) onRefresh();
            setExpanded(!expanded);
          }}
        >
          <ChevronRight size={14} aria-hidden />
          <span className="diff-section-label">{title}</span>
          <span className="diff-section-count">{count}</span>
        </button>
        {onAdd && (
          <button type="button" className="diff-row-action" onClick={onAdd}
            title="New worktree" aria-label="New worktree">
            <Plus size={14} aria-hidden />
          </button>
        )}
      </div>
      {expanded && <div className="git-reference-list">{children()}</div>}
    </div>
  );
}

function folderName(path: string) {
  return splitPath(normalizeRootPath(path)).name || path;
}

export function GitRepositorySections({
  branchName, branches, worktrees, onCheckout, onOpenWorktree, onRefresh, onAddWorktree,
}: GitRepositoryActions & { branchName: string }) {
  const [switching, setSwitching] = useState(false);
  const occupied = new Map(worktrees.map(tree => [tree.branch, tree.path]));
  async function checkout(name: string) {
    setSwitching(true);
    try {
      await onCheckout?.(name);
    } catch (error) {
      pushErrorToast({
        title: "Couldn’t switch branches",
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setSwitching(false);
    }
  }

  return (
    <div className="git-references">
      <ReferenceSection title="Branches" count={branches.length} onRefresh={onRefresh}>
        {() => branches.length === 0 ? <span className="git-reference-empty">No local branches</span> : branches.map(({ name }) => {
          const current = name === branchName;
          const path = occupied.get(name);
          const action = current ? `Current branch ${name}` :
            path ? `Checked out in ${folderName(path)}` : `Check out ${name}`;
          return (
            <button key={name} type="button" className="git-reference-row"
              title={path ?? name} aria-label={action} aria-current={current || undefined}
              disabled={current || Boolean(path) || !onCheckout || switching}
              onClick={() => void checkout(name)}>
              <GitBranch size={13} aria-hidden />
              <span>{name}</span>
              {current ? <Check size={14} aria-hidden /> : path && <small>{folderName(path)}</small>}
            </button>
          );
        })}
      </ReferenceSection>
      <ReferenceSection title="Worktrees" count={worktrees.length} onRefresh={onRefresh} onAdd={onAddWorktree}>
        {() => worktrees.length === 0 ? <span className="git-reference-empty">No worktrees listed</span> : worktrees.map(({ path, branch, isCurrent }) => (
          <button key={path} type="button" className="git-reference-row"
            title={path} aria-label={`${isCurrent ? "Current" : "Open"} worktree ${folderName(path)}`}
            aria-current={isCurrent || undefined} disabled={isCurrent}
            onClick={() => onOpenWorktree(path)}>
            <FolderGit2 size={14} aria-hidden />
            <span>{folderName(path)}</span>
            <small>{branch ?? "Detached HEAD"}</small>
            {isCurrent && <Check size={14} aria-hidden />}
          </button>
        ))}
      </ReferenceSection>
    </div>
  );
}
