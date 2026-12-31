import { useRef, useState } from "react";
import type { WorkspaceInfo } from "@/types";
import { pickWorkspacePath } from "@services/tauri";
import { useDismissibleMenu } from "../hooks/useDismissibleMenu";
import { useMachineActive } from "../hooks/machineSession";
import { isChatFolder } from "../hooks/isChatFolder";

type Props = {
  anchor: DOMRect;
  projects: WorkspaceInfo[];
  selected?: string;
  remote: boolean;
  addFolder: (path: string, options: { activate: false }) => Promise<WorkspaceInfo | null>;
  choose: (workspace: WorkspaceInfo) => void;
  close: () => void;
};

export function ChatProjectPicker({ anchor, projects, selected, remote, addFolder, choose, close }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const active = useMachineActive();
  const [query, setQuery] = useState("");
  const [pathMode, setPathMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useDismissibleMenu({ isOpen: true, containerRef: ref, onClose: close });
  const matches = projects.filter(project =>
    (project.name + " " + project.path).toLowerCase().includes(query.trim().toLowerCase()));
  const folders = matches.filter(isChatFolder);
  async function openFolder() {
    if (busy) return;
    if (remote && !pathMode) {
      setPathMode(true);
      setQuery("");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const path = remote ? query.trim() : await pickWorkspacePath();
      if (!path || !active()) return;
      const workspace = projects.find(item => item.path === path) ??
        await addFolder(path, { activate: false });
      if (workspace && active()) choose(workspace);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }
  const row = (project: WorkspaceInfo) => (
    <button type="button" key={project.id} disabled={busy} title={project.path}
      aria-current={project.id === selected} onClick={() => choose(project)}>
      <strong>{project.name}</strong>
      <small>{project.path}</small>
    </button>
  );
  return (
    <div className="chat-tab-popup chat-project-picker" role="dialog" aria-label="Choose project"
      ref={ref} style={{ left: Math.max(8, Math.min(anchor.left, window.innerWidth - 308)), top: anchor.bottom + 4 }}
      onKeyDown={event => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("input, button:enabled"));
        const index = items.indexOf(document.activeElement as HTMLElement);
        items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      }}>
      <input autoFocus key={String(pathMode)} value={query} disabled={busy}
        placeholder={pathMode ? "Absolute path on remote computer" : "Search projects"}
        aria-label={pathMode ? "Remote folder path" : "Search projects"}
        onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          const first = matches.find(project => !isChatFolder(project)) ?? folders[0];
          if (pathMode) void openFolder();
          else if (first) choose(first);
        }} />
      {!pathMode && <div className="chat-project-options">
        {matches.filter(project => !isChatFolder(project)).map(row)}
        {folders.length > 0 && <small>Non-project chat folders</small>}
        {folders.map(row)}
        {!matches.length && <small>No matching projects</small>}
      </div>}
      {error && <small role="alert">{error}</small>}
      <button type="button" disabled={busy || (pathMode && !query.trim())} onClick={() => void openFolder()}>
        {busy ? "Opening…" : remote ? "Open remote folder…" : "Open folder…"}
      </button>
    </div>
  );
}
