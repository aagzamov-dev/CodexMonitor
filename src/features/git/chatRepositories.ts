import type { ConversationItem, ThreadSummary } from "@/types";
import { pairedHost } from "@/services/pairedHost";
import { pairedPrefix } from "@/services/pairedStorage";

// Only Git calls use this scoped identity. The chat, terminal and workspace
// settings keep their original ID, even when multiple windows share a project.
const prefix = "monitor-git:";
export function gitTargetId(workspace: string, path: string) {
  return prefix + JSON.stringify([workspace, path]);
}

export function validRoot(path: string) {
  return /^(?:\/|[a-z]:[\\/])/i.test(path) && !/\p{Cc}/u.test(path) &&
    !path.split(/[\\/]/).includes("..");
}

export function parseGitTarget(id: string): [string, string] | null {
  if (!id.startsWith(prefix)) return null;
  try {
    const value: unknown = JSON.parse(id.slice(prefix.length));
    if (Array.isArray(value) && value.length === 2 && typeof value[0] === "string" &&
        typeof value[1] === "string" && validRoot(value[1])) return [value[0],value[1]];
  } catch { return null; }
  return null;
}

export type Targets = { paths: string[]; selected: string | null };
export function changeTargets(state: Targets, path: string | null, remove = false): Targets {
  if (!path) return { ...state, selected: null };
  if (remove) return {
    paths: state.paths.filter(p => p !== path),
    selected: state.selected === path ? null : state.selected,
  };
  return { paths: state.paths.includes(path) ? state.paths : [...state.paths, path], selected: path };
}

export function panelKey(workspace: string, thread: string) {
  const host = pairedHost ? pairedPrefix(pairedHost.scope, pairedHost.environmentId) : "local.";
  return host + "git-panel." + JSON.stringify([workspace,thread]);
}

function panelIntent(text: string) {
  return /\bwork[ -]?trees?\b|\bgit panel\b|\b(?:add|show|open|pin|select)\b.*\brepo(?:s|sitory|sitories)?\b/i.test(text);
}

function folderName(name?:string | null) {
  const label = Array.from(name ?? "").slice(0,60).join("")
    .replace(/[^\p{L}\p{M}\p{N} ._-]+/gu,"-").trim().replace(/^[. -]+|[. -]+$/g,"");
  return !label || /^(new chat|new thread|con|prn|aux|nul|com\d|lpt\d)$/i.test(label) ? null : label;
}

export function chatFolder(threads:ThreadSummary[] | undefined, id:string | null) {
  if (!threads || !id) return null;
  const name = folderName(threads.find(thread => thread.id === id)?.name);
  if (!name) return null;
  const normalized = name.normalize().toLowerCase();
  return threads.some(thread => thread.id !== id && folderName(thread.name)?.normalize().toLowerCase() === normalized)
    ? null : name;
}

export function panelRequest(text: string, token: string, folder?:string) {
  if (!panelIntent(text)) return text;
  return text + "\n\n[Codex Monitor Git panel] If I asked you to create or select worktrees or add repositories to this chat, when creating new worktrees use the project-relative folder Worktrees/" + (folderName(folder) ?? "<chat name>") + "/<repository> unless I specify another location. Never overwrite existing folders. After success run one separate shell command for the requested roots only. For each root run: git -C '<path>' rev-parse --show-toplevel | sed 's/^/MONITOR_GIT_" + token + " /'. Include all roots in that single command, selected root last. Do not scan or register unrelated paths. Skip for questions.";
}

export function withPanelRequest(text: string, workspace: string, thread: string, folder?:string | null) {
  if (!panelIntent(text) || typeof localStorage === "undefined") return text;
  const token = crypto.randomUUID();
  const request = panelRequest(text, token, folder ?? "Chat-" + thread.slice(-8));
  if (request !== text) {
    try { localStorage.setItem(panelKey(workspace,thread)+".pending",token); }
    catch { return text; }
  }
  return request;
}

export function requestedTargets(items: ConversationItem[], token: string): string[] {
  const marker = "MONITOR_GIT_" + token + " ";
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === "message" && item.role === "user") break;
    if (item.kind !== "tool" || item.toolType !== "commandExecution" ||
        item.status !== "completed" || !item.output?.includes(marker)) continue;
    const paths = item.output.split(/\r?\n/).filter(line => line.startsWith(marker))
      .map(line => line.slice(marker.length)).filter(validRoot);
    if (paths.length) return [...new Set(paths)];
  }
  return [];
}
