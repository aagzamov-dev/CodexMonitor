// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useProjectOrder } from "../hooks/useProjectOrder";
import { useWorkspaceOrderingOrchestration } from "./useWorkspaceOrchestration";

afterEach(() => localStorage.clear());

const workspaces = ["A", "B", "C"].map(id => ({
  id, name: id, path: "/" + id, connected: true, settings: { sidebarCollapsed: false, groupId: "team" },
}));
const groupedWorkspaces = [{ id: "team", name: "Team", workspaces }];

function setup() {
  const updateWorkspaceSettings = vi.fn().mockResolvedValue(undefined);
  const { result, unmount } = renderHook(() => useWorkspaceOrderingOrchestration({
    groupedWorkspaces, updateWorkspaceSettings,
  }));
  return { result, unmount, updateWorkspaceSettings };
}

it("keeps Settings and keyboard navigation aligned with the sidebar after a move", async () => {
  const sidebar = renderHook(() => useProjectOrder(groupedWorkspaces));
  const { result, unmount, updateWorkspaceSettings } = setup();
  const names = () => result.current.orderedGroups[0].workspaces.map(w => w.name);
  act(() => sidebar.result.current.moveProject("team", 2, 0));
  expect(names()).toEqual(["C", "A", "B"]);
  await act(() => result.current.handleMoveWorkspace("B", "up"));
  expect(names()).toEqual(["C", "B", "A"]);
  expect(sidebar.result.current.orderedGroups[0].workspaces.map(w => w.name)).toEqual(names());
  expect(updateWorkspaceSettings).not.toHaveBeenCalled();
  act(() => sidebar.result.current.resetOrder());
  expect(names()).toEqual(["A", "B", "C"]);
  sidebar.unmount();
  unmount();
});

it("preserves backend Settings ordering for groups without a manual sidebar order", async () => {
  const { result, unmount, updateWorkspaceSettings } = setup();
  await act(() => result.current.handleMoveWorkspace("B", "up"));
  expect(updateWorkspaceSettings).toHaveBeenCalledWith("B", { sortOrder: 0 });
  unmount();
});
