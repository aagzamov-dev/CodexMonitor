import { useState } from "react";
import ChevronRight from "lucide-react/dist/esm/icons/chevron-right";
import FolderGit2 from "lucide-react/dist/esm/icons/folder-git-2";
import Plus from "lucide-react/dist/esm/icons/plus";
import X from "lucide-react/dist/esm/icons/x";
import { pairedHost } from "@/services/pairedHost";
import { pickWorkspacePath } from "@/services/tauri";
import type { useChatRepositories } from "../hooks/useChatRepositories";

export type ChatTargets = ReturnType<typeof useChatRepositories>;

export function ChatRepositories({ targets, branch }: {targets: ChatTargets; branch: string}) {
  const [expanded,setExpanded] = useState(true);
  const [editing,setEditing] = useState(false);
  const [path,setPath] = useState("");
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const paths = [targets.primary,...targets.paths.filter(p => p !== targets.primary)];
  async function add() {
    setError("");
    setBusy(true);
    try {
      const root = pairedHost ? path.trim() : await pickWorkspacePath();
      if (!root) return;
      await targets.add([root]);
      setExpanded(true);
      setEditing(false);
      setPath("");
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  return <div className="git-reference-section chat-repositories">
    <div className="diff-section-title diff-section-title--row">
      <button type="button" className="diff-section-heading" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>
        <ChevronRight size={14} aria-hidden />
        <span className="diff-section-label">Repositories</span>
        <span className="diff-section-count">{paths.length}</span>
      </button>
      <button type="button" title="Add repository or worktree to this chat" aria-label="Add repository or worktree"
        disabled={busy} className="diff-row-action" onClick={() => {
          if (pairedHost) {setEditing(!editing);setError("");}
          else void add();
        }}><Plus size={14} aria-hidden /></button>
    </div>
    {editing && <form onSubmit={e=>{e.preventDefault();void add();}}>
      <input aria-label="Remote repository path" placeholder="/path/to/repository" value={path}
        onChange={e=>setPath(e.target.value)} onKeyDown={e=>{if(e.key==="Escape")setEditing(false);}} />
      <button className="ghost" disabled={busy || !path.trim()}>Add</button>
    </form>}
    {error && <div role="alert">{error}</div>}
    {expanded && <div className="git-reference-list">{paths.map((root,i)=>{
      const current = root === (targets.selected ?? targets.primary);
      const name = root.split(/[\\/]/).pop() || root;
      const duplicate = paths.some(p=>p!==root && p.split(/[\\/]/).pop()===name);
      return <div key={root} className="chat-repo-row">
        <button type="button" className="git-reference-row" title={root}
          aria-current={current || undefined} onClick={()=>targets.select(i ? root : null)}>
          <FolderGit2 size={14} aria-hidden /><span>{duplicate ? root : name}</span>
          {current && branch && branch !== "unknown" && <small>{branch}</small>}
        </button>
        {i > 0 && <button type="button" className="diff-row-action"
          aria-label={`Remove ${name} from this chat`} title="Remove from chat only"
          onClick={()=>targets.select(root,true)}><X size={13} aria-hidden /></button>}
      </div>;
    })}</div>}
  </div>;
}
