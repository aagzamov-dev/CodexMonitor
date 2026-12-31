import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildWorkspacePathLookup, resolveThreadWorkspace } from "@threads/utils/threadActionHelpers";
import type { WorkspaceInfo } from "@/types";
import { createPairedAdapter } from "./pairedAdapter";

type Params = Record<string, unknown>;
const thread = { id: "t1", cwd: "/work/alpha", name: "First" };
const other = { id: "t2", cwd: "/work/beta", name: "Second" };

function setup(
  reply: (method: string, params: Params) => unknown = () => ({}),
  createWorktree?: (options: {
    cwd: string;
    branch: string;
    copyAgentsMd: boolean;
    worktreesFolder?: string;
  }) => Promise<string>,
  threads: Params[] = [thread],
) {
  const requests = vi.fn(async (_host: string, method: string, params: Params) =>
    method === "thread/list"
      ? params.cursor === "older"
        ? { data: [other], nextCursor: null }
        : { data: threads, nextCursor: "older" }
      : reply(method, params),
  );
  const adapter = createPairedAdapter("my-pc", async <T>(...args: Parameters<typeof requests>) =>
    (await requests(...args)) as T,
    createWorktree,
  );
  return { adapter, requests };
}

describe("paired app command adapter", () => {
  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      setItem: (key: string, value: string) => stored.set(key, value),
      getItem: (key: string) => stored.get(key) ?? null,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("discovers project folders on the remote host and reuses discovery during list refreshes", async () => {
    const { adapter, requests } = setup();
    const [projects, concurrent] = await Promise.all([
      adapter.invoke("list_workspaces", {}),
      adapter.invoke("list_workspaces", {}),
    ]);
    expect(projects).toBeDefined();
    expect(projects).toEqual(concurrent);
    expect(requests).toHaveBeenCalledTimes(3);
    const projectList = projects as Array<{ id: string; name: string; path: string }>;
    expect(projectList.map(({ name, path }) => ({ name, path }))).toEqual([
      { name: "alpha", path: "/work/alpha" },
      { name: "beta", path: "/work/beta" },
    ]);
    expect(adapter.path(projectList[1].id)).toBe("/work/beta");
    await expect(adapter.invoke("list_threads", { workspaceId: projectList[0].id, limit: 40, sortKey: "updated_at" }))
      .resolves.toEqual({ result: { data: [thread], nextCursor: "older" } });
    expect(requests).toHaveBeenCalledTimes(3);
  });

  it("starts the thread index alongside project discovery but waits for canonical roots", async () => {
    let finish!: (result: unknown) => void;
    const projectList = new Promise(resolve => { finish = resolve; });
    const { adapter, requests } = setup(method => method === "project/list" ? projectList : {});
    const loading = adapter.invoke("list_workspaces", {});
    const started = requests.mock.calls.map(([, method]) => method);
    finish({ data: [{ id: "p1", name: "Root", roots: [{ path: "/work" }] }] });
    const projects = await loading as WorkspaceInfo[];
    expect(started).toEqual(["project/list", "thread/list"]);
    expect(projects.map(project => project.id)).toEqual(["paired-project:p1"]);
    expect(adapter.path("paired-project:p1")).toBe("/work");
  });

  it("reuses a slow initial page when the sidebar loads after discovery", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(10000);
    try {
      let finish!: (result: unknown) => void;
      const projectList = new Promise(resolve => { finish = resolve; });
      const { adapter, requests } = setup(method => method === "project/list" ? projectList : {});
      const loading = adapter.invoke("list_workspaces", {});
      clock.mockReturnValue(18000);
      finish({ data: [{ id: "p1", roots: [{ path: "/work" }] }] });
      await loading;
      const args = { workspaceId: "paired-project:p1", limit: 40, sortKey: "updated_at" };
      await adapter.invoke("list_threads", args);
      expect(requests).toHaveBeenCalledTimes(2);
      clock.mockReturnValue(24000);
      await adapter.invoke("list_threads", args);
      expect(requests).toHaveBeenCalledTimes(3);
    } finally {
      clock.mockRestore();
    }
  });

  it("uses official project names and includes folders with no chats", async () => {
    const { adapter, requests } = setup(method => method === "project/list" ? {
      data: [
        { id: "project-1", name: "Alpha Project", roots: [{ path: "/work/alpha" }] },
        { id: "project-2", name: "Empty Project", roots: [{ path: "/work/empty" }] },
      ],
      nextCursor: null,
    } : { thread: { id: "new-chat", cwd: "/work/empty" } });
    const projects = await adapter.invoke("list_workspaces", {}) as Array<{ id: string; name: string }>;
    expect(projects.map(({ name }) => name)).toEqual(["Alpha Project", "Empty Project"]);
    await adapter.invoke("start_thread", { workspaceId: projects[1].id });
    expect(requests).toHaveBeenLastCalledWith("my-pc", "thread/start", expect.objectContaining({
      cwd: "/work/empty",
      projectId: "project-2",
    }));
  });

  it("hydrates the last saved turn and routes live events by thread ownership", async () => {
    const { adapter, requests } = setup(() => ({
      thread,
      initialTurnsPage: { data: [{ id: "turn" }], nextCursor: "earlier" },
    }));
    const [workspace] = (await adapter.invoke("list_workspaces", {})) as Array<{ id: string }>;
    expect(await adapter.invoke("resume_thread", { threadId: "t1", workspaceId: workspace.id }))
      .toEqual({
        result: { thread: { ...thread, turns: [{ id: "turn" }] } },
        hasEarlierTurns: true, olderCursor: "earlier",
      });
    expect(requests).toHaveBeenLastCalledWith("my-pc", "thread/resume", expect.objectContaining({ threadId: "t1", initialTurnsPage: expect.objectContaining({itemsView:"summary"}) }));
    expect(adapter.event("item/agentMessage/delta", { threadId: "t1", delta: "hello" })).toEqual({
      workspace_id: workspace.id,
      message: { method: "item/agentMessage/delta", params: { threadId: "t1", delta: "hello" } },
    });
    expect(adapter.event("turn/started", { threadId: "unrelated" })).toBeNull();
  });

  it("loads all history in chronological order and keeps an externally owned chat read-only", async () => {
    const { adapter, requests } = setup((method, params) => {
      if (method === "thread/resume") throw new Error("Thread already has an active writer");
      if (method === "thread/read") return { thread };
      if (method === "thread/turns/list") {
        return params.cursor === "earlier"
          ? { data: [{ id: "old" }], nextCursor: null }
          : { data: [{ id: "new" }], nextCursor: "earlier" };
      }
      return {};
    });
    const [workspace] = await adapter.invoke("list_workspaces", {}) as Array<{ id: string }>;
    const args = { workspaceId: workspace.id, threadId: "t1" };
    await expect(adapter.invoke("resume_thread", args)).resolves.toEqual({
      result: { thread: { ...thread, turns: [{ id: "new" }] } },
      hasEarlierTurns: true, olderCursor: "earlier",
      activeWriterElsewhere: true,
    });
    requests.mockClear();
    await expect(adapter.invoke("read_thread", { ...args, includeTurns: true, olderCursor: "earlier" })).resolves.toEqual({
      result: { thread: { id: "t1", turns: [{ id: "old" }] } },
      hasEarlierTurns: false,
    });
    expect(requests).toHaveBeenCalledTimes(1);
    await expect(adapter.invoke("read_thread", { ...args, includeTurns: true })).resolves.toEqual({
      result: { thread: { ...thread, turns: [{ id: "old" }, { id: "new" }] } },
      hasEarlierTurns: false,
    });
    expect(requests).toHaveBeenLastCalledWith("my-pc", "thread/turns/list", expect.objectContaining({ cursor: "earlier", itemsView:"summary", deferImages:true }));
  });

  it("saves a manually added remote folder and its settings for that computer alone", async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      setItem: (key: string, value: string) => stored.set(key, value),
      getItem: (key: string) => stored.get(key) ?? null,
    });
    try {
      const { adapter, requests } = setup(method => method === "fs/getMetadata" ? { isDirectory: true } : {});
      const workspace = await adapter.invoke("add_workspace", { path: "/work/manual" }) as { id: string };
      expect(requests).toHaveBeenLastCalledWith("my-pc", "fs/getMetadata", { path: "/work/manual" });
      await adapter.invoke("update_workspace_settings", { id: workspace.id, settings: { sidebarCollapsed: true } });
      const anotherWindow = setup().adapter;
      const differentHost = createPairedAdapter("other-pc", async () => { throw new Error("unexpected RPC"); });
      expect(anotherWindow.path(workspace.id)).toBe("/work/manual");
      expect(differentHost.path(workspace.id)).toBeUndefined();
      expect(await anotherWindow.invoke("list_workspaces", {})).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: workspace.id, settings: { sidebarCollapsed: true } }),
      ]));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("creates a linked workspace, persists it for its host, and sends chats from its own directory", async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      setItem: (key: string, value: string) => stored.set(key, value),
      getItem: (key: string) => stored.get(key) ?? null,
    });
    try {
      const path = "/remote/worktrees/feature";
      const createWorktree = vi.fn().mockResolvedValue(path);
      const reply = (method: string) => {
        if (method === "project/list") {
          return { data: [{ id: "project-1", roots: [{ path: "/work/alpha" }] }] };
        }
        return { thread: { id: "worktree-thread", cwd: path, projectId: "project-1" } };
      };
      const { adapter } = setup(reply, createWorktree);
      const [parent] = await adapter.invoke("list_workspaces", {}) as Array<{ id: string }>;
      await adapter.invoke("update_workspace_settings", {
        id: parent.id, settings: { worktreesFolder: "/remote/worktrees" },
      });
      const worktree = await adapter.invoke("add_worktree", {
        parentId: parent.id, branch: "feature/linked", name: "Linked Project", copyAgentsMd: false,
      }) as { id: string };
      expect(createWorktree).toHaveBeenCalledWith({
        cwd: "/work/alpha", branch: "feature/linked", copyAgentsMd: false, worktreesFolder: "/remote/worktrees",
      });
      expect(worktree).toMatchObject({
        name: "Linked Project", path, kind: "worktree", parentId: parent.id, connected: true,
        worktree: { branch: "feature/linked" },
      });
      await expect(adapter.invoke("worktree_setup_status", { workspaceId: worktree.id }))
        .resolves.toEqual({ shouldRun: false, script: null });
      await adapter.invoke("update_workspace_settings", {
        id: worktree.id, settings: { sidebarCollapsed: true },
      });

      const reopened = setup(reply);
      expect(await reopened.adapter.invoke("list_workspaces", {})).toEqual(expect.arrayContaining([
        expect.objectContaining({ ...worktree, settings: { sidebarCollapsed: true } }),
      ]));
      expect(createPairedAdapter("other-pc", async () => { throw new Error("unexpected RPC"); }).path(worktree.id))
        .toBeUndefined();
      await reopened.adapter.invoke("start_thread", { workspaceId: worktree.id });
      expect(reopened.requests).toHaveBeenLastCalledWith("my-pc", "thread/start", expect.objectContaining({ cwd: path }));
      expect(reopened.adapter.event("turn/started", { threadId: "worktree-thread" })?.workspace_id)
        .toBe(worktree.id);
      await reopened.adapter.invoke("send_user_message", {
        workspaceId: worktree.id, threadId: "worktree-thread", text: "hello",
      });
      expect(reopened.requests).toHaveBeenLastCalledWith("my-pc", "turn/start", expect.objectContaining({ cwd: path }));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("opens a worktree created outside Monitor at its exact remote path", async () => {
    const path = "/work/alpha-external";
    const externalThread = { id: "external-thread", cwd: path, projectId: "project-1" };
    const { adapter, requests } = setup(method => {
      if (method === "project/list") {
        return { data: [{ id: "project-1", roots: [{ path: "/work/alpha" }, { path }] }] };
      }
      if (method === "fs/getMetadata") return { isDirectory: true };
      return { thread: externalThread };
    }, undefined, [externalThread]);
    const [parent] = await adapter.invoke("list_workspaces", {}) as WorkspaceInfo[];
    expect(adapter.event("turn/started", { threadId: externalThread.id })?.workspace_id).toBe(parent.id);
    const workspace = await adapter.invoke("add_workspace", { path }) as WorkspaceInfo;
    expect(workspace.id).not.toBe(parent.id);
    expect(workspace.path).toBe(path);
    expect(adapter.event("turn/started", { threadId: externalThread.id })?.workspace_id).toBe(workspace.id);
    const list = await adapter.invoke("list_threads", { workspaceId: workspace.id }) as {
      result: { data: Params[] };
    };
    expect(resolveThreadWorkspace(
      list.result.data[0],
      buildWorkspacePathLookup([parent, workspace]),
      new Set([parent.id, workspace.id]),
    )).toBe(workspace.id);
    await adapter.invoke("start_thread", { workspaceId: workspace.id });
    expect(requests).toHaveBeenLastCalledWith("my-pc", "thread/start", expect.objectContaining({ cwd: path }));
  });

  it("does not register a worktree when the host rejects creation", async () => {
    const createWorktree = vi.fn().mockRejectedValue(new Error("Branch is already checked out"));
    const { adapter } = setup(() => ({}), createWorktree);
    const before = await adapter.invoke("list_workspaces", {}) as Array<{ id: string }>;
    await expect(adapter.invoke("add_worktree", { parentId: before[0].id, branch: "main" }))
      .rejects.toThrow("Branch is already checked out");
    expect(await adapter.invoke("list_workspaces", {})).toEqual(before);
  });

  it("retains the parent of a saved worktree when its chats no longer appear in discovery", async () => {
    const createWorktree = vi.fn().mockResolvedValue("/work/linked");
    const { adapter } = setup(() => ({}), createWorktree);
    const [parent] = await adapter.invoke("list_workspaces", {}) as WorkspaceInfo[];
    const worktree = await adapter.invoke("add_worktree", {
      parentId: parent.id, branch: "feature",
    }) as WorkspaceInfo;
    expect(createWorktree).toHaveBeenCalledWith({
      cwd: parent.path, branch: "feature", copyAgentsMd: true,
    });
    const reopened = setup(() => ({}), undefined, [other]);
    expect(await reopened.adapter.invoke("list_workspaces", {})).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: parent.id, path: parent.path }),
      expect.objectContaining({ id: worktree.id, parentId: parent.id }),
    ]));
  });

  it.each([{}, { serviceTier: "fast" }, { serviceTier: null }])(
    "preserves service tier $serviceTier when starting a paired turn",
    async (options) => {
      const { adapter, requests } = setup(() => ({ turn: { id: "turn" } }));
      const [workspace] = await adapter.invoke("list_workspaces", {}) as WorkspaceInfo[];
      await adapter.invoke("send_user_message", {
        workspaceId: workspace.id, threadId: "t1", text: "hello", ...options,
      });
      expect(requests).toHaveBeenLastCalledWith("my-pc", "turn/start", {
        threadId: "t1", cwd: "/work/alpha", input: [{ type: "text", text: "hello", text_elements: [] }],
        ...options,
      });
    },
  );

  it("keeps sends on the selected remote host and validates thread ownership and attachments", async () => {
    const { adapter, requests } = setup(() => ({ turn: { id: "turn" } }));
    const [alpha, beta] = (await adapter.invoke("list_workspaces", {})) as Array<{ id: string }>;
    await expect(adapter.invoke("send_user_message", { workspaceId: beta.id, threadId: "t1", text: "a" }))
      .rejects.toThrow("different project");
    await expect(adapter.invoke("send_user_message", { workspaceId: alpha.id, threadId: "t1", text: "a", images: ["/local/path.png"] }))
      .rejects.toThrow("image");
    await expect(adapter.invoke("send_user_message", { workspaceId: alpha.id, threadId: "t1", text: " a ", accessMode: "read-only" }))
      .resolves.toEqual({ result: { turn: { id: "turn" } } });
    expect(requests).toHaveBeenLastCalledWith("my-pc", "turn/start", {
      threadId: "t1", cwd: "/work/alpha", input: [{ type: "text", text: "a", text_elements: [] }],
      sandboxPolicy: { type: "readOnly" },
    });
    await expect(adapter.invoke("open_workspace_in", { workspaceId: alpha.id })).rejects.toThrow("unavailable");
    expect(requests).toHaveBeenCalledTimes(4);
  });
});
