import { useMemo, type ReactNode } from "react";
import RotateCw from "lucide-react/dist/esm/icons/rotate-cw";
import Check from "lucide-react/dist/esm/icons/check";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down";
import FolderGit2 from "lucide-react/dist/esm/icons/folder-git-2";
import GitBranch from "lucide-react/dist/esm/icons/git-branch";
import List from "lucide-react/dist/esm/icons/list";
import PanelTopOpen from "lucide-react/dist/esm/icons/panel-top-open";
import { MenuTrigger } from "@/features/design-system/components/popover/PopoverPrimitives";
import { folderName, type ChatTargets } from "./ChatRepositories";

export function RepositoryControls({ targets, close }: { targets: ChatTargets; close: () => void }) {
  return (
    <>
      <div className="git-scopes" role="tablist" aria-label="Repositories">
        {(["project", "chat"] as const).map(scope => {
          const active = scope === targets.scope;
          const label = scope === "project" ? "Project" : "This chat";
          const count = scope === "project" ? targets.projectPaths.length : targets.paths.length;
          return (
            <button key={scope} type="button" role="tab" aria-selected={active}
              tabIndex={active ? 0 : -1} aria-label={`${label} ${count}`}
              onKeyDown={event => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const tabs = event.currentTarget.parentElement?.querySelectorAll("button");
                const index = event.key === "Home" ? 0 : event.key === "End" ? 1 : Number(scope === "project");
                tabs?.[index].focus();
                tabs?.[index].click();
              }}
              onClick={() => { close(); targets.setScope(scope); }}>
              {label}<span>{count}</span>
            </button>
          );
        })}
      </div>
      <div className="git-repo-view" role="group" aria-label="Repository view">
        {(["list", "dropdown"] as const).map(view => {
          const Icon = view === "list" ? List : PanelTopOpen;
          const label = `Repository ${view}`;
          return (
            <button key={view} type="button" aria-label={label} title={label}
              aria-pressed={view === targets.view} onClick={() => { close(); targets.setView(view); }}>
              <Icon size={14} aria-hidden />
            </button>
          );
        })}
      </div>
    </>
  );
}

type RepositoryRowsProps = {
  targets: ChatTargets;
  branchName: string;
  changes?: number;
  dropdownOpen: boolean;
  onDropdown: (button: HTMLButtonElement) => void;
  close: () => void;
  menu?: boolean;
  onFetchRow?: (path: string) => Promise<void>;
  fetchingPaths: ReadonlySet<string>;
  onBranchRow: (path: string, button: HTMLButtonElement) => void;
  branchPath: string | null;
  fetchDisabled: boolean;
  ready: boolean;
  children?: ReactNode;
};

export function RepositoryRows({
  onFetchRow, fetchingPaths, onBranchRow, branchPath, fetchDisabled, ready,
  targets, branchName, changes, dropdownOpen, onDropdown, close, menu, children,
}: RepositoryRowsProps) {
  const paths = targets.scope === "project" ? targets.projectPaths : targets.paths;
  const labels = useMemo(() => {
    const names = paths.map(folderName);
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const name of names) {
      if (seen.has(name)) duplicates.add(name);
      seen.add(name);
    }
    return names.map((name, index) => duplicates.has(name) ? paths[index] : name);
  }, [paths]);
  const dropdown = targets.view === "dropdown" && !menu;
  const current = targets.currentPath;
  if (!paths.length) {
    return <div className="git-repo-empty" role="status">
      {targets.scope === "chat" ? "No repositories in this chat" :
        targets.scanning ? "Scanning project…" : "No repositories found"}
    </div>;
  }
  return (
    <div className="git-repo-rows">
      {paths.map((path, index) => {
        const active = path === current;
        if (dropdown && !active) return null;
        const label = labels[index];
        const fetching = fetchingPaths.has(path);
        const summary = targets.summaries.get(path);
        const branch = active ? branchName : summary?.branch;
        const count = active ? changes : summary?.changes;
        const Icon = menu && active ? Check : FolderGit2;
        const content = <><Icon size={14} aria-hidden /><span>{label}</span></>;
        const badge = count == null ? <span className="git-repo-count" aria-hidden>…</span> : (
          <span className="git-repo-count" title={`${count} changed ${count === 1 ? "file" : "files"}`}>{count}</span>
        );
        return (
          <div key={path} className={`git-repo-row${active ? " is-current" : ""}`}>
            {!menu ? (
              <div className="git-repo-details">
                {dropdown ? (
                  <MenuTrigger aria-label="Repositories" className="git-repo-name" title={path}
                    popupRole="dialog" isOpen={dropdownOpen} onClick={event => onDropdown(event.currentTarget)}>
                    {content}
                    <ChevronDown size={13} aria-hidden />
                  </MenuTrigger>
                ) : active ? <span className="git-repo-name" title={path}>{content}</span> : (
                  <button type="button" className="git-repo-name" title={path} aria-label={label}
                    onClick={() => { close(); targets.select(path); }}>
                    {content}
                  </button>
                )}
                <div className="git-repo-ref">
                  {active ? children : (
                    <MenuTrigger className="git-toolbar-branch" aria-label={`Branches for ${label}`}
                      title={branch} popupRole="dialog" isOpen={branchPath === path}
                      onClick={event => onBranchRow(path, event.currentTarget)}>
                      <GitBranch size={14} aria-hidden /><span>{branch || "…"}</span>
                      <ChevronDown size={12} aria-hidden />
                    </MenuTrigger>
                  )}
                </div>
                {badge}
              </div>
            ) : (
              <button type="button" className="git-repo-option" title={path}
                aria-label={label} aria-current={active || undefined}
                onClick={() => {
                  close();
                  if (!active) targets.select(path);
                }}>
                <span className="git-repo-name">{content}</span>
                <span className="git-repo-ref" title={branch}>
                  <GitBranch size={13} aria-hidden /><span>{branch || "…"}</span>
                </span>
                {badge}
              </button>
            )}
            {!dropdown && onFetchRow && (
              <button type="button" className="git-repo-fetch" aria-label={`Fetch ${label}`}
                title={`Fetch ${label} without merging`} aria-busy={fetching}
                disabled={fetching || (active && (fetchDisabled || !ready))}
                onClick={() => void onFetchRow(path)}>
                <RotateCw size={14} aria-hidden />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
