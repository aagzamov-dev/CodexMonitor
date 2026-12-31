// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GitRepositorySections } from "./GitRepositorySections";
import type { ChatTargets } from "./ChatRepositories";

const remote = vi.hoisted(() => ({ pairedHost: undefined as undefined | { name: string } }));
vi.mock("@/services/pairedHost", () => remote);
vi.mock("@/services/tauri", () => ({ pickWorkspacePath: vi.fn(async () => "/chosen") }));

afterEach(() => {
  cleanup();
  remote.pairedHost = undefined;
});

function setup() {
  const targets: ChatTargets = {
    primary: "/code/project",
    paths: ["/client/api", "/server/api"],
    selected: "/server/api",
    workspace: null,
    chatKey: "chat",
    add: vi.fn().mockResolvedValue(undefined),
    select: vi.fn(),
  };
  const actions = {
    targets,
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
