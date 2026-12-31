// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FileTreePanel } from "./FileTreePanel";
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
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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
  expect(getWorkspaceFiles).toHaveBeenCalledWith("project", "Web");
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
