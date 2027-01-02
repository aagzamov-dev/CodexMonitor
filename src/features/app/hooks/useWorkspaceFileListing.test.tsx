// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { getWorkspaceFiles } from "@services/tauri";
import { useWorkspaceFileListing } from "./useWorkspaceFileListing";

vi.mock("@services/tauri", () => ({ getWorkspaceFiles: vi.fn() }));
const list = vi.mocked(getWorkspaceFiles);
const options = {
  activeWorkspace: {
    id: "project", name: "Project", path: "/project", connected: true,
    settings: { sidebarCollapsed: false },
  },
  activeWorkspaceId: "project",
  backendMode: "remote" as const,
  filePanelMode: "files" as const,
  isCompact: false,
  isTablet: false,
  activeTab: "codex" as const,
  tabletTab: "codex" as const,
  rightPanelCollapsed: false,
  hasComposerSurface: true,
};

afterEach(() => {
  cleanup();
  list.mockReset();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("does not suggest internal path components, even while they are shown in Files", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  list.mockResolvedValue([
    "file.txt", "nested/.CODEX-Attachments/copied.png", "win\\.codex-attachments\\file.png",
    ".codex-attachments/", ".codex-attachments-backup/",
  ]);
  const { result } = renderHook(() => useWorkspaceFileListing(options));
  await waitFor(() => expect(result.current.files).toEqual(["file.txt", ".codex-attachments-backup/"]));
  expect(result.current.treeFiles).toEqual(result.current.files);
  act(() => result.current.setShowInternal(true));
  await waitFor(() => expect(result.current.treeFiles).toContain(".codex-attachments/"));
  expect(result.current.files).toEqual(["file.txt", ".codex-attachments-backup/"]);
});

it("loads while unfocused, pauses background polling, and refreshes on demand", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  list.mockResolvedValue(["file.txt"]);
  const { result, rerender } = renderHook((processing: boolean) => useWorkspaceFileListing({
    ...options, isProcessing: processing,
  }), { initialProps: false });
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(result.current.treeFiles).toEqual(["file.txt"]);
  expect(list).toHaveBeenCalledOnce();
  rerender(true);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(list).toHaveBeenCalledOnce();
  await act(async () => { await result.current.retryListing?.(); });
  expect(list).toHaveBeenCalledTimes(2);
  rerender(false);
  act(() => { window.dispatchEvent(new Event("blur")); });
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(list).toHaveBeenCalledTimes(3);
});

it("reuses a fresh tree on a quick panel reopen and still honors manual refresh", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  list.mockResolvedValue(["file.txt"]);
  const { result, rerender } = renderHook((collapsed: boolean) => useWorkspaceFileListing({
    ...options, rightPanelCollapsed: collapsed,
  }), { initialProps: false });
  await waitFor(() => expect(result.current.treeFiles).toEqual(["file.txt"]));
  rerender(true);
  rerender(false);
  expect(list).toHaveBeenCalledOnce();
  await act(async () => { await result.current.retryListing?.(); });
  expect(list).toHaveBeenCalledTimes(2);
});

it("loads a shallow local root before fetching an index on demand", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  list.mockResolvedValueOnce(["src/", "README.md"])
    .mockResolvedValueOnce(["src/nested/file.ts", "README.md"]);
  const { result } = renderHook(() => useWorkspaceFileListing({ ...options, backendMode: "local" }));
  await waitFor(() => expect(result.current.treeFiles).toEqual(["src/", "README.md"]));
  expect(result.current.files).toEqual([]);
  expect(list.mock.calls).toEqual([["project", "", false, true]]);

  act(() => result.current.setFileAutocompleteActive(true));
  await waitFor(() => expect(result.current.files).toContain("src/nested/file.ts"));
  expect(result.current.treeFiles).toEqual(["src/", "README.md"]);
  expect(list.mock.calls).toEqual([["project", "", false, true], ["project", undefined, false]]);
});

it("refreshes an open local search index only while focused and idle", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  let name = "old";
  list.mockImplementation(async (_, __, ___, shallow) => shallow ? ["src/"] : ["src/" + name]);
  const { result } = renderHook(() => useWorkspaceFileListing({ ...options, backendMode: "local" }));
  await act(async () => result.current.searchListing?.onActiveChange(true));
  expect(result.current.searchListing?.files).toEqual(["src/old"]);
  name = "new";
  act(() => { window.dispatchEvent(new Event("blur")); });
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(result.current.searchListing?.files).toEqual(["src/old"]);
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(result.current.searchListing?.files).toEqual(["src/new"]);
  name = "later";
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(result.current.searchListing?.files).toEqual(["src/later"]);
});
