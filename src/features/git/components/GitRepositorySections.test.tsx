// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GitRepositorySections } from "./GitRepositorySections";
import { GitDiffPanel } from "./GitDiffPanel";
import type { ChatTargets } from "./ChatRepositories";

const remote = vi.hoisted(() => ({ pairedHost: undefined as undefined | { name: string } }));
vi.mock("@/services/pairedHost", () => remote);
vi.mock("@/services/tauri", () => ({ pickWorkspacePath: vi.fn(async () => "/chosen"), listGitBranches: vi.fn(async () => ({branches:[{name:"client-only"}]})), checkoutGitBranch:vi.fn() }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  remote.pairedHost = undefined;
});

function setup() {
  const targets: ChatTargets = {
    primary: "/code/project",
    paths: ["/client/api", "/server/api"],
    selected: "/server/api",
    workspace: null,
    workspaceFor: path => ({ id: "scoped:" + path, path, name: "api", connected: true, settings:{sidebarCollapsed:false, gitRoot:path} }),
    refreshSummary: vi.fn(),
    chatKey: "chat",
    projectPaths: ["/code/project", "/code/project/web"],
    scope: "chat",
    setScope: vi.fn(),
    view: "dropdown",
    setView: vi.fn(),
    currentPath: "/server/api",
    summaries: new Map([["/client/api", { branch: "topic", changes: 4 }]]),
    rescan: vi.fn(),
    scanning: false,
    scanError: null,
    chatName: "Fix reactions",
    setPickerOpen: vi.fn(),
    add: vi.fn().mockResolvedValue(undefined),
    select: vi.fn(),
    fetchRepository: vi.fn().mockResolvedValue(undefined),
  };
  const actions = {
    targets,
    changes: 3,
    branchName: "main",
    branches: ["main", "feat/a", "fix/b"].map(name => ({ name, lastCommit: 1 })),
    worktrees: [{ path: "/server/api", branch: "main", isCurrent: true }],
    onCheckout: vi.fn(),
    onCreateBranch: vi.fn(),
    onRefresh: vi.fn(),
    onRefreshStatus: vi.fn(),
    onOpenWorktree: vi.fn(),
    onAddWorktree: vi.fn(),
    onPush: vi.fn(),
    onSync: vi.fn(),
  };
  const view = render(<GitRepositorySections {...actions} />);
  return { actions, ...view };
}

const button = (name: string) => screen.getByRole("button", { name });

it("switches scope and layout while preserving per-repository branch and file counts", () => {
  const { actions, rerender } = setup();
  const { targets } = actions;
  fireEvent.click(button("Repository list"));
  expect(targets.setView).toHaveBeenCalledWith("list");
  rerender(<GitRepositorySections {...actions} targets={{ ...targets, view: "list" }} />);
  const client = button("/client/api");
  expect(within(button("Branches for /client/api")).getByText("topic")).toBeTruthy();
  expect(screen.getByText("4")).toBeTruthy();
  expect(screen.getByText("3")).toBeTruthy();
  fireEvent.click(client);
  expect(targets.select).toHaveBeenCalledWith("/client/api");
  fireEvent.click(screen.getByRole("tab", { name: "Project 2" }));
  expect(targets.setScope).toHaveBeenCalledWith("project");
  rerender(<GitRepositorySections {...actions} targets={{
    ...targets, scope: "project", view: "list", currentPath: targets.primary, selected: null,
  }} />);
  expect(screen.queryByTitle("/client/api")).toBeNull();
  fireEvent.click(button("web"));
  expect(targets.select).toHaveBeenLastCalledWith("/code/project/web");
  fireEvent.click(button("Repository dropdown"));
  expect(targets.setView).toHaveBeenLastCalledWith("dropdown");
});

it("copies the current checkout path from actions and lets the user rescan", async () => {
  const { actions } = setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  fireEvent.click(button("Repository actions"));
  fireEvent.click(button("Copy worktree path"));
  expect(writeText).toHaveBeenCalledWith("/server/api");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(button("Repository actions"));
  fireEvent.click(button("Rescan project"));
  expect(actions.targets.rescan).toHaveBeenCalledOnce();
});

it("shows automatic discovery only once and hides project changes in an empty chat", () => {
  const { actions, unmount } = setup();
  unmount();
  const targets = { ...actions.targets, scope: "project" as const, currentPath: "/code/project" };
  const props = {
    mode: "diff" as const, filePanelMode: "git" as const, onFilePanelModeChange: vi.fn(),
    onModeChange: vi.fn(), branchName: "main", totalAdditions: 1, totalDeletions: 0,
    fileStatus: "1 file changed", logEntries: [], stagedFiles: [],
    unstagedFiles: [{ path: "draft.ts", status: "M", additions: 1, deletions: 0 }],
    gitRootCandidates: [".", "web"], gitRootScanHasScanned: true, onScanGitRoots: vi.fn(),
    onCommit: vi.fn(),
  };
  const { rerender } = render(<GitDiffPanel {...props} repository={{ ...actions, targets }} />);
  expect(screen.queryByText("Scan workspace")).toBeNull();
  expect(button("Changes")).toBeTruthy();
  rerender(<GitDiffPanel {...props} repository={{ ...actions, targets: {
    ...targets, scope: "chat", currentPath: "", selected: null, paths: [],
  } }} />);
  expect(screen.getByText("No repositories in this chat")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Changes" })).toBeNull();
  fireEvent.click(button("Repository actions"));
  expect(button("Copy worktree path").hasAttribute("disabled")).toBe(true);
  expect(button("Add repository…")).toBeTruthy();
});

it("loads dropdown summaries only while open and releases them when dismissed", () => {
  const { actions } = setup();
  const { targets } = actions;
  expect(targets.setPickerOpen).not.toHaveBeenCalled();
  fireEvent.click(button("Repositories"));
  expect(targets.setPickerOpen).toHaveBeenCalledWith(true);
  const picker = screen.getByRole("dialog", { name: "Repositories" });
  expect(within(picker).getByText(targets.chatName!)).toBeTruthy();
  expect(within(picker).getByText("topic")).toBeTruthy();
  fireEvent.keyDown(picker, { key: "Escape" });
  expect(targets.setPickerOpen).toHaveBeenLastCalledWith(false);
  expect(document.activeElement).toBe(button("Repositories"));
});

it("filters branches, validates creation and dismisses the branch picker", async () => {
  const { actions } = setup();
  fireEvent.click(button("Branches"));
  const search = screen.getByRole("textbox", { name: "Find branch" });
  fireEvent.change(search, { target: { value: "feat" } });
  expect(button("Check out feat/a")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Check out fix/b" })).toBeNull();
  fireEvent.keyDown(search, { key: "Escape" });
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(document.activeElement).toBe(button("Branches"));
  fireEvent.click(button("Branches"));
  fireEvent.click(button("Create branch…"));
  const input = screen.getByRole("textbox", { name: "New branch name" });
  fireEvent.change(input, { target: { value: "invalid name" } });
  expect(button("Create branch").hasAttribute("disabled")).toBe(true);
  fireEvent.change(input, { target: { value: "feat/new" } });
  fireEvent.click(button("Create branch"));
  await waitFor(() => expect(actions.onCreateBranch).toHaveBeenCalledWith("feat/new"));
  expect(actions.onCheckout).not.toHaveBeenCalled();
});

it("distinguishes duplicate folder names and only unpins the selected repository", () => {
  const { actions } = setup();
  fireEvent.click(button("Repositories"));
  fireEvent.click(button("/client/api"));
  expect(actions.targets.select).toHaveBeenCalledWith("/client/api");
  fireEvent.click(button("Repository actions"));
  fireEvent.click(button("Remove from chat"));
  expect(actions.targets.select).toHaveBeenLastCalledWith("/server/api", true);
});

it("supports local and remote repository addition even with an unavailable root", async () => {
  const { actions, rerender } = setup();
  rerender(<GitRepositorySections {...actions} unavailable />);
  expect(button("Branches").hasAttribute("disabled")).toBe(true);
  fireEvent.click(button("Repository actions"));
  fireEvent.click(button("Add repository…"));
  await waitFor(() => expect(actions.targets.add).toHaveBeenCalledWith(["/chosen"]));
  remote.pairedHost = { name: "test" };
  fireEvent.click(button("Repository actions"));
  fireEvent.click(button("Add repository…"));
  const path = screen.getByRole("textbox", { name: "Remote repository path" });
  fireEvent.change(path, { target: { value: "/tmp/remote repo " } });
  fireEvent.click(button("Add"));
  await waitFor(() => expect(actions.targets.add).toHaveBeenLastCalledWith(["/tmp/remote repo "]));
});

it("prevents pushing a diverged branch and offers sync instead", async () => {
  const { actions, rerender } = setup();
  fireEvent.click(button("Refresh Git"));
  expect(actions.onRefreshStatus).toHaveBeenCalledOnce();
  rerender(<GitRepositorySections {...actions} publishBranch ahead={1} />);
  fireEvent.click(button("Branches"));
  expect(button("Publish branch")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Sync" })).toBeNull();
  fireEvent.mouseDown(document.body);
  rerender(<GitRepositorySections {...actions} ahead={1} behind={2} />);
  fireEvent.click(button("Branches"));
  expect(button("Push").hasAttribute("disabled")).toBe(true);
  fireEvent.click(button("Sync"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(actions.onSync).toHaveBeenCalledOnce();
});

it("keeps the branch menu recoverable when checkout fails", async () => {
  const { actions } = setup();
  actions.onCheckout.mockRejectedValueOnce(new Error("Local changes would be overwritten."));
  fireEvent.click(button("Branches"));
  fireEvent.click(button("Check out feat/a"));
  expect((await screen.findByRole("alert")).textContent).toBe("Local changes would be overwritten.");
  const search = screen.getByRole("textbox", { name: "Find branch" });
  fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(document.activeElement).toBe(button("Check out feat/a"));
  fireEvent.click(button("Check out fix/b"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(actions.onCheckout).toHaveBeenLastCalledWith("fix/b");
});

it("keeps a newer menu open when an earlier checkout finishes", async () => {
  const { actions } = setup();
  let finish!: () => void;
  actions.onCheckout.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  fireEvent.click(button("Branches"));
  fireEvent.click(button("Check out feat/a"));
  fireEvent.click(button("Repositories"));
  const focused = document.activeElement;
  await act(async () => finish());
  expect(button("/client/api")).toBeTruthy();
  expect(document.activeElement).toBe(focused);
});

it("retains the selected row's branch and count while full status loads", () => {
  const { actions, rerender } = setup();
  rerender(<GitRepositorySections {...actions} branchName="" changes={undefined}
    targets={{...actions.targets, view:"list", currentPath:"/client/api", selected:"/client/api"}} />);
  expect(within(button("Branches")).getByText("topic")).toBeTruthy();
  expect(screen.getByText("4")).toBeTruthy();
});

it("anchors the toolbar menu and branch picker directly below their own triggers", () => {
  const { actions, rerender } = setup();
  rerender(<GitRepositorySections {...actions} targets={{ ...actions.targets, view: "list" }} />);
  const actionsButton = button("Repository actions");
  const bounds = (bottom: number) => ({ top: bottom - 26, bottom } as DOMRect);
  vi.spyOn(actionsButton.closest(".git-toolbar")!, "getBoundingClientRect").mockReturnValue(bounds(126));
  vi.spyOn(actionsButton, "getBoundingClientRect").mockReturnValue(bounds(126));
  fireEvent.click(actionsButton);
  expect(screen.getByRole("dialog").style.top).toBe("29px");
  const branches = button("Branches");
  vi.spyOn(branches, "getBoundingClientRect").mockReturnValue(bounds(182));
  fireEvent.click(branches);
  expect(screen.getByRole("dialog").style.top).toBe("85px");
});

it("uses cached row details during verification and blocks branch and worktree operations", () => {
  const { actions, rerender } = setup();
  rerender(<GitRepositorySections {...actions} verified={false} branchName="older-branch" changes={0}
    targets={{ ...actions.targets, view: "list", currentPath: "/client/api" }} />);
  expect(within(button("Branches")).getByText("topic")).toBeTruthy();
  fireEvent.click(button("Branches"));
  expect(screen.getByText("Checking repository…")).toBeTruthy();
  expect(screen.queryByText("feat/a")).toBeNull();
  expect(screen.getByText("4")).toBeTruthy();
  fireEvent.click(button("Repository actions"));
  expect(screen.queryByText("Switch worktree…")).toBeNull();
  expect(screen.queryByText("New worktree…")).toBeNull();
});

it("reserves the first row while Git checks a new repository", () => {
  const { actions, rerender } = setup();
  rerender(<GitRepositorySections {...actions} verified={false} branchName="" changes={0} />);
  expect(within(button("Branches")).getByText("…")).toBeTruthy();
  expect(screen.queryByText("0")).toBeNull();
  expect(screen.queryByText("HEAD")).toBeNull();
});

it("keeps cached files read-only and avoids a clean claim until Git confirms the target", () => {
  const { actions, unmount } = setup();
  unmount();
  const props = {
    mode: "diff" as const, filePanelMode: "git" as const, onFilePanelModeChange: vi.fn(),
    onModeChange: vi.fn(), branchName: "", totalAdditions: 0, totalDeletions: 0,
    fileStatus: "", logEntries: [], stagedFiles: [], unstagedFiles: [],
    repository: { ...actions, verified: false }, commitMessage: "message", onCommit: vi.fn(), onStageFile: vi.fn(),
  };
  const { rerender } = render(<GitDiffPanel {...props} />);
  expect(screen.queryByText("No changes detected.")).toBeNull();
  rerender(<GitDiffPanel {...props} unstagedFiles={[{ path:"draft.ts", status:"M", additions:1, deletions:0 }]} />);
  expect(document.querySelector(".diff-section")?.textContent).toContain("draft.ts");
  expect(button("Commit").hasAttribute("disabled")).toBe(true);
  expect(screen.queryByRole("button",{name:/Stage file/i})).toBeNull();
});

it("fetches either list row without switching repositories or repeating a pending fetch", async () => {
  const { actions, rerender } = setup();
  const targets = { ...actions.targets, view: "list" as const };
  const onFetch = vi.fn();
  let finish!: () => void;
  vi.mocked(targets.fetchRepository).mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  rerender(<GitRepositorySections {...actions} targets={targets} onFetch={onFetch} behind={87} />);
  fireEvent.click(button("Fetch /client/api"));
  fireEvent.click(button("Fetch /client/api"));
  expect(targets.fetchRepository).toHaveBeenCalledExactlyOnceWith("/client/api");
  expect(targets.select).not.toHaveBeenCalled();
  expect(onFetch).not.toHaveBeenCalled();
  expect(button("Fetch /client/api").querySelector("svg")).toBeTruthy();
  expect(button("Fetch /client/api").getAttribute("aria-busy")).toBe("true");
  await act(async () => { fireEvent.click(button("Fetch /server/api")); });
  expect(button("Fetch /client/api").getAttribute("aria-busy")).toBe("true");
  await act(async () => finish());
  expect(onFetch).toHaveBeenCalledOnce();
  expect(screen.getByText("↓87")).toBeTruthy();
});

it("searches remote refs and asks before creating a tracking worktree", async () => {
  const {actions, rerender} = setup();
  const open = vi.fn();
  rerender(<GitRepositorySections {...actions} onOpenRemote={open} branches={[...actions.branches,
    {name:"team/main",remote:"team",lastCommit:1}]} />);
  fireEvent.click(button("Branches"));
  fireEvent.change(screen.getByLabelText("Find branch"), {target:{value:"team/ma"}});
  fireEvent.click(screen.getByText("team/main"));
  expect(open).not.toHaveBeenCalled();
  expect(button("Check out").hasAttribute("disabled")).toBe(true);
  fireEvent.change(screen.getByLabelText("Local branch name"), {target:{value:"review/main"}});
  await act(async()=>{ fireEvent.click(button("Open in new worktree")); });
  expect(open).toHaveBeenCalledWith("team", "main", "review/main", true);
  expect(actions.onCheckout).not.toHaveBeenCalled();
});

it("uses the matching upstream and exposes a refused switch without falling back to a different remote", async () => {
  const { actions, rerender } = setup();
  const open = vi.fn().mockRejectedValue(new Error("Commit or stash changes first"));
  rerender(<GitRepositorySections {...actions} onOpenRemote={open} branches={[
    {name:"review", upstream:"team/topic", lastCommit:1},
    {name:"origin/topic", remote:"origin", lastCommit:1},
    {name:"team/topic", remote:"team", lastCommit:1},
  ]} />);
  fireEvent.click(button("Branches"));
  fireEvent.click(screen.getByText("team/topic"));
  expect(screen.getByDisplayValue("review")).toBeTruthy();
  await act(async () => { fireEvent.click(button("Switch to local branch")); });
  expect(open).toHaveBeenCalledWith("team","topic","review",false);
  expect(screen.getByRole("alert").textContent).toContain("Commit or stash");
  expect(actions.onCheckout).not.toHaveBeenCalled();
});

it("opens a sibling branch picker and checks out only in that repository", async () => {
  const { actions, rerender } = setup();
  const targets = { ...actions.targets, view: "list" as const };
  rerender(<GitRepositorySections {...actions} targets={targets} />);
  fireEvent.click(button("Branches for /client/api"));
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(screen.queryByText("feat/a")).toBeNull();
  fireEvent.click(await screen.findByRole("button", {name:"Check out client-only"}));
  const { checkoutGitBranch } = await import("@/services/tauri");
  expect(checkoutGitBranch).toHaveBeenCalledWith("scoped:/client/api", "client-only");
  expect(actions.onCheckout).not.toHaveBeenCalled();
  expect(targets.select).not.toHaveBeenCalled();
  await waitFor(() => expect(targets.refreshSummary).toHaveBeenCalledWith("/client/api"));
});

it("keeps the remote worktree action bound to the clicked row during active verification", async () => {
  const { actions, rerender } = setup();
  const { listGitBranches } = await import("@/services/tauri");
  vi.mocked(listGitBranches).mockResolvedValueOnce({
    branches: [{name:"origin/review", remote:"origin", lastCommit:1}],
  });
  const open = vi.fn();
  const targets = { ...actions.targets, view: "list" as const };
  rerender(<GitRepositorySections {...actions} targets={targets} verified={false}
    onOpenRemote={open} onFetch={vi.fn()} />);
  expect(button("Fetch /server/api").hasAttribute("disabled")).toBe(true);
  expect(button("Fetch /client/api").hasAttribute("disabled")).toBe(false);
  fireEvent.click(button("Branches for /client/api"));
  fireEvent.click(await screen.findByText("origin/review"));
  await act(async () => fireEvent.click(button("Open in new worktree")));
  expect(open).toHaveBeenCalledWith("origin", "review", "review", true, "/client/api");
  expect(targets.select).not.toHaveBeenCalled();
});

it("does not replace another row's menu with a late response", async () => {
  const { actions, rerender } = setup();
  const { listGitBranches } = await import("@/services/tauri");
  let resolve!: () => void;
  vi.mocked(listGitBranches).mockImplementationOnce(() => new Promise(done => {
    resolve = () => done({ branches: [{ name:"late", lastCommit:1 }] });
  }));
  rerender(<GitRepositorySections {...actions} targets={{ ...actions.targets, view:"list" }} />);
  fireEvent.click(button("Branches for /client/api"));
  expect(screen.getByText("Loading branches…")).toBeTruthy();
  fireEvent.click(button("Branches"));
  await act(async () => resolve());
  expect(button("Check out feat/a")).toBeTruthy();
  expect(screen.queryByText("late")).toBeNull();
});
