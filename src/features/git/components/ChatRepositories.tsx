import { useLayoutEffect, useRef, useState } from "react";
import Check from "lucide-react/dist/esm/icons/check";
import FolderGit2 from "lucide-react/dist/esm/icons/folder-git-2";
import FolderPlus from "lucide-react/dist/esm/icons/folder-plus";
import GitFork from "lucide-react/dist/esm/icons/git-fork";
import Plus from "lucide-react/dist/esm/icons/plus";
import Trash2 from "lucide-react/dist/esm/icons/trash-2";
import { PopoverMenuItem } from "@/features/design-system/components/popover/PopoverPrimitives";
import { pairedHost } from "@/services/pairedHost";
import { pickWorkspacePath } from "@/services/tauri";
import type { useChatRepositories } from "../hooks/useChatRepositories";
import { normalizeRootPath, splitPath } from "./GitDiffPanel.utils";

export type ChatTargets = ReturnType<typeof useChatRepositories>;

export function folderName(path: string) {
  return splitPath(normalizeRootPath(path)).name || path;
}

export function ChatRepositories({ targets, close }: { targets: ChatTargets; close: () => void }) {
  const paths = [targets.primary, ...targets.paths.filter(p => p !== targets.primary)];
  const names = paths.map(folderName);
  return paths.map((path, index) => {
    const current = path === (targets.selected ?? targets.primary);
    const name = names[index];
    return (
      <PopoverMenuItem
        key={path}
        title={path}
        icon={current ? <Check /> : <FolderGit2 />}
        active={current}
        aria-current={current || undefined}
        onClick={() => {
          close();
          targets.select(index ? path : null);
        }}
      >
        {names.indexOf(name) === names.lastIndexOf(name) ? name : path}
      </PopoverMenuItem>
    );
  });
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

  async function add() {
    if (!targets || busy) return;
    setError("");
    setBusy(true);
    try {
      const root = pairedHost ? path : await pickWorkspacePath();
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
      {targets && (
        <>
          <hr />
          <PopoverMenuItem icon={<Trash2 />} disabled={!targets.selected}
            title={targets.selected ? "Remove from chat only" : "The project stays in this chat"}
            onClick={() => {
              close();
              targets.select(targets.selected, true);
            }}>
            Remove from chat
          </PopoverMenuItem>
        </>
      )}
    </>
  );
}
