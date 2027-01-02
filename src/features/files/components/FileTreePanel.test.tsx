// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FileTreePanel } from "./FileTreePanel";
import { MachinePrefix } from "@app/hooks/machineSession";
import { getWorkspaceFiles } from "../../../services/tauri";
import { loadPreview } from "../../../services/pairedFiles";

vi.mock("../../../services/tauri", () => ({ getWorkspaceFiles: vi.fn(), readWorkspaceFile: vi.fn(async () => ({ content: "", truncated: false })) }));
vi.mock("../../../services/pairedHost", () => ({ pairedHost: { name: "PC" } }));
vi.mock("../../../services/pairedFiles", async importOriginal => ({
  ...await importOriginal<typeof import("../../../services/pairedFiles")>(),
  loadPreview: vi.fn(async () => new Blob()),
}));
vi.mock("../../app/components/OpenAppMenu", () => ({ OpenAppMenu: () => <button>Open locally</button> }));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => 24,
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, key: index, start: index * 24 })),
  }),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.mocked(getWorkspaceFiles).mockReset();
  localStorage.clear();
});

const props = {
  workspaceId: "project", workspacePath: "/project", files: ["file #1.png"],
  modifiedFiles: [], isLoading: false, filePanelMode: "files" as const,
  onFilePanelModeChange: vi.fn(), canInsertText: true, openTargets: [],
  openAppIconById: {}, selectedOpenAppId: "", onSelectOpenAppId: vi.fn(),
};

it("shows retry instead of a false empty state when listing fails", () => {
  const retry = vi.fn();
  render(<FileTreePanel {...props} files={[]} listingError="Offline" onRetry={retry} />);
  expect(screen.queryByText("No files available.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(retry).toHaveBeenCalledOnce();
});

it("previews the paired image and frees its URL on close", async () => {
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:preview";
    static revokeObjectURL = revoke;
  });
  render(<FileTreePanel {...props} />);
  fireEvent.click(screen.getByText("file #1.png"));
  expect(loadPreview).toHaveBeenCalledWith(expect.objectContaining({ path: "/project/file #1.png" }), expect.anything());
  expect(screen.queryByText("Open locally")).toBeNull();
  expect((await screen.findByAltText("file #1.png")).getAttribute("src")).toBe("blob:preview");
  fireEvent.click(screen.getByRole("button", { name: "Close preview" }));
  expect(revoke).toHaveBeenCalledWith("blob:preview");
});

it("only requests a paired parent folder's children when opened", async () => {
  vi.mocked(getWorkspaceFiles).mockResolvedValueOnce(["Web/src/", "Web/README.md"]);
  render(<FileTreePanel {...props} files={["Web/", "Mobile/"]} />);
  expect(getWorkspaceFiles).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Web"));
  expect(getWorkspaceFiles).toHaveBeenCalledWith("project", "Web", false);
  expect(await screen.findByText("README.md")).toBeTruthy();
  expect(screen.getByText("src")).toBeTruthy();
  expect(getWorkspaceFiles).toHaveBeenCalledTimes(1);
});

it("refreshes expanded children after reconnect and isolates a replacement root", async () => {
  const tree = { ...props, files: ["Web/"] };
  vi.mocked(getWorkspaceFiles).mockResolvedValueOnce(["Web/old.txt"])
    .mockResolvedValueOnce(["Web/new.txt"]);
  const { rerender } = render(<FileTreePanel {...tree} />);
  fireEvent.click(screen.getByText("Web"));
  await screen.findByText("old.txt");
  rerender(<FileTreePanel {...tree} listingError="Waiting for connection…" />);
  expect(screen.getByText("old.txt")).toBeTruthy();
  rerender(<FileTreePanel {...tree} />);
  expect(await screen.findByText("new.txt")).toBeTruthy();
  expect(screen.queryByText("old.txt")).toBeNull();
  rerender(<FileTreePanel {...tree} workspacePath="/replacement" />);
  expect(screen.queryByText("new.txt")).toBeNull();
});

it("keeps cached children visible with a retry hint if recovery fails", async () => {
  const tree = { ...props, files: ["Web/"] };
  vi.mocked(getWorkspaceFiles).mockResolvedValueOnce(["Web/cached.txt"])
    .mockRejectedValueOnce(new Error("offline"));
  const { rerender } = render(<FileTreePanel {...tree} />);
  fireEvent.click(screen.getByText("Web"));
  await screen.findByText("cached.txt");
  rerender(<FileTreePanel {...tree} listingError="Offline" />);
  rerender(<FileTreePanel {...tree} />);
  await screen.findByText(/reopen to retry/);
  expect(screen.getByText("cached.txt")).toBeTruthy();
});

it("hides cached internal children and offers a pressed toggle to show them", async () => {
  const toggle = vi.fn();
  const tree = {
    ...props,
    files: ["Web/", ".codex-attachments/"],
    onShowInternalChange: toggle,
  };
  vi.mocked(getWorkspaceFiles)
    .mockResolvedValueOnce(["Web/.Codex-Attachments/", "Web/file.txt"])
    .mockResolvedValueOnce(["Web/.Codex-Attachments/", "Web/file.txt"]);
  const { rerender } = render(<FileTreePanel {...tree} showInternal={false} />);
  const button = screen.getByRole("button", { name: "Show internal files" });
  expect(button.getAttribute("aria-pressed")).toBe("false");
  expect(screen.queryByText(".codex-attachments")).toBeNull();
  fireEvent.click(screen.getByText("Web"));
  await screen.findByText("file.txt");
  expect(screen.queryByText(".Codex-Attachments")).toBeNull();
  fireEvent.click(button);
  expect(toggle).toHaveBeenCalledWith(true);
  rerender(<FileTreePanel {...tree} showInternal />);
  expect(button.getAttribute("aria-pressed")).toBe("true");
  expect(await screen.findByText(".Codex-Attachments")).toBeTruthy();
  expect(getWorkspaceFiles).toHaveBeenLastCalledWith("project", "Web", true);
});

it("restores expansion and scroll after remounting a project and isolates machines", async () => {
  const tree = { ...props, files: ["Web/"] };
  vi.mocked(getWorkspaceFiles).mockResolvedValue(["Web/item.txt"]);
  const renderTree = (machine: string) => render(
    <MachinePrefix.Provider value={machine}><FileTreePanel {...tree} /></MachinePrefix.Provider>,
  );
  const first = renderTree("pc-one.");
  fireEvent.click(screen.getByText("Web"));
  await screen.findByText("item.txt");
  fireEvent.scroll(first.container.querySelector(".file-tree-list")!, { target: { scrollTop: 24 } });
  first.unmount();

  const otherMachine = renderTree("pc-two.");
  expect(screen.queryByText("item.txt")).toBeNull();
  otherMachine.unmount();
  const returned = renderTree("pc-one.");
  await screen.findByText("item.txt");
  expect(returned.container.querySelector(".file-tree-list")?.scrollTop).toBe(24);
});

it("refreshes the root and expanded branches while leaving collapsed folders lazy", async () => {
  const refresh = vi.fn();
  vi.mocked(getWorkspaceFiles)
    .mockResolvedValueOnce(["Web/before.txt"])
    .mockResolvedValueOnce(["Web/after.txt"]);
  const { container } = render(
    <FileTreePanel {...props} files={["Web/", "Mobile/"]} onRetry={refresh} />,
  );
  fireEvent.click(screen.getByText("Web"));
  await screen.findByText("before.txt");
  const scroll = container.querySelector(".file-tree-list")!;
  fireEvent.scroll(scroll, { target: { scrollTop: 28 } });
  fireEvent.click(screen.getByRole("button", { name: "Refresh files" }));
  expect(refresh).toHaveBeenCalledOnce();
  expect(screen.getByText("before.txt")).toBeTruthy();
  await screen.findByText("after.txt");
  expect(screen.queryByText("before.txt")).toBeNull();
  expect(scroll.scrollTop).toBe(28);
  expect(vi.mocked(getWorkspaceFiles).mock.calls).toEqual([
    ["project", "Web", false],
    ["project", "Web", false],
  ]);
});

it("rechecks an empty remote folder and removes stale files when reopened", async () => {
  vi.mocked(getWorkspaceFiles)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(["Web/new.txt"])
    .mockResolvedValueOnce(["Web/replacement.txt"]);
  render(<FileTreePanel {...props} files={["Web/"]} />);
  const toggle = () => fireEvent.click(screen.getByText("Web"));
  toggle();
  await screen.findByText("Empty");
  toggle();
  toggle();
  await screen.findByText("new.txt");
  toggle();
  toggle();
  expect(screen.getByText("new.txt")).toBeTruthy();
  await screen.findByText("replacement.txt");
  expect(screen.queryByText("new.txt")).toBeNull();
});

it("filters a shallow local tree against the full index without expanding its browsing view", async () => {
  const onActiveChange = vi.fn();
  render(<FileTreePanel {...props} files={["Web/", "Mobile/"]} shallow
    searchListing={{ files: ["Web/src/hidden.ts"], isLoading: false, error: null, onActiveChange }}
  />);
  expect(getWorkspaceFiles).not.toHaveBeenCalled();
  expect(screen.queryByText("hidden.ts")).toBeNull();
  const input = screen.getByLabelText("Filter files and folders");
  fireEvent.change(input, { target: { value: "hidden" } });
  expect(onActiveChange).toHaveBeenLastCalledWith(true);
  expect(await screen.findByText("hidden.ts")).toBeTruthy();
  expect(getWorkspaceFiles).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "" } });
  expect(onActiveChange).toHaveBeenLastCalledWith(false);
  await screen.findByText("Mobile");
  expect(screen.queryByText("hidden.ts")).toBeNull();
  expect(screen.getByRole("button", { name: /Web/ }).getAttribute("aria-expanded")).toBe("false");
});

it("rechecks expanded project folders for changes reported by a nested repository", async () => {
  vi.mocked(getWorkspaceFiles)
    .mockResolvedValueOnce(["Web/src/", "Web/old.txt"])
    .mockResolvedValueOnce(["Web/src/old.ts"])
    .mockResolvedValueOnce(["Mobile/cached.txt"])
    .mockResolvedValueOnce(["Web/src/", "Web/old.txt"])
    .mockResolvedValueOnce(["Web/src/new.ts"]);
  const tree = { ...props, files: ["Web/", "Mobile/"], shallow: true, gitRoot: "/project/Web" };
  const { rerender } = render(<FileTreePanel {...tree} />);
  fireEvent.click(screen.getByText("Web"));
  await screen.findByText("src");
  fireEvent.click(screen.getByText("src"));
  await screen.findByText("old.ts");
  fireEvent.click(screen.getByText("Mobile"));
  await screen.findByText("cached.txt");
  rerender(<FileTreePanel {...tree} modifiedFiles={["src/new.ts"]} />);
  await screen.findByText("new.ts");
  expect(getWorkspaceFiles).toHaveBeenCalledTimes(5);
  expect(vi.mocked(getWorkspaceFiles).mock.calls).toEqual([
    ["project", "Web", false, true], ["project", "Web/src", false, true],
    ["project", "Mobile", false, true], ["project", "Web", false, true],
    ["project", "Web/src", false, true],
  ]);
});

it("shows the modified nested-repository file instead of a same-named project file", async () => {
  const onActiveChange = vi.fn();
  render(<FileTreePanel {...props} files={["Web/", "src/"]} shallow gitRoot="Web"
    modifiedFiles={["src/edited.ts", "src/deleted.ts"]}
    searchListing={{
      files: ["Web/src/edited.ts", "src/edited.ts"], isLoading: false, error: null, onActiveChange,
    }}
  />);
  fireEvent.click(screen.getByRole("button", { name: "Show modified files only" }));
  expect(onActiveChange).toHaveBeenLastCalledWith(true);
  expect(screen.getByText("Web")).toBeTruthy();
  expect(await screen.findByText("edited.ts")).toBeTruthy();
  expect(screen.queryByText("deleted.ts")).toBeNull();
  expect(getWorkspaceFiles).not.toHaveBeenCalled();
});

it("excludes changes from a worktree outside the project with a shared path prefix", () => {
  const tree = { ...props, files: ["src/edited.ts"], modifiedFiles: ["src/edited.ts"] };
  const { rerender } = render(<FileTreePanel {...tree} />);
  fireEvent.click(screen.getByRole("button", { name: "Show modified files only" }));
  expect(screen.getByText("edited.ts")).toBeTruthy();
  rerender(<FileTreePanel {...tree} gitRoot="/project-copy/Worktrees/chat" />);
  expect(screen.getByText("No modified files.")).toBeTruthy();
});

it("matches Windows worktree paths with mixed separators and drive casing", () => {
  render(<FileTreePanel {...props} workspacePath={"C:\\project\\"}
    gitRoot="c:/project/Worktrees/chat"
    files={["Worktrees/chat/src/edited.ts", "src/edited.ts"]} modifiedFiles={["src/edited.ts"]}
  />);
  fireEvent.click(screen.getByRole("button", { name: "Show modified files only" }));
  expect(screen.getByText("Worktrees")).toBeTruthy();
  expect(screen.getByText("edited.ts")).toBeTruthy();
});

it("polls expanded local folders at most once a minute while enabled", async () => {
  vi.useFakeTimers();
  vi.mocked(getWorkspaceFiles)
    .mockResolvedValueOnce(["Web/old.txt"])
    .mockResolvedValueOnce(["Web/new.txt"]);
  const tree = { ...props, files: ["Web/", "Mobile/"], shallow: true };
  const { rerender } = render(<FileTreePanel {...tree} pollFolders />);
  await act(async () => fireEvent.click(screen.getByText("Web")));
  expect(screen.getByText("old.txt")).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(59_999));
  expect(getWorkspaceFiles).toHaveBeenCalledOnce();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.getByText("new.txt")).toBeTruthy();
  expect(vi.mocked(getWorkspaceFiles).mock.calls).toEqual([
    ["project", "Web", false, true], ["project", "Web", false, true],
  ]);

  rerender(<FileTreePanel {...tree} />);
  await act(() => vi.advanceTimersByTimeAsync(120_000));
  expect(getWorkspaceFiles).toHaveBeenCalledTimes(2);
});
