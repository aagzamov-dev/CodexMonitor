import { useEffect, useRef, useState } from "react";
import ArrowDown from "lucide-react/dist/esm/icons/arrow-down";
import ArrowUp from "lucide-react/dist/esm/icons/arrow-up";
import Check from "lucide-react/dist/esm/icons/check";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down";
import Ellipsis from "lucide-react/dist/esm/icons/ellipsis";
import FolderGit2 from "lucide-react/dist/esm/icons/folder-git-2";
import GitBranch from "lucide-react/dist/esm/icons/git-branch";
import Plus from "lucide-react/dist/esm/icons/plus";
import RefreshCw from "lucide-react/dist/esm/icons/refresh-cw";
import RotateCw from "lucide-react/dist/esm/icons/rotate-cw";
import { useDismissibleMenu } from "@app/hooks/useDismissibleMenu";
import { MenuTrigger, PopoverMenuItem, PopoverSurface } from "@/features/design-system/components/popover/PopoverPrimitives";
import type { BranchInfo, GitWorktreeInfo } from "@/types";
import { filterBranches, findExactBranch } from "../utils/branchSearch";
import { validateBranchName } from "../utils/branchValidation";
import { ChatRepositories, folderName, RepositoryActions, usePickerClose, type ChatTargets } from "./ChatRepositories";
import "./git-toolbar.css";

export type GitRepositoryActions = {
  targets?: ChatTargets;
  branches: BranchInfo[];
  worktrees: GitWorktreeInfo[];
  onRefresh: () => void;
  onRefreshStatus?: () => void;
  onCheckout?: (name: string) => Promise<void>;
  onCreateBranch?: (name: string) => Promise<void>;
  onOpenWorktree: (path: string) => void;
  onAddWorktree?: () => void;
};

type ToolbarProps = GitRepositoryActions & {
  branchName: string;
  unavailable?: boolean;
  onFetch?: () => void | Promise<void>;
  onPull?: () => void | Promise<void>;
  onPush?: () => void | Promise<void>;
  onSync?: () => void | Promise<void>;
  fetchLoading?: boolean;
  pullLoading?: boolean;
  pushLoading?: boolean;
  syncLoading?: boolean;
  publishBranch?: boolean;
  ahead?: number;
  behind?: number;
};

function BranchPicker({
  branches, branchName, worktrees, onCheckout, onCreateBranch, onFetch, onPull, onPush, onSync,
  fetchLoading, pullLoading, pushLoading, syncLoading, publishBranch, ahead, behind, close: onClose,
}: ToolbarProps & { close: () => void }) {
  const close = usePickerClose(onClose);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const disabled = busy || fetchLoading || pullLoading || pushLoading || syncLoading;
  const occupied = new Map(worktrees.map(tree => [tree.branch, tree.path]));
  const name = query.trim();
  const validation = creating && name
    ? validateBranchName(name) || (findExactBranch(branches, name) && "Branch already exists.")
    : null;

  async function run(action: () => void | Promise<void>) {
    if (disabled) return;
    setBusy(true);
    setError("");
    try {
      await action();
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  if (creating && onCreateBranch) {
    return (
      <>
        <form onSubmit={event => {
          event.preventDefault();
          if (name && !validation) void run(() => onCreateBranch(name));
        }}>
          <input autoFocus aria-label="New branch name" placeholder="New branch name"
            value={query} onChange={event => { setQuery(event.target.value); setError(""); }} />
          <button className="ghost" disabled={!name || !!validation || disabled}>Create branch</button>
        </form>
        {(error || validation) && <div role="alert">{error || validation}</div>}
      </>
    );
  }

  const results = filterBranches(branches, query);
  return (
    <>
      <input autoFocus type="text" aria-label="Find branch" placeholder="Find branch"
        value={query} onChange={event => setQuery(event.target.value)} />
      <div className="git-toolbar-refs">
        {!results.length && <small>{name ? "No matching branches" : "No local branches"}</small>}
        {results.map(({ name: ref }) => {
          const current = ref === branchName;
          const path = occupied.get(ref);
          const action = current ? `Current branch ${ref}` :
            path ? `Checked out in ${folderName(path)}` : `Check out ${ref}`;
          return (
            <PopoverMenuItem key={ref} icon={current ? <Check /> : <GitBranch />}
              active={current} aria-current={current || undefined}
              title={path ?? ref} aria-label={action}
              disabled={current || !!path || !onCheckout || disabled}
              onClick={() => void run(() => onCheckout?.(ref))}>
              {ref}
              {path && !current && <small>{folderName(path)}</small>}
            </PopoverMenuItem>
          );
        })}
      </div>
      {onCreateBranch && (
        <PopoverMenuItem icon={<Plus />} disabled={disabled} onClick={() => {
          setError("");
          setCreating(true);
        }}>Create branch…</PopoverMenuItem>
      )}
      {(onFetch || onPull || onPush) && <hr />}
      {onFetch && <PopoverMenuItem icon={<RotateCw />} disabled={disabled}
        onClick={() => void run(onFetch)}>Fetch</PopoverMenuItem>}
      {onPull && <PopoverMenuItem icon={<ArrowDown />} disabled={disabled}
        onClick={() => void run(onPull)}>Pull</PopoverMenuItem>}
      {onPush && <PopoverMenuItem icon={<ArrowUp />} disabled={disabled || Boolean(behind)}
        onClick={() => void run(onPush)}>{publishBranch ? "Publish branch" : "Push"}</PopoverMenuItem>}
      {onSync && Boolean(ahead && behind) && <PopoverMenuItem icon={<RefreshCw />} disabled={disabled}
        title="Pull then push" onClick={() => void run(onSync)}>Sync</PopoverMenuItem>}
      {error && <div role="alert">{error}</div>}
    </>
  );
}

type Picker = "repositories" | "branches" | "actions" | "worktrees";

export function GitRepositorySections(props: ToolbarProps) {
  const {
    targets, branchName, worktrees, onOpenWorktree, onRefresh, onRefreshStatus,
    onAddWorktree, unavailable, ahead, behind,
  } = props;
  const [picker, setPicker] = useState<Picker | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const path = targets?.selected ?? targets?.primary ?? worktrees.find(tree => tree.isCurrent)?.path;
  const close = () => {
    setPicker(null);
    trigger.current?.focus();
  };
  useDismissibleMenu({
    isOpen: !!picker,
    containerRef: toolbar,
    onClose: () => setPicker(null),
    closeOnEscape: false,
  });

  useEffect(() => {
    if (picker && !surface.current?.contains(document.activeElement)) {
      surface.current?.querySelector<HTMLElement>("input, button:enabled")?.focus();
    }
  }, [picker]);

  function toggle(menu: Picker, button: HTMLButtonElement) {
    trigger.current = button;
    setPicker(picker === menu ? null : menu);
    if (menu === "branches" && picker !== menu) onRefresh();
  }

  return (
    <div className="git-toolbar" ref={toolbar}
      onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setPicker(null);
      }}
      onKeyDown={event => {
        if (event.key === "Escape" && picker) {
          event.stopPropagation();
          close();
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        if (!picker || !surface.current) return;
        const options = Array.from(surface.current.querySelectorAll<HTMLElement>("button:enabled, input"));
        if (!options.length) return;
        event.preventDefault();
        const position = options.indexOf(document.activeElement as HTMLElement);
        const step = event.key === "ArrowDown" ? 1 : -1;
        options[(position + step + options.length) % options.length].focus();
      }}>
      <MenuTrigger className="git-toolbar-project" aria-label="Repositories" title={path}
        popupRole="dialog" isOpen={picker === "repositories"} disabled={!targets}
        onClick={event => toggle("repositories", event.currentTarget)}>
        <FolderGit2 size={14} aria-hidden /><span>{path ? folderName(path) : "Repository"}</span>
        <ChevronDown size={12} aria-hidden />
      </MenuTrigger>
      <MenuTrigger className="git-toolbar-branch" aria-label="Branches" title={branchName}
        popupRole="dialog" isOpen={picker === "branches"} disabled={unavailable}
        onClick={event => toggle("branches", event.currentTarget)}>
        <GitBranch size={14} aria-hidden /><span>{unavailable ? "—" : branchName || "HEAD"}</span>
        <ChevronDown size={12} aria-hidden />
      </MenuTrigger>
      {!unavailable && Boolean(ahead || behind) && (
        <small className="git-toolbar-counts">
          {ahead ? `↑${ahead}` : ""}{behind ? ` ↓${behind}` : ""}
        </small>
      )}
      <button type="button" aria-label="Refresh Git" title="Refresh Git" onClick={() => {
        setPicker(null);
        onRefresh();
        onRefreshStatus?.();
      }}><RotateCw size={14} aria-hidden /></button>
      <MenuTrigger aria-label="Repository actions" title="Repository actions" popupRole="dialog"
        isOpen={picker === "actions" || picker === "worktrees"}
        onClick={event => toggle("actions", event.currentTarget)}>
        <Ellipsis size={16} aria-hidden />
      </MenuTrigger>
      {picker && (
        <PopoverSurface ref={surface} className={`git-toolbar-menu is-${picker}`} role="dialog"
          aria-label={picker === "worktrees" ? "Worktrees" : trigger.current?.ariaLabel ?? "Git"}>
          {picker === "repositories" && targets && <ChatRepositories targets={targets} close={close} />}
          {picker === "branches" && <BranchPicker {...props} close={close} />}
          {picker === "actions" && (
            <RepositoryActions targets={targets} close={close} newWorktree={unavailable ? undefined : onAddWorktree}
              openWorktrees={unavailable ? undefined : () => { setPicker("worktrees"); onRefresh(); }} />
          )}
          {picker === "worktrees" && (
            worktrees.length === 0 ? <small>No worktrees listed</small> :
              worktrees.map(({ path: root, branch, isCurrent }) => (
                <PopoverMenuItem key={root} title={root}
                  aria-label={`${isCurrent ? "Current" : "Open"} worktree ${folderName(root)}`}
                  icon={isCurrent ? <Check /> : <FolderGit2 />} active={isCurrent}
                  disabled={isCurrent} onClick={() => { close(); onOpenWorktree(root); }}>
                  {folderName(root)} <small>{branch ?? "Detached HEAD"}</small>
                </PopoverMenuItem>
              ))
          )}
        </PopoverSurface>
      )}
    </div>
  );
}
