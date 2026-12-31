import { pairedPrefix } from "./pairedStorage";
import type { AppServerEvent, WorkspaceInfo, WorkspaceSettings } from "@/types";
import { normalizeRootPath } from "@threads/utils/threadNormalize";

type Params = Record<string, unknown>;
type Request = <T>(hostId: string, method: string, params: Params) => Promise<T>;
type Page = { data: Params[]; nextCursor?: string | null };
type ThreadResult = { thread: Params; initialTurnsPage?: Page };
type SavedProject = Pick<WorkspaceInfo, "id" | "path" | "parentId" | "worktree"> & {
  name?: string;
  settings?: WorkspaceSettings;
  hidden?: boolean;
};
type CreateWorktree = (options: {
  cwd: string;
  branch: string;
  copyAgentsMd: boolean;
  worktreesFolder?: string;
}) => Promise<string>;
type CachedPage = { response: Promise<Page>; expiresAt: number };

const PAGE_SIZE = 40;
const DISCOVERY_PAGES = 3;
const CACHE_MS = 5_000;
const THREAD_SOURCES = [
  "cli", "vscode", "appServer", "subAgentReview", "subAgentCompact", "subAgentThreadSpawn", "unknown",
];
// Full tool output for a single turn can exceed the broker frame limit.
const TURN_PAGE = { limit: 6, itemsView: "summary", sortDirection: "desc" };
const THREAD_CONFIG = { thread_unload_delay_secs: 0 };

function string(value: unknown) {
  return typeof value === "string" ? value : "";
}

function field(value: unknown, key: string) {
  return value && typeof value === "object" && key in value ? (value as Params)[key] : undefined;
}

function requiredString(args: Params, key: string) {
  const value = string(args[key]);
  if (!value.trim()) throw new Error(`Missing ${key} for Codex Remote.`);
  return value;
}

function workspaceId(path: string) {
  return `paired:${normalizeRootPath(path)}`;
}

function isAbsolutePath(path: string) {
  return path.startsWith("/") || /^([a-z]:[\\/]|\\\\)/i.test(path);
}

function readProjects(key: string): SavedProject[] {
  try {
    const saved: unknown = JSON.parse(globalThis.localStorage?.getItem(key) ?? "[]");
    return Array.isArray(saved)
      ? saved.filter((entry): entry is SavedProject =>
        Boolean(string(field(entry, "id"))) && isAbsolutePath(string(field(entry, "path"))))
      : [];
  } catch {
    return [];
  }
}

function buildInput(args: Params) {
  const input: Params[] = [];
  const text = string(args.text).trim();
  if (text) input.push({ type: "text", text, text_elements: [] });
  if (Array.isArray(args.images)) {
    for (const url of args.images) {
      if (typeof url !== "string" || !/^(data:image\/|https?:\/\/)/i.test(url)) {
        throw new Error("Codex Remote needs an uploaded image or an image URL.");
      }
      input.push({ type: "image", url });
    }
  }
  if (Array.isArray(args.appMentions)) {
    for (const mention of args.appMentions) {
      const path = string(field(mention, "path"));
      const name = string(field(mention, "name")).trim();
      if (!name || !path.startsWith("app://") || path.length === 6) {
        throw new Error("Invalid app mention.");
      }
      input.push({ type: "mention", path, name });
    }
  }
  if (!input.length) throw new Error("Enter a message to send.");
  return input;
}

export function createPairedAdapter(hostId: string, request: Request, createWorktree?: CreateWorktree, scope = "legacy") {
  const send = <T>(method: string, params: Params = {}) => request<T>(hostId, method, params);
  const wrap = async (method: string, params?: Params) => ({ result: await send(method, params) });

  const storageKey = pairedPrefix(scope, hostId) + "projects";
  const saved = new Map(readProjects(storageKey).map(project => [project.id, project]));
  const projects = new Map<string, WorkspaceInfo>();
  const owners = new Map<string, string>();
  const threadPaths = new Map<string, string>();
  const projectByRemoteId = new Map<string, WorkspaceInfo>();
  const pages = new Map<string, CachedPage>();
  let discoveredAt = 0;
  let discovering: Promise<void> | undefined;

  function saveProject(project: SavedProject) {
    saved.set(project.id, project);
    try {
      globalThis.localStorage?.setItem(storageKey, JSON.stringify([...saved.values()]));
    } catch {
      // The connection remains useful if local storage is unavailable.
    }
  }

  function persistProject(project: WorkspaceInfo, hidden = false) {
    const { id, path, name, parentId, worktree, settings } = project;
    saveProject({ id, path, name, settings, hidden, ...(worktree && { parentId, worktree }) });
  }

  function ensureProject(path: string, id = workspaceId(path)) {
    const previous = projects.get(id);
    if (previous) return previous;
    const stored = saved.get(id);
    const worktree = stored?.worktree;
    const project: WorkspaceInfo = {
      id,
      name: string(stored?.name) || path.split(/[\\/]+/).filter(Boolean).pop() || path,
      path,
      connected: true,
      kind: worktree ? "worktree" : "main",
      ...(worktree && { worktree, parentId: stored?.parentId }),
      settings: stored?.settings ?? { sidebarCollapsed: false },
    };
    projects.set(id, project);
    return project;
  }

  function findProjectForPath(path: string) {
    const normalized = normalizeRootPath(path);
    let match: WorkspaceInfo | undefined;
    let longest = -1;
    for (const project of projectByRemoteId.values()) {
      for (const root of project.codexProject?.rootPaths ?? []) {
        const prefix = normalizeRootPath(root);
        if (prefix.length > longest && (normalized === prefix || normalized.startsWith(`${prefix}/`))) {
          match = project;
          longest = prefix.length;
        }
      }
    }
    return match;
  }

  function registeredProjectForPath(path: string) {
    const normalized = normalizeRootPath(path);
    let match: WorkspaceInfo | undefined;
    let longest = -1;
    for (const project of saved.values()) {
      const root = normalizeRootPath(project.path);
      if (project.id !== workspaceId(project.path) || root.length <= longest) continue;
      if (normalized === root || normalized.startsWith(`${root}/`)) {
        match = projects.get(project.id);
        longest = root.length;
      }
    }
    return match;
  }

  function rememberThread(thread: Params, fallback?: WorkspaceInfo) {
    const id = string(thread.id);
    const path = string(thread.cwd);
    if (!id) return undefined;
    if (isAbsolutePath(path)) threadPaths.set(id, path);
    const registered = isAbsolutePath(path) ? registeredProjectForPath(path) : undefined;
    const explicit = projectByRemoteId.get(string(thread.projectId ?? thread.project_id));
    const known = owners.get(id);
    const previous = known ? projects.get(known) : undefined;
    const project = registered ?? explicit ?? fallback ?? previous ??
      (isAbsolutePath(path) ? findProjectForPath(path) ?? ensureProject(path) : undefined);
    if (project) owners.set(id, project.id);
    return project?.id;
  }

  function registerPath(project: WorkspaceInfo) {
    projects.set(project.id, project);
    persistProject(project);
    pages.clear();
    for (const [id, path] of threadPaths) {
      const workspace = registeredProjectForPath(path);
      if (workspace?.id === project.id) owners.set(id, project.id);
    }
    return project;
  }

  async function discoverCanonicalProjects() {
    let cursor: string | null = null;
    const seen = new Set<string>();
    do {
      // Older hosts can still discover workspaces from the thread index.
      const page: Page | undefined = await send<Page>("project/list", { cursor }).catch(() => undefined);
      if (!Array.isArray(page?.data)) return;
      for (const item of page.data) {
        const remoteId = string(item.id);
        const roots = (Array.isArray(item.roots) ? item.roots : [])
          .map(root => string(field(root, "path"))).filter(isAbsolutePath);
        const path = roots[0];
        if (!remoteId || !path) continue;
        const project = ensureProject(path, `paired-project:${remoteId}`);
        const canonical: WorkspaceInfo = {
          ...project,
          name: string(item.name).trim() || project.name,
          path,
          codexProject: { ids: [remoteId], rootPaths: roots, threadIds: [], discovered: true },
        };
        projects.set(project.id, canonical);
        projectByRemoteId.set(remoteId, canonical);
      }
      cursor = page.nextCursor ?? null;
      if (!cursor || seen.has(cursor)) return;
      seen.add(cursor);
    } while (cursor);
  }

  async function threadPage(cursor: string | null, limit: number, sortKey: string, rootsReady?: Promise<void>) {
    const key = JSON.stringify([cursor, limit, sortKey]);
    const cached = pages.get(key);
    if (cached && Date.now() < cached.expiresAt) return cached.response;
    for (const [pageKey, page] of pages) {
      if (Date.now() >= page.expiresAt) pages.delete(pageKey);
    }
    const requestPage = send<Page>("thread/list", {
      cursor, limit, sortKey, sourceKinds: THREAD_SOURCES, archived: false, useStateDbOnly: true,
    });
    // Fetch both indexes concurrently, but assign chats only after project roots are known.
    const response = Promise.all([requestPage, rootsReady]).then(([page]) => {
      const data = page.data.map(thread => {
        const owner = rememberThread(thread);
        const explicit = projectByRemoteId.get(string(thread.projectId ?? thread.project_id));
        if (explicit && owner && owner !== explicit.id) {
          // The workspace list uses cwd when a thread belongs to a registered worktree.
          return { ...thread, projectId: undefined, project_id: undefined };
        }
        return thread;
      });
      entry.expiresAt = Date.now() + CACHE_MS;
      return { ...page, data };
    }).catch(error => {
      if (pages.get(key) === entry) pages.delete(key);
      throw error;
    });
    const entry: CachedPage = { response, expiresAt: Infinity };
    pages.set(key, entry);
    return response;
  }

  async function listProjects() {
    if (!discovering && Date.now() - discoveredAt >= CACHE_MS) {
      discovering = (async () => {
        const roots = discoverCanonicalProjects();
        const [, first] = await Promise.all([roots, threadPage(null, PAGE_SIZE, "updated_at", roots)]);
        let cursor = first.nextCursor;
        const seen = new Set<string>();
        while (!projectByRemoteId.size && cursor && !seen.has(cursor) && seen.size < DISCOVERY_PAGES - 1) {
          seen.add(cursor);
          const page = await threadPage(cursor, PAGE_SIZE, "updated_at");
          cursor = page.nextCursor;
        }
        discoveredAt = Date.now();
      })().finally(() => { discovering = undefined; });
    }
    await discovering;
    return [...projects.values()].filter(project => !saved.get(project.id)?.hidden);
  }

  function getProject(id: string) {
    const project = projects.get(id);
    if (!project || saved.get(id)?.hidden) throw new Error("This project is unavailable on the paired computer.");
    return project;
  }

  function getThread(args: Params, project: WorkspaceInfo) {
    const id = requiredString(args, "threadId");
    const owner = owners.get(id);
    if (owner && owner !== project.id) throw new Error("This chat belongs to a different project.");
    return id;
  }

  async function readHistory(threadId: string, full: boolean) {
    const turns: Params[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const page: Page = await send<Page>("thread/turns/list", { threadId, ...TURN_PAGE, deferImages: true, cursor });
      turns.push(...page.data);
      cursor = page.nextCursor ?? null;
      if (!full || !cursor) break;
      if (seen.has(cursor)) throw new Error("Codex Remote returned a repeated history cursor.");
      seen.add(cursor);
    } while (cursor);
    return { data: turns, nextCursor: cursor };
  }

  function withHistory(result: ThreadResult, page: Page) {
    return {
      result: { thread: { ...result.thread, turns: [...page.data].reverse() } },
      hasEarlierTurns: Boolean(page.nextCursor),
      ...(page.nextCursor && { olderCursor: page.nextCursor }),
    };
  }

  async function resumeThread(project: WorkspaceInfo, threadId: string) {
    try {
      const result = await send<ThreadResult>("thread/resume", {
        threadId, excludeTurns: true, initialTurnsPage: TURN_PAGE, config: THREAD_CONFIG,
      });
      rememberThread(result.thread, project);
      if (result.initialTurnsPage) return withHistory(result, result.initialTurnsPage);
      if (Array.isArray(result.thread.turns) && result.thread.turns.length) return { result };
      return withHistory(result, await readHistory(threadId, false));
    } catch (error) {
      if (!String(error).includes("already has an active writer")) throw error;
      const result = await send<ThreadResult>("thread/read", { threadId, includeTurns: false });
      rememberThread(result.thread, project);
      return { ...withHistory(result, await readHistory(threadId, false)), activeWriterElsewhere: true };
    }
  }

  async function listModels() {
    const data: Params[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const page: Page = await send<Page>("model/list", { cursor });
      data.push(...page.data);
      cursor = page.nextCursor ?? null;
      if (cursor && seen.has(cursor)) throw new Error("Codex Remote returned a repeated model cursor.");
      if (cursor) seen.add(cursor);
    } while (cursor);
    return { result: { data, nextCursor: null } };
  }

  async function directory(path: string) {
    if (!isAbsolutePath(path)) return false;
    const result = await send<{ isDirectory: boolean }>("fs/getMetadata", { path });
    return result.isDirectory;
  }

  async function invoke(command: string, args: Params): Promise<unknown> {
    switch (command) {
      case "list_workspaces":
        return listProjects();
      case "is_workspace_path_dir":
        return directory(string(args.path));
      case "add_workspace": {
        const path = requiredString(args, "path").trim();
        if (!await directory(path)) throw new Error("Enter an absolute folder path on the paired computer.");
        const canonical = findProjectForPath(path);
        const project = projects.get(workspaceId(path)) ??
          (canonical && normalizeRootPath(canonical.path) === normalizeRootPath(path) ? canonical : ensureProject(path));
        return registerPath(project);
      }
      case "add_worktree": {
        if (!createWorktree) throw new Error("Worktree creation is unavailable with Codex Remote pairing.");
        const parent = getProject(requiredString(args, "parentId"));
        if (parent.kind === "worktree") throw new Error("Cannot create a worktree from another worktree.");
        const branch = requiredString(args, "branch").trim();
        const worktreesFolder = parent.settings.worktreesFolder?.trim();
        const path = await createWorktree({
          cwd: parent.path,
          branch,
          copyAgentsMd: args.copyAgentsMd !== false,
          ...(worktreesFolder && { worktreesFolder }),
        });
        if (!isAbsolutePath(path) || normalizeRootPath(path) === normalizeRootPath(parent.path)) {
          throw new Error("The paired computer did not return a linked worktree path.");
        }
        if (!saved.has(parent.id)) persistProject(parent);
        return registerPath({
          id: workspaceId(path),
          name: string(args.name).trim() || branch,
          path,
          connected: true,
          kind: "worktree",
          parentId: parent.id,
          worktree: { branch },
          settings: { sidebarCollapsed: false },
        });
      }
      case "update_workspace_settings": {
        const project = getProject(requiredString(args, "id"));
        const settings = { ...project.settings, ...(args.settings as WorkspaceSettings) };
        const updated = { ...project, settings };
        projects.set(project.id, updated);
        persistProject(updated);
        return updated;
      }
      case "remove_workspace": {
        const project = getProject(requiredString(args, "id"));
        persistProject(project, true);
        return null;
      }
      case "connect_workspace":
        getProject(requiredString(args, "id"));
        return null;
      case "account_read":
        return wrap("account/read", { refreshToken: false });
      case "account_rate_limits":
        return wrap("account/rateLimits/read");
      case "model_list":
        return listModels();
      case "collaboration_mode_list":
        return wrap("collaborationMode/list");
      case "experimental_feature_list":
        return wrap("experimentalFeature/list", { cursor: args.cursor ?? null, limit: args.limit ?? null });
      case "apps_list":
      case "prompts_list":
      case "list_mcp_server_status":
        return { result: { data: [], nextCursor: null } };
      case "thread_live_subscribe":
      case "thread_live_unsubscribe":
      case "set_workspace_runtime_codex_args":
      case "set_tray_recent_threads":
      case "set_tray_session_usage":
        return null;
    }

    const id = string(args.workspaceId);
    if (!id) throw new Error("This action is unavailable with Codex Remote pairing.");
    const project = getProject(id);
    const cwd = project.path;
    switch (command) {
      case "worktree_setup_status":
        return { shouldRun: false, script: null };
      case "list_threads":
        return { result: await threadPage(
          string(args.cursor) || null,
          Math.min(typeof args.limit === "number" ? args.limit : PAGE_SIZE, PAGE_SIZE),
          string(args.sortKey) || "updated_at",
        ) };
      case "start_thread": {
        const result = await send<ThreadResult>("thread/start", {
          cwd, config: THREAD_CONFIG, projectId: project.codexProject?.ids[0],
        });
        rememberThread(result.thread, project);
        return { result };
      }
      case "get_config_model": {
        const result = await send<{ config: Params }>("config/read", { cwd, includeLayers: false });
        return { model: result.config?.model ?? null };
      }
      case "skills_list":
        return wrap("skills/list", { cwds: [cwd] });
    }

    if (!string(args.threadId)) throw new Error("This action is unavailable with Codex Remote pairing.");
    const threadId = getThread(args, project);
    switch (command) {
      case "resume_thread":
        return resumeThread(project, threadId);
      case "read_thread": {
        if (typeof args.olderCursor === "string") {
          const page = await send<Page>("thread/turns/list", {
            threadId, ...TURN_PAGE, deferImages: true, cursor: args.olderCursor || null,
          });
          return withHistory({ thread: { id: threadId } }, page);
        }
        const result = await send<ThreadResult>("thread/read", { threadId, includeTurns: false });
        rememberThread(result.thread, project);
        return args.includeTurns === true
          ? withHistory(result, await readHistory(threadId, true))
          : { result };
      }
      case "send_user_message": {
        const input = buildInput(args);
        if (args.accessMode === "full-access") {
          throw new Error("Use the remote computer's permissions or select Read Only.");
        }
        const params: Params = { threadId, cwd: threadPaths.get(threadId) ?? cwd, input };
        if (args.accessMode === "read-only") params.sandboxPolicy = { type: "readOnly" };
        for (const key of ["model", "effort", "collaborationMode"]) {
          if (args[key] !== undefined && args[key] !== null) params[key] = args[key];
        }
        if (args.serviceTier !== undefined) params.serviceTier = args.serviceTier;
        return wrap("turn/start", params);
      }
      case "turn_interrupt":
        return wrap("turn/interrupt", { threadId, turnId: requiredString(args, "turnId") });
      case "turn_steer":
        return wrap("turn/steer", { threadId, expectedTurnId: requiredString(args, "turnId"), input: buildInput(args) });
      case "release_thread":
        return wrap("thread/unsubscribe", { threadId });
      case "compact_thread":
        return wrap("thread/compact/start", { threadId });
      case "archive_thread": {
        const result = await wrap("thread/archive", { threadId });
        pages.clear();
        return result;
      }
      case "set_thread_name": {
        const result = await wrap("thread/name/set", { threadId, name: requiredString(args, "name") });
        pages.clear();
        return result;
      }
      case "fork_thread": {
        const result = await send<ThreadResult>("thread/fork", { threadId, cwd, excludeTurns: true });
        rememberThread(result.thread, project);
        return { result };
      }
      default:
        throw new Error("This action is unavailable with Codex Remote pairing.");
    }
  }

  function event(method: string, params: Params): AppServerEvent | null {
    const thread = field(params, "thread");
    const turn = field(params, "turn");
    const id = string(params?.threadId ?? params?.thread_id ??
      field(thread, "id") ?? field(turn, "threadId") ?? field(turn, "thread_id"));
    const owner = id && (owners.get(id) ?? (
      thread && typeof thread === "object" ? rememberThread(thread as Params) : undefined
    ));
    const workspace = owner || (!id && [...projects.keys()].find(key => !saved.get(key)?.hidden));
    if (!workspace || saved.get(workspace)?.hidden) return null;
    if (method === "thread/started" || method === "thread/archived" || method === "thread/name/updated" ||
      method === "turn/completed") {
      pages.clear();
    }
    return { workspace_id: workspace, message: { method, params } };
  }

  for (const project of saved.values()) ensureProject(project.path, project.id);
  return { invoke, event, path: (id: string) => projects.get(id)?.path };
}
