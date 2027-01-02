import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ConversationItem, WorkspaceInfo } from "@/types";
import { absoluteRoots, useGitRepoScan } from "./useGitRepoScan";
import { useRepositorySummaries } from "./useRepositorySummaries";
import { fetchGit, getGitSummary, listGitBranches, listGitRoots } from "@/services/tauri";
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
type Scope = "project" | "chat";
type StoredTargets = Targets & {scope?: Scope; removed?:boolean};
function preference(key:string, value:string) {
  localStorage.setItem(key,value);
  window.dispatchEvent(new Event(changed));
}
function usePreference(key:string) {
  return useSyncExternalStore(subscribe, () => localStorage.getItem(key));
}
function readTargets(raw: string | null): StoredTargets {
  if (raw) {
    try {
      const {paths,selected,scope,removed} = JSON.parse(raw) as StoredTargets;
      if (Array.isArray(paths) && paths.every(p => typeof p === "string" && validRoot(p))) {
        return { paths, removed:removed === true, scope:scope === "project" || scope === "chat" ? scope : undefined, selected: selected && paths.includes(selected) ? selected : null };
      }
    } catch { /* Ignore invalid local preferences. */ }
  }
  return {paths:[], selected:null};
}
function store(key: string, state: StoredTargets) {
  preference(key, JSON.stringify(state));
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

export function useChatRepositories(project: WorkspaceInfo | null, chat: string | null, items: ConversationItem[], processing = false,
  visible = false, chatName?: string | null) {
  const scanState = useGitRepoScan(project, visible && !processing);
  const projectKey = scanState.key + ".selected";
  const savedProject = usePreference(projectKey);
  const viewKey = scanState.key + ".view";
  const view = usePreference(viewKey) === "list" ? "list" as const : "dropdown" as const;
  const setView = useCallback((value:"list"|"dropdown") => preference(viewKey,value),[viewKey]);
  const [pickerOpen,setPickerOpen] = useState(false);
  const key = panelKey(project?.id ?? "", chat ?? "");
  const raw = usePreference(key);
  const state = useMemo(() => readTargets(raw), [raw]);
  const base = project?.path ?? "";
  const root = project?.settings.gitRoot;
  const primary = root ? validRoot(root) ? root : base + "/" + root : base;
  const projectPaths = useMemo(() => root && !scanState.paths.includes(primary)
    ? [primary,...scanState.paths] : scanState.paths, [root,primary,scanState.paths]);
  const scope = state.scope ?? (state.selected ? "chat" : "project");
  const paths = scope === "chat" ? state.paths : projectPaths;
  const preferred = scope === "chat" ? state.selected : savedProject;
  const currentPath = preferred && paths.includes(preferred) ? preferred : paths[0] ?? "";
  const selected = currentPath && currentPath !== primary ? currentPath : null;
  const { summaries, rememberSummary } = useRepositorySummaries(scanState.key,project?.id,paths,currentPath,
    visible && (pickerOpen || (!processing && view === "list")),scanState.updated);
  const setScope = useCallback((value:Scope) => {
    store(key,{...readTargets(localStorage.getItem(key)),scope:value});
  },[key]);
  const resolveWorkspace = useCallback((path: string) => {
    if (!project) return null;
    return {
      ...project, id: gitTargetId(project.id, path), path,
      settings: { ...project.settings, gitRoot: path },
    };
  }, [project]);

  function workspaceFor(path: string) {
    return paths.includes(path) ? resolveWorkspace(path) : null;
  }

  const workspace = useMemo(() => {
    if (scope === "chat" && !currentPath) return null;
    return selected ? resolveWorkspace(selected) : project;
  }, [currentPath, selected, resolveWorkspace, scope, project]);

  async function refreshSummary(path: string) {
    const target = workspaceFor(path);
    if (!target) return;
    const summary = await getGitSummary(target.id).catch(() => null);
    if (summary) rememberSummary(path, summary);
  }

  async function fetchRepository(path: string) {
    const target = workspaceFor(path);
    if (target) await fetchGit(target.id);
  }

  const select = useCallback((path: string | null, remove = false) => {
    if (scope === "project" && !remove) {
      preference(projectKey,path ?? primary);
      return;
    }
    store(key,{...changeTargets(readTargets(localStorage.getItem(key)),path,remove),removed:remove,scope:"chat"});
  }, [key,primary,projectKey,scope]);

  // A saved chat identity wins over its display name, including an explicit removal.
  const id = project?.id;
  useEffect(() => {
    if (processing || !visible || !id || !chat || !chatName || state.removed || state.paths.length || !base) return;
    const folder = absoluteRoots(base,["Worktrees/" + chatName])[0];
    if (!folder) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void listGitRoots(gitTargetId(id,folder),1).then(roots => {
        const saved = readTargets(localStorage.getItem(key));
        if (cancelled || saved.removed || saved.paths.length) return;
        const found = absoluteRoots(folder,roots);
        if (found.length) store(key,{paths:found,selected:found[0],scope:saved.scope ?? "chat"});
      }).catch(() => { /* Optional folder may be unavailable while reconnecting. */ });
    },150);
    return () => { cancelled = true; window.clearTimeout(timer); };
  },[processing,visible,id,base,key,chat,chatName,state.removed,state.paths.length,project?.connected]);

  const add = useCallback(async (paths: string[], pending?: string, create?: () => Promise<void>) => {
    if (!project) return;
    const normalized = paths.map(path => path.replace(/[/\\]+$/, ""));
    const destination = { key };
    validations.add(destination);
    try {
      if (create) await create();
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
    for (const path of normalized) next = changeTargets(next,path);
    store(destination.key,{...next,scope:"chat"});
  },[project,key]);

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
  return { chatKey:key, workspace, workspaceFor, refreshSummary, primary, paths:state.paths, selected, select, add, fetchRepository,
    projectPaths, currentPath, scope, setScope, view, setView, chatName, summaries, setPickerOpen,
    rememberSummary, scanState, rescan:scanState.scan, scanning:scanState.isLoading, scanError:scanState.error };
}
