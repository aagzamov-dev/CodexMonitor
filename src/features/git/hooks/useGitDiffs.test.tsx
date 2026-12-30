// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { getGitDiffs } from "../../../services/tauri";
import { useGitDiffs } from "./useGitDiffs";

vi.mock("../../../services/tauri", () => ({ getGitDiffs: vi.fn() }));

it("reloads the visible patch on version changes even with identical counts", async () => {
  const workspace = {
    id: "one", path: "/one", name: "one", connected: true, settings: { sidebarCollapsed: false },
  };
  const file = { path: "a", status: "M", additions: 1, deletions: 1 };
  vi.mocked(getGitDiffs).mockResolvedValueOnce([{ ...file, diff: "+left" }])
    .mockResolvedValueOnce([{ ...file, diff: "+next" }]);
  const { result, rerender, unmount } = renderHook(
    (version) => useGitDiffs({ ...workspace }, [file], true, false, "a", "unstaged", version),
    { initialProps: "v1" },
  );
  await act(async () => {});
  rerender("v1");
  expect(getGitDiffs).toHaveBeenCalledTimes(1);
  rerender("v2");
  await act(async () => {});
  expect(result.current.diffs[0].diff).toBe("+next");
  unmount();
});
