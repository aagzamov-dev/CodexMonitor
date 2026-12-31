import { useLayoutEffect, useRef, useState } from "react";
import Copy from "lucide-react/dist/esm/icons/copy";
import RefreshCw from "lucide-react/dist/esm/icons/refresh-cw";
import FolderPlus from "lucide-react/dist/esm/icons/folder-plus";
import GitFork from "lucide-react/dist/esm/icons/git-fork";
import Plus from "lucide-react/dist/esm/icons/plus";
import Trash2 from "lucide-react/dist/esm/icons/trash-2";
import { PopoverMenuItem } from "@/features/design-system/components/popover/PopoverPrimitives";
import { pairedHost } from "@/services/pairedHost";
import { pickWorkspacePath } from "@/services/tauri";
import type { useChatRepositories } from "../hooks/useChatRepositories";
import { normalizeRootPath, splitPath } from "./GitDiffPanel.utils";

export type ChatTargets = Omit<ReturnType<typeof useChatRepositories>, "scanState" | "rememberSummary">;

export function folderName(path: string) {
  return splitPath(normalizeRootPath(path)).name || path;
}

// A Git operation can finish after the user dismissed this picker or opened another.
export function usePickerClose(onClose: () => void) {
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return () => {
    if (mounted.current) onClose();
  };
}

export function RepositoryActions({
  targets, openWorktrees, newWorktree, close: onClose,
}: {
  targets?: ChatTargets;
  openWorktrees?: () => void;
  newWorktree?: () => void;
  close: () => void;
}) {
  const close = usePickerClose(onClose);
  const [editing, setEditing] = useState(false);
  const [path, setPath] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function copyPath() {
    if (!targets?.currentPath) return;
    try {
      await navigator.clipboard.writeText(targets.currentPath);
      close();
    } catch {
      setError("Couldn’t copy the worktree path. Check clipboard permissions.");
    }
  }

  async function add(existing?: string) {
    if (!targets || busy) return;
    setError("");
    setBusy(true);
    try {
      const root = existing ?? (pairedHost ? path : await pickWorkspacePath());
      if (!root) return;
      await targets.add([root]);
      close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {targets && (
        <>
          <PopoverMenuItem icon={<Copy />} disabled={!targets.currentPath}
            title={targets.currentPath || undefined} onClick={() => void copyPath()}>
            Copy worktree path
          </PopoverMenuItem>
          <PopoverMenuItem icon={<RefreshCw />} disabled={targets.scanning} onClick={() => {
            close();
            targets.rescan();
          }}>Rescan project</PopoverMenuItem>
          <hr />
          {targets.scope === "project" && targets.currentPath && !targets.paths.includes(targets.currentPath) && (
            <PopoverMenuItem icon={<Plus />} disabled={busy} onClick={() => void add(targets.currentPath)}>
              Add to this chat
            </PopoverMenuItem>
          )}
        </>
      )}
      {editing ? (
        <form onSubmit={event => { event.preventDefault(); void add(); }}>
          <input autoFocus aria-label="Remote repository path" placeholder="/path/to/repository"
            value={path} onChange={event => setPath(event.target.value)} />
          <button className="ghost" disabled={busy || !path.trim()}>Add</button>
        </form>
      ) : targets && (
        <PopoverMenuItem icon={<FolderPlus />} disabled={busy} onClick={() => {
          if (pairedHost) setEditing(true);
          else void add();
        }}>Add repository…</PopoverMenuItem>
      )}
      {error && <div role="alert">{error}</div>}
      {openWorktrees && (
        <PopoverMenuItem icon={<GitFork />} onClick={openWorktrees}>Switch worktree…</PopoverMenuItem>
      )}
      {newWorktree && (
        <PopoverMenuItem icon={<Plus />} onClick={() => {
          close();
          newWorktree();
        }}>New worktree…</PopoverMenuItem>
      )}
      {targets?.scope === "chat" && targets.currentPath && (
        <>
          <hr />
          <PopoverMenuItem icon={<Trash2 />} title="Remove from chat only"
            onClick={() => {
              close();
              targets.select(targets.currentPath, true);
            }}>
            Remove from chat
          </PopoverMenuItem>
        </>
      )}
    </>
  );
}
