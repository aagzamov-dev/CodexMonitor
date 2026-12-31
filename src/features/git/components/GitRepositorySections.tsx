import { pushErrorToast } from "@/services/toasts";
import { useEffect, useRef, useState } from "react";
import ArrowDown from "lucide-react/dist/esm/icons/arrow-down";
import ArrowUp from "lucide-react/dist/esm/icons/arrow-up";
import Check from "lucide-react/dist/esm/icons/check";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down";
import Ellipsis from "lucide-react/dist/esm/icons/ellipsis";
import FolderGit2 from "lucide-react/dist/esm/icons/folder-git-2";
import GitFork from "lucide-react/dist/esm/icons/git-fork";
import GitBranch from "lucide-react/dist/esm/icons/git-branch";
import Plus from "lucide-react/dist/esm/icons/plus";
import RefreshCw from "lucide-react/dist/esm/icons/refresh-cw";
import RotateCw from "lucide-react/dist/esm/icons/rotate-cw";
import { useDismissibleMenu } from "@app/hooks/useDismissibleMenu";
import { MenuTrigger, PopoverMenuItem, PopoverSurface } from "@/features/design-system/components/popover/PopoverPrimitives";
import type { BranchInfo, GitWorktreeInfo } from "@/types";
import { useGitBranches } from "../hooks/useGitBranches";
import { filterBranches, findExactBranch } from "../utils/branchSearch";
import { validateBranchName } from "../utils/branchValidation";
import { RepositoryControls, RepositoryRows } from "./RepositorySelector";
import { folderName, RepositoryActions, usePickerClose, type ChatTargets } from "./ChatRepositories";
import "./git-toolbar.css";

export type GitRepositoryActions = {
  targets?: ChatTargets;
  changes?: number;
  verified?: boolean;
  branches: BranchInfo[];
  worktrees: GitWorktreeInfo[];
  onRefresh: () => void;
  onRefreshStatus?: () => void;
  onOpenRemote?: (remote: string, branch: string, localName: string, worktree: boolean, rowPath?: string) => Promise<void>;
  branchError?: string | null;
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

export function BranchPicker({
  branches, branchName, worktrees, onOpenRemote, branchError, onCheckout, onCreateBranch, onFetch, onPull, onPush, onSync,
  fetchLoading, pullLoading, pushLoading, syncLoading, publishBranch, ahead, behind, close: onClose,
}: Omit<ToolbarProps, "onRefresh" | "onOpenWorktree"> & { close: () => void }) {
  const close = usePickerClose(onClose);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<BranchInfo | null>(null);
  const [localName, setLocalName] = useState("");
  const locals = branches.filter(item => !item.remote);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const disabled = busy || fetchLoading || pullLoading || pushLoading || syncLoading;
  const occupied = new Map(worktrees.map(tree => [tree.branch, tree.path]));
  const name = query.trim();
  const validation = creating && name
    ? validateBranchName(name) || (findExactBranch(locals, name) && "Branch already exists.")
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

  if (source?.remote && onOpenRemote) {
    const remote = source.remote;
    const shortName = source.name.slice(remote.length + 1);
    const local = localName.trim();
    const existing = findExactBranch(locals, local);
    const conflict = existing && existing.upstream !== source.name;
    const inUse = occupied.get(local);
    const invalid = !local || validateBranchName(local) || (local.startsWith("-") && "Choose a name without a leading dash.");
    const warning = conflict ? "This local name is already used by another branch." :
      inUse ? "Already checked out in " + folderName(inUse) + "." : invalid;
    return (
      <>
        <PopoverMenuItem disabled={busy} onClick={() => { setSource(null); setError(""); }}>‹ Branches</PopoverMenuItem>
        <strong className="git-remote-source">{source.name}</strong>
        <label className="git-remote-label">Local branch name
          <input autoFocus value={localName} spellCheck={false}
            onChange={event => { setLocalName(event.target.value); setError(""); }} />
        </label>
        {warning && <small>{warning}</small>}
        <PopoverMenuItem icon={<GitBranch />} disabled={disabled || Boolean(warning)}
          onClick={() => void run(() => onOpenRemote(remote, shortName, local, false))}>
          {existing && !conflict ? "Switch to local branch" : "Check out"}
        </PopoverMenuItem>
        <PopoverMenuItem icon={<GitFork />} disabled={disabled || !!invalid || !!existing}
          onClick={() => void run(() => onOpenRemote(remote, shortName, local, true))}>
          Open in new worktree
        </PopoverMenuItem>
        {existing && <small>Choose a new local name for a separate worktree.</small>}
        {error && <div role="alert">{error}</div>}
      </>
    );
  }

  const results = filterBranches(locals, query);
  const groups = new Map<string, BranchInfo[]>();
  for (const ref of filterBranches(branches, query)) {
    if (!ref.remote) continue;
    const group = groups.get(ref.remote) ?? [];
    group.push(ref);
    groups.set(ref.remote, group);
  }
  return (
    <>
      <input autoFocus type="text" aria-label="Find branch" placeholder="Find branch"
        value={query} onChange={event => setQuery(event.target.value)} />
      <div className="git-toolbar-refs">
        {results.length > 0 && <small className="git-ref-group">Local · {results.length}</small>}
        {!results.length && !groups.size && <small>{name ? "No matching branches" : "No local branches"}</small>}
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
        {Array.from(groups, ([remote, refs]) => (
          <div key={remote}>
            <small className="git-ref-group">Remote · {remote} · {refs.length}</small>
            {refs.map(ref => (
              <PopoverMenuItem key={ref.name} icon={<GitBranch />} title={ref.name}
                disabled={disabled || !onOpenRemote}
                onClick={() => {
                  const tracking = locals.find(item => item.upstream === ref.name);
                  setLocalName(tracking?.name ?? ref.name.slice(remote.length + 1));
                  setSource(ref);
                  setError("");
                }}>{ref.name}</PopoverMenuItem>
            ))}
          </div>
        ))}
      </div>
      {branchError && <div role="alert">{branchError}</div>}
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
  const [pending, setPending] = useState(() => new Set<string>());
  const fetchingPaths = new Set(pending);
  if (props.fetchLoading && targets) fetchingPaths.add(targets.currentPath);
  const [branchPath, setBranchPath] = useState<string | null>(null);
  const [menuTop, setMenuTop] = useState(0);
  const [picker, setPicker] = useState<Picker | null>(null);
  const sibling = picker === "branches" && branchPath && branchPath !== targets?.currentPath
    ? targets?.workspaceFor(branchPath) : null;
  const refs = useGitBranches({ activeWorkspace: sibling ?? null });
  const toolbar = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const setPickerOpen = targets?.setPickerOpen;
  const pickerOpen = picker === "repositories";
  useEffect(() => {
    if (!pickerOpen) return;
    setPickerOpen?.(true);
    return () => setPickerOpen?.(false);
  }, [pickerOpen, setPickerOpen]);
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

  function toggle(menu: Picker, button: HTMLButtonElement, path: string | null = null) {
    const top = toolbar.current?.getBoundingClientRect().top ?? 0;
    setMenuTop(button.getBoundingClientRect().bottom - top + 3);
    trigger.current = button;
    const dismiss = picker === menu && (menu !== "branches" || path === branchPath);
    setBranchPath(path);
    setPicker(dismiss ? null : menu);
    if (menu === "branches" && !dismiss && !path) onRefresh();
  }

  const previous = targets?.summaries.get(targets.currentPath);
  const ready = !unavailable && props.verified !== false;
  const displayBranch = ready ? branchName || previous?.branch || "HEAD" : previous?.branch || branchName || "…";
  const branchControl = (
    <>
      <MenuTrigger className="git-toolbar-branch" aria-label="Branches" title={displayBranch}
        popupRole="dialog" isOpen={picker === "branches" && !branchPath} disabled={unavailable}
        onClick={event => toggle("branches", event.currentTarget)}>
        <GitBranch size={14} aria-hidden /><span>{displayBranch}</span>
        <ChevronDown size={12} aria-hidden />
      </MenuTrigger>
      {ready && Boolean(ahead || behind) && (
        <small className="git-toolbar-counts" title={`Ahead by ${ahead ?? 0}, behind by ${behind ?? 0} commits relative to upstream`}>
          {ahead ? `↑${ahead}` : ""}{behind ? ` ↓${behind}` : ""}
        </small>
      )}
    </>
  );
  async function fetchRow(path: string) {
    if (!targets || fetchingPaths.has(path)) return;
    setPending(previous => new Set(previous).add(path));
    try {
      if (path === targets.currentPath) await props.onFetch?.();
      else {
        await targets.fetchRepository(path);
        if (branchPath === path) await refs.refreshBranches();
      }
    } catch (error) {
      pushErrorToast({ title: "Fetch failed for " + folderName(path), message: String(error) });
    } finally {
      setPending(previous => {
        const next = new Set(previous);
        next.delete(path);
        return next;
      });
    }
  }

  function branchMenu() {
    if (!branchPath) {
      if (!ready) return <small role="status">Checking repository…</small>;
      return <BranchPicker key={targets?.currentPath} {...props}
        fetchLoading={targets ? fetchingPaths.has(targets.currentPath) : props.fetchLoading} close={close} />;
    }
    if (!targets || !sibling) return <small role="status">Repository unavailable</small>;
    if (refs.error) return <small role="alert">{refs.error}</small>;
    if (refs.loading) return <small role="status">Loading branches…</small>;
    const path = branchPath;
    const openRemote = props.onOpenRemote;
    const current = refs.worktrees.find(tree => tree.isCurrent);
    const update = async (operation: () => Promise<void>) => {
      await operation();
      await targets.refreshSummary(path);
    };
    return <BranchPicker key={path} branches={refs.branches} worktrees={refs.worktrees}
      branchName={current ? current.branch ?? "HEAD" : targets.summaries.get(path)?.branch ?? ""}
      onCheckout={props.onCheckout && (name => update(() => refs.checkoutBranch(name)))}
      onCreateBranch={props.onCreateBranch && (name => update(() => refs.createBranch(name)))}
      onOpenRemote={openRemote && ((remote, branch, name, tree) =>
        openRemote(remote, branch, name, tree, path))}
      onFetch={props.onFetch && (() => fetchRow(path))} fetchLoading={fetchingPaths.has(path)}
      close={close} />;
  }

  const rows = targets && {
    onFetchRow: props.onFetch ? fetchRow : undefined,
    fetchingPaths,
    branchPath: picker === "branches" ? branchPath : null,
    onBranchRow: (path: string, button: HTMLButtonElement) => toggle("branches", button, path),
    fetchDisabled: Boolean(props.pullLoading || props.pushLoading || props.syncLoading),
    ready,
    targets,
    branchName: displayBranch,
    changes: ready ? props.changes ?? previous?.changes : previous?.changes,
    dropdownOpen: pickerOpen,
    onDropdown: (button: HTMLButtonElement) => toggle("repositories", button),
    close,
  };

  return (
    <div className="git-toolbar" ref={toolbar}
      onScrollCapture={event => {
        if (picker === "branches" && event.target instanceof Element && event.target.classList.contains("git-repo-rows")) {
          setPicker(null);
        }
      }}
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
      <div className="git-repo-bar">
        {targets && <RepositoryControls targets={targets} close={() => setPicker(null)} />}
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
      </div>
      {rows ? <RepositoryRows {...rows}>{branchControl}</RepositoryRows> : (
        <div className="git-repo-row">{branchControl}</div>
      )}
      {picker && (
        <PopoverSurface ref={surface} className={`git-toolbar-menu is-${picker}`} role="dialog" style={{ top: menuTop }}
          aria-label={picker === "worktrees" ? "Worktrees" : trigger.current?.ariaLabel ?? "Git"}>
          {picker === "repositories" && rows && (
            <>
              {rows.targets.scope === "chat" && rows.targets.chatName && <small>{rows.targets.chatName}</small>}
              <RepositoryRows {...rows} menu />
              <hr />
              <PopoverMenuItem icon={<GitFork />} disabled={!ready} onClick={() => { setPicker("worktrees"); onRefresh(); }}>
                Manage worktrees…
              </PopoverMenuItem>
            </>
          )}
          {picker === "branches" && branchMenu()}
          {picker === "actions" && (
            <RepositoryActions targets={targets} close={close} newWorktree={ready ? onAddWorktree : undefined}
              openWorktrees={!ready ? undefined : () => { setPicker("worktrees"); onRefresh(); }} />
          )}
          {picker === "worktrees" && (
            worktrees.length === 0 ? <small>No worktrees listed</small> :
              worktrees.map(({ path: root, branch, isCurrent }) => (
                <PopoverMenuItem key={root} title={root}
                  aria-label={`${isCurrent ? "Current" : "Open"} worktree ${folderName(root)}`}
                  icon={isCurrent ? <Check /> : <FolderGit2 />} active={isCurrent}
                  disabled={isCurrent || !ready} onClick={() => { close(); onOpenWorktree(root); }}>
                  {folderName(root)} <small>{branch ?? "Detached HEAD"}</small>
                </PopoverMenuItem>
              ))
          )}
        </PopoverSurface>
      )}
    </div>
  );
}
