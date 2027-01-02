/** @vitest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { GitLogEntry } from "../../../types";
import { GitDiffPanel } from "./GitDiffPanel";
import { fileManagerName } from "../../../utils/platformPaths";

const menuNew = vi.hoisted(() =>
  vi.fn(async ({ items }) => ({ popup: vi.fn(), items })),
);
const menuItemNew = vi.hoisted(() => vi.fn(async (options) => options));
const clipboardWriteText = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/menu", () => ({
  Menu: { new: menuNew },
  MenuItem: { new: menuItemNew },
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ scaleFactor: () => 1 }),
}));

vi.mock("@tauri-apps/api/dpi", () => ({
  LogicalPosition: class LogicalPosition {
    x: number;
    y: number;
    constructor(x: number, y: number) {
      this.x = x;
      this.y = y;
    }
  },
}));

const revealItemInDir = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
  revealItemInDir: (...args: unknown[]) => revealItemInDir(...args),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: vi.fn(async () => true),
}));

vi.mock("../../../services/toasts", () => ({
  pushErrorToast: vi.fn(),
}));

Object.defineProperty(navigator, "clipboard", {
  value: { writeText: (...args: unknown[]) => clipboardWriteText(...args) },
  configurable: true,
});

const logEntries: GitLogEntry[] = [];

const baseProps = {
  mode: "diff" as const,
  onModeChange: vi.fn(),
  filePanelMode: "git" as const,
  onFilePanelModeChange: vi.fn(),
  branchName: "main",
  totalAdditions: 0,
  totalDeletions: 0,
  fileStatus: "1 file changed",
  logEntries,
  stagedFiles: [],
  unstagedFiles: [],
};

describe("GitDiffPanel", () => {
  it("unstages every staged file with one bulk action", () => {
    const onUnstageAllChanges = vi.fn();
    const onUnstageFile = vi.fn();
    const file = { path: "a.ts", status: "M", additions: 1, deletions: 0 };
    const { container } = render(
      <GitDiffPanel
        {...baseProps}
        stagedFiles={[file, { ...file, path: "b.ts" }]}
        onUnstageAllChanges={onUnstageAllChanges}
        onUnstageFile={onUnstageFile}
      />,
    );

    fireEvent.click(within(container).getByRole("button", { name: "Unstage all changes" }));

    expect(onUnstageAllChanges).toHaveBeenCalledTimes(1);
    expect(onUnstageFile).not.toHaveBeenCalled();
  });

  it("windows large change lists while keeping the last file actionable", () => {
    const files = Array.from({ length: 500 }, (_, index) => ({
      path: `generated/item-${index}.ts`, status: "?", additions: 2, deletions: 0,
    }));
    const onStageFile = vi.fn();
    const { container, rerender } = render(
      <GitDiffPanel {...baseProps} unstagedFiles={files} onStageFile={onStageFile} />,
    );
    const list = container.querySelector(".diff-list")!;
    const rows = container.querySelector(".diff-section-list")!;
    expect(container.querySelectorAll(".diff-row").length).toBeLessThan(80);
    expect(within(container).getByText("500")).toBeTruthy();
    expect(within(container).getByText("item-0")).toBeTruthy();
    const height = parseFloat((rows as HTMLElement).style.height);
    vi.spyOn(rows, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 240 - height, 300, height));
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 240));
    fireEvent.scroll(list);
    const last = within(container).getByText("item-499").closest<HTMLElement>(".diff-row")!;
    fireEvent.click(within(last).getByRole("button", { name: "Stage file" }));
    expect(onStageFile).toHaveBeenCalledWith("generated/item-499.ts");
    expect(within(container).queryByText("item-0")).toBeNull();

    // A new staged section can move the viewport without changing the unstaged count.
    vi.spyOn(rows, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 80, 300, height));
    rerender(<GitDiffPanel {...baseProps} stagedFiles={[{ ...files[0], path: "other.ts" }]}
      unstagedFiles={[...files]} onStageFile={onStageFile} />);
    expect(within(container).getByText("item-0")).toBeTruthy();
  });

  it("collapses unstaged changes independently of staged files", () => {
    const file = { path: "a.ts", status: "M", additions: 1, deletions: 0 };
    const { container } = render(
      <GitDiffPanel {...baseProps} stagedFiles={[file]} unstagedFiles={[{ ...file, path: "b.ts" }]} />,
    );
    const panel = within(container);
    const toggle = panel.getByRole("button", { name: "Changes" });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(panel.getByText("a")).toBeTruthy();
    expect(panel.queryByText("b")).toBeNull();
    fireEvent.click(toggle);
    expect(panel.getByText("b")).toBeTruthy();
  });

  it("shows an initialize git button when the repo is missing", () => {
    const onInitGitRepo = vi.fn();
    const { container } = render(
      <GitDiffPanel
        {...baseProps}
        error="not a git repository"
        onInitGitRepo={onInitGitRepo}
      />,
    );

    expect(within(container).queryByText("not a git repository")).toBeNull();
    expect(within(container).queryByRole("button", { name: "Fetch remote" })).toBeNull();
    const initButton = within(container).getByRole("button", { name: "Initialize Git" });
    fireEvent.click(initButton);
    expect(onInitGitRepo).toHaveBeenCalledTimes(1);
  });

  it("distinguishes active, available and occupied branches and opens linked worktrees", async () => {
    const checkout = vi.fn().mockResolvedValue(undefined);
    const open = vi.fn();
    const refresh = vi.fn();
    const { container } = render(
      <GitDiffPanel {...baseProps} repository={{
        branches: ["main", "feature", "topic"].map(name => ({ name, lastCommit: 1 })),
        worktrees: [
          { path: "/code/project", branch: "main", isCurrent: true },
          { path: "/code/linked", branch: "topic", isCurrent: false },
        ],
        onCheckout: checkout,
        onOpenWorktree: open,
        onRefresh: refresh,
      }} />,
    );
    const panel = within(container);
    fireEvent.click(panel.getByRole("button", { name: "Branches" }));
    expect(refresh).toHaveBeenCalledOnce();
    expect(panel.getByRole("button", { name: "Current branch main" }).hasAttribute("disabled")).toBe(true);
    expect(panel.getByRole("button", { name: "Checked out in linked" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(panel.getByRole("button", { name: "Check out feature" }));
    await waitFor(() => expect(checkout).toHaveBeenCalledWith("feature"));
    fireEvent.click(panel.getByRole("button", { name: "Repository actions" }));
    fireEvent.click(panel.getByRole("button", { name: "Switch worktree…" }));
    fireEvent.click(panel.getByRole("button", { name: "Open worktree linked" }));
    expect(open).toHaveBeenCalledWith("/code/linked");
  });

  it("shows repository controls even when the branch is named unknown", () => {
    const { container } = render(
      <GitDiffPanel {...baseProps} branchName="unknown" repository={{
        branches: [], worktrees: [], onRefresh: vi.fn(), onOpenWorktree: vi.fn(),
      }} />,
    );
    expect(within(container).getByRole("button", { name: "Repository actions" })).toBeTruthy();
  });

  it("keeps unexpected Git errors visible", () => {
    const { container } = render(<GitDiffPanel {...baseProps} error="Permission denied" />);
    expect(within(container).getByText("Permission denied")).toBeTruthy();
  });

  it("does not show initialize git when the git root path is invalid", () => {
    const { container } = render(
      <GitDiffPanel
        {...baseProps}
        error="Git root not found: apps"
        onInitGitRepo={vi.fn()}
      />,
    );

    expect(within(container).queryByRole("button", { name: "Initialize Git" })).toBeNull();
  });

  it("enables commit when message exists and only unstaged changes", () => {
    const onCommit = vi.fn();
    render(
      <GitDiffPanel
        {...baseProps}
        commitMessage="feat: add thing"
        onCommit={onCommit}
        onGenerateCommitMessage={vi.fn()}
        unstagedFiles={[
          { path: "file.txt", status: "M", additions: 1, deletions: 0 },
        ]}
      />,
    );

    const commitButton = screen.getByRole("button", { name: "Commit" });
    expect((commitButton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(commitButton);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("runs uncommitted review from unstaged section actions", () => {
    const onReviewUncommittedChanges = vi.fn();
    render(
      <GitDiffPanel
        {...baseProps}
        workspaceId="ws-2"
        onReviewUncommittedChanges={onReviewUncommittedChanges}
        unstagedFiles={[
          { path: "src/file.ts", status: "M", additions: 4, deletions: 1 },
        ]}
      />,
    );

    const reviewButton = screen.getByRole("button", {
      name: "Review uncommitted changes",
    });
    fireEvent.click(reviewButton);
    expect(onReviewUncommittedChanges).toHaveBeenCalledTimes(1);
    expect(onReviewUncommittedChanges).toHaveBeenCalledWith("ws-2");
  });

  it("adds a show in file manager option for file context menus", async () => {
    clipboardWriteText.mockClear();
    const { container } = render(
      <GitDiffPanel
        {...baseProps}
        workspacePath="/tmp/repo"
        gitRoot="/tmp/repo/"
        unstagedFiles={[
          { path: "src/sample.ts", status: "M", additions: 1, deletions: 0 },
        ]}
      />,
    );

    const row = container.querySelector(".diff-row");
    expect(row).not.toBeNull();
    fireEvent.contextMenu(row as Element);

    await waitFor(() => expect(menuNew).toHaveBeenCalled());
    const menuArgs = menuNew.mock.calls[0]?.[0];
    const revealItem = menuArgs.items.find(
      (item: { text: string }) => item.text === `Show in ${fileManagerName()}`,
    );

    expect(revealItem).toBeDefined();
    await revealItem.action();
    expect(revealItemInDir).toHaveBeenCalledWith("/tmp/repo/src/sample.ts");
  });

  it("copies file name and path from the context menu", async () => {
    clipboardWriteText.mockClear();
    const { container } = render(
      <GitDiffPanel
        {...baseProps}
        workspacePath="/tmp/repo"
        gitRoot="/tmp/repo"
        unstagedFiles={[
          { path: "src/sample.ts", status: "M", additions: 1, deletions: 0 },
        ]}
      />,
    );

    const row = container.querySelector(".diff-row");
    expect(row).not.toBeNull();
    fireEvent.contextMenu(row as Element);

    await waitFor(() => expect(menuNew).toHaveBeenCalled());
    const menuArgs = menuNew.mock.calls[menuNew.mock.calls.length - 1]?.[0];
    const copyNameItem = menuArgs.items.find(
      (item: { text: string }) => item.text === "Copy file name",
    );
    const copyPathItem = menuArgs.items.find(
      (item: { text: string }) => item.text === "Copy file path",
    );

    expect(copyNameItem).toBeDefined();
    expect(copyPathItem).toBeDefined();

    await copyNameItem.action();
    await copyPathItem.action();

    expect(clipboardWriteText).toHaveBeenCalledWith("sample.ts");
    expect(clipboardWriteText).toHaveBeenCalledWith("src/sample.ts");
  });

  it("resolves relative git roots against the workspace path", async () => {
    revealItemInDir.mockClear();
    menuNew.mockClear();
    const { container } = render(
      <GitDiffPanel
        {...baseProps}
        workspacePath="/tmp/repo"
        gitRoot="apps"
        unstagedFiles={[
          { path: "src/sample.ts", status: "M", additions: 1, deletions: 0 },
        ]}
      />,
    );

    const row = container.querySelector(".diff-row");
    expect(row).not.toBeNull();
    fireEvent.contextMenu(row as Element);

    await waitFor(() => expect(menuNew).toHaveBeenCalled());
    const menuArgs = menuNew.mock.calls[menuNew.mock.calls.length - 1]?.[0];
    const revealItem = menuArgs.items.find(
      (item: { text: string }) => item.text === `Show in ${fileManagerName()}`,
    );

    expect(revealItem).toBeDefined();
    await revealItem.action();
    expect(revealItemInDir).toHaveBeenCalledWith("/tmp/repo/apps/src/sample.ts");
  });

  it("copies file path relative to the workspace root", async () => {
    clipboardWriteText.mockClear();
    const { container } = render(
      <GitDiffPanel
        {...baseProps}
        workspacePath="/tmp/repo"
        gitRoot="apps"
        unstagedFiles={[
          { path: "src/sample.ts", status: "M", additions: 1, deletions: 0 },
        ]}
      />,
    );

    const row = container.querySelector(".diff-row");
    expect(row).not.toBeNull();
    fireEvent.contextMenu(row as Element);

    await waitFor(() => expect(menuNew).toHaveBeenCalled());
    const menuArgs = menuNew.mock.calls[menuNew.mock.calls.length - 1]?.[0];
    const copyPathItem = menuArgs.items.find(
      (item: { text: string }) => item.text === "Copy file path",
    );

    expect(copyPathItem).toBeDefined();
    await copyPathItem.action();

    expect(clipboardWriteText).toHaveBeenCalledWith("apps/src/sample.ts");
  });

  it("does not trim paths when the git root only shares a prefix", async () => {
    clipboardWriteText.mockClear();
    const { container } = render(
      <GitDiffPanel
        {...baseProps}
        workspacePath="/tmp/repo"
        gitRoot="/tmp/repo-tools"
        unstagedFiles={[
          { path: "src/sample.ts", status: "M", additions: 1, deletions: 0 },
        ]}
      />,
    );

    const row = container.querySelector(".diff-row");
    expect(row).not.toBeNull();
    fireEvent.contextMenu(row as Element);

    await waitFor(() => expect(menuNew).toHaveBeenCalled());
    const menuArgs = menuNew.mock.calls[menuNew.mock.calls.length - 1]?.[0];
    const copyPathItem = menuArgs.items.find(
      (item: { text: string }) => item.text === "Copy file path",
    );

    expect(copyPathItem).toBeDefined();
    await copyPathItem.action();

    expect(clipboardWriteText).toHaveBeenCalledWith("src/sample.ts");
  });

  it("shows Agent edits and Commits in the mode selector", () => {
    const { container } = render(<GitDiffPanel {...baseProps} />);
    const panel = within(container);
    expect(panel.getByRole("option", { name: "Agent edits" })).toBeTruthy();
    const commits = panel.getByRole("option", { name: "Commits" });
    expect(commits.getAttribute("value")).toBe("log");
  });

  it("renders per-file groups and edit rows", () => {
    const onSelectFile = vi.fn();
    const { container } = render(
      <GitDiffPanel
        {...baseProps}
        mode="perFile"
        onSelectFile={onSelectFile}
        selectedPath={null}
        perFileDiffGroups={[
          {
            path: "src/main.ts",
            edits: [
              {
                id: "src/main.ts@@item-change-1@@change-0",
                path: "src/main.ts",
                label: "Edit 1",
                status: "M",
                diff: "diff --git a/src/main.ts b/src/main.ts",
                sourceItemId: "change-1",
                additions: 1,
                deletions: 0,
              },
            ],
          },
        ]}
      />,
    );

    expect(screen.getByRole("button", { name: /main\.ts/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /src\/main\.ts/i })).toBeNull();
    expect(
      (container.querySelector(".per-file-edit-stat-add") as HTMLElement | null)?.textContent,
    ).toBe("+1");
    fireEvent.click(screen.getByRole("button", { name: /Edit 1/i }));
    expect(onSelectFile).toHaveBeenCalledWith(
      "src/main.ts@@item-change-1@@change-0",
    );
  });

});

it("offers first push without inventing outgoing commits and hides it when tracking", async () => {
  const onPush = vi.fn();
  const props = { ...baseProps, onPush, repository: {
    branches: [], worktrees: [], onRefresh: vi.fn(), onOpenWorktree: vi.fn(),
  }, allowPublish: true, logEntries: [
    { sha: "abc", author: "test", timestamp: 1, summary: "base" },
  ] };
  const view = render(<GitDiffPanel {...props} />);
  fireEvent.click(within(view.container).getByRole("button", { name: "Branches" }));
  fireEvent.click(within(view.container).getByRole("button", { name: "Publish branch" }));
  await waitFor(() => expect(within(view.container).queryByRole("dialog")).toBeNull());
  expect(onPush).toHaveBeenCalledTimes(1);
  view.rerender(<GitDiffPanel {...props} logUpstream="origin/main" />);
  fireEvent.click(within(view.container).getByRole("button", { name: "Branches" }));
  expect(within(view.container).queryByText("Publish branch")).toBeNull();
  expect(within(view.container).getByRole("button", { name: "Push" })).toBeTruthy();
});

it("collapses folder rows and keeps file actions scoped to the full path in tree mode", () => {
  const onStageFile = vi.fn();
  const {container} = render(<GitDiffPanel {...baseProps} onStageFile={onStageFile}
    unstagedFiles={[{path:"src/lib/file.ts",status:"M",additions:1,deletions:0}]} />);
  const panel = within(container);

  fireEvent.click(panel.getByRole("button",{name:"src"}));
  expect(panel.queryByRole("button",{name:"lib"})).toBeNull();
  fireEvent.click(panel.getByRole("button",{name:"src"}));
  fireEvent.click(panel.getByRole("button",{name:/^Stage file/}));
  expect(onStageFile).toHaveBeenCalledWith("src/lib/file.ts");
});

it("keeps a compact commit field and remembers the file layout across repository changes", () => {
  const props = {
    ...baseProps, onCommit: vi.fn(), totalAdditions: 17, totalDeletions: 3,
    unstagedFiles: [{path:"src/example.ts",status:"M",additions:17,deletions:3}],
    repository: { branches: [], worktrees: [], onRefresh: vi.fn(), onOpenWorktree: vi.fn() },
  };
  const first = render(<GitDiffPanel {...props} />);
  const panel = within(first.container);
  expect(panel.getByRole("textbox", {name:"Commit message"}).getAttribute("rows")).toBe("1");
  expect(panel.getByLabelText("17 additions, 3 deletions")).toBeTruthy();
  expect(panel.queryByText("↑0 ↓0")).toBeNull();
  fireEvent.click(panel.getByRole("button", {name:"Show as list"}));
  first.unmount();
  const next = render(<GitDiffPanel {...props} workspaceId="second" />);
  expect(within(next.container).getByRole("button", {name:"Show as tree"})).toBeTruthy();
  fireEvent.click(within(next.container).getByRole("button", {name:"Show as tree"}));
});
