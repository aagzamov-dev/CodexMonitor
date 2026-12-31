import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import type { ConversationItem, WorkspaceInfo } from "@/types";
import { listGitBranches } from "@/services/tauri";
import { pushErrorToast } from "@/services/toasts";
import { changeTargets, gitTargetId, panelKey, requestedTargets, validRoot, type Targets } from "../chatRepositories";

const changed = "monitor-chat-repositories";
function subscribe(notify: () => void) {
  window.addEventListener(changed, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(changed, notify);
    window.removeEventListener("storage", notify);
  };
}
function readTargets(raw: string | null): Targets {
  if (raw) {
    try {
      const {paths,selected} = JSON.parse(raw) as Targets;
      if (Array.isArray(paths) && paths.every(p => typeof p === "string" && validRoot(p))) {
        return { paths, selected: selected && paths.includes(selected) ? selected : null };
      }
    } catch { /* Ignore invalid local preferences. */ }
  }
  return {paths:[], selected:null};
}
function store(key: string, state: Targets) {
  localStorage.setItem(key, JSON.stringify(state));
  window.dispatchEvent(new Event(changed));
}
const validations = new Set<{ key: string }>();

export function transferDraftTargets(workspace: string, draft: string, thread: string) {
  const key = panelKey(workspace,draft);
  for (const destination of validations) {
    if (destination.key === key) destination.key = panelKey(workspace, thread);
  }
  const raw = localStorage.getItem(key);
  if (raw) {
    store(panelKey(workspace,thread), readTargets(raw));
    localStorage.removeItem(key);
  }
}

export function useChatRepositories(project: WorkspaceInfo | null, chat: string | null, items: ConversationItem[], processing = false) {
  const key = panelKey(project?.id ?? "", chat ?? "");
  const raw = useSyncExternalStore(subscribe, () => localStorage.getItem(key));
  const state = useMemo(() => readTargets(raw), [raw]);
  const base = project?.path ?? "";
  const root = project?.settings.gitRoot;
  const primary = root ? validRoot(root) ? root : base + "/" + root : base;
  const selected = state.selected;
  const workspace = useMemo(() => project && selected ? {
    ...project, id:gitTargetId(project.id,selected), path:selected,
    settings:{...project.settings,gitRoot:selected},
  } : project, [project, selected]);

  const select = useCallback((path: string | null, remove = false) => {
    store(key, changeTargets(readTargets(localStorage.getItem(key)), path === primary ? null : path, remove));
  }, [key,primary]);
  const add = useCallback(async (paths: string[], pending?: string) => {
    if (!project) return;
    const normalized = paths.map(path => path.replace(/[/\\]+$/, ""));
    const destination = { key };
    validations.add(destination);
    try {
      for (const path of normalized) {
        if (!validRoot(path)) throw new Error("Enter an absolute repository path.");
        const result = await listGitBranches(gitTargetId(project.id,path));
        const refs = Array.isArray(result) ? [] : result.worktrees ?? result.result?.worktrees;
        if (!refs?.some(tree => tree.isCurrent || tree.path === path)) {
          throw new Error("Choose the root of a Git repository or worktree.");
        }
      }
    } finally {
      validations.delete(destination);
    }
    if (pending && localStorage.getItem(key+".pending") !== pending) return;
    let next = readTargets(localStorage.getItem(destination.key));
    for (const path of normalized) next = changeTargets(next,path === primary ? null : path);
    store(destination.key,next);
  },[project,key,primary]);

  useEffect(() => {
    if (!chat || !project) return;
    const token = localStorage.getItem(key+".pending");
    if (!token || token.startsWith("claimed-")) return;
    const paths = requestedTargets(items,token);
    if (!paths.length) {
      if (processing) return;
      const timer = window.setTimeout(() => {
        if (localStorage.getItem(key+".pending") === token) localStorage.removeItem(key+".pending");
      }, 2000);
      return () => window.clearTimeout(timer);
    }
    // Claim a completed command once, even when history is replayed or the user later unpins it.
    const claim = "claimed-"+token;
    localStorage.setItem(key+".pending",claim);
    void add(paths,claim).catch(error => pushErrorToast({title:"Couldn’t add Git repository",message:String(error)}))
      .finally(() => {
        if (localStorage.getItem(key+".pending") === claim) localStorage.removeItem(key+".pending");
      });
  },[key,items,chat,project,add,processing]);
  return { chatKey:key, workspace, primary, ...state, select, add };
}
