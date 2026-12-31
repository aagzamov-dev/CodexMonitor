// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useDesktopChatTabs } from "./useDesktopChatTabs";

const workspacesById = new Map([
  ["project", { id: "project", name: "Project" }],
  ["worktree", { id: "worktree", name: "Worktree" }],
]);

function options() {
  return {
    enabled: true,
    hasLoaded: true,
    activeWorkspaceId: "project" as string | null,
    activeThreadId: "shared" as string | null,
    activeDraftId: null as string | null,
    pendingDrafts: new Set<string>(),
    threadStatusById: {},
    workspacesById,
    deletingWorktreeIds: new Set<string>(),
    threadsByWorkspace: {
      project: [
        { id: "shared", name: "Plan changes", updatedAt: 1 },
        { id: "second", name: "Fix tests", updatedAt: 2 },
      ],
      worktree: [{ id: "shared", name: "Review patch", updatedAt: 3 }],
    } as Record<string, { id: string; name: string; updatedAt: number }[]>,
    isThreadHidden: (_workspaceId: string, _threadId: string) => false,
  };
}

describe("useDesktopChatTabs", () => {
  beforeEach(() => window.localStorage.clear());

  it("keeps workspace-specific tabs in opening order when revisiting a chat", () => {
    const props = options();
    const { result, rerender } = renderHook(useDesktopChatTabs, { initialProps: props });

    rerender({ ...props, activeWorkspaceId: "worktree" });
    rerender({ ...props, activeThreadId: "second" });
    rerender(props);

    expect(result.current.tabs.map((tab) => tab.title)).toEqual([
      "Plan changes",
      "Review patch",
      "Fix tests",
    ]);
    expect(result.current.activeTabId).toBe(result.current.tabs[0].id);

    expect(result.current.tabs[1]).toMatchObject({ workspaceId: "worktree", threadId: "shared" });
  });

  it("closes background tabs quietly and sends active closes to the next chat or workspace", () => {
    const props = options();
    const { result, rerender } = renderHook(useDesktopChatTabs, { initialProps: props });

    rerender({ ...props, activeWorkspaceId: "worktree" });
    rerender({ ...props, activeThreadId: "second" });
    act(() => expect(result.current.closeTab(result.current.tabs[1])).toBeUndefined());

    rerender(props);
    act(() => expect(result.current.closeTab(result.current.tabs[0])).toMatchObject({
      workspaceId: "project",
      threadId: "second",
    }));

    rerender({ ...props, activeThreadId: "second" });
    act(() => expect(result.current.closeTab(result.current.tabs[0])).toBeNull());

    rerender({ ...props, activeThreadId: null });
    expect(result.current.tabs).toMatchObject([{ title: "Project", kind: "workspace" }]);
  });

  it("hides a worktree during removal and skips it when closing another chat", () => {
    const props = options();
    const { result, rerender } = renderHook(useDesktopChatTabs, { initialProps: props });

    rerender({ ...props, activeWorkspaceId: "worktree" });
    const worktreeTab = result.current.tabs[1];
    rerender({ ...props, activeThreadId: "second" });

    const deletingWorktreeIds = new Set(["worktree"]);
    rerender({ ...props, deletingWorktreeIds, activeWorkspaceId: "worktree" });
    expect(result.current.activeTabId).toBeNull();
    expect(result.current.tabs.map((tab) => tab.title)).toEqual(["Plan changes", "Fix tests"]);
    act(() => expect(result.current.closeTab(worktreeTab)).toBeUndefined());

    rerender({ ...props, deletingWorktreeIds });
    act(() => expect(result.current.closeTab(result.current.tabs[0])).toMatchObject({
      workspaceId: "project",
      threadId: "second",
    }));

    rerender({ ...props, activeThreadId: "second" });
    expect(result.current.tabs.map((tab) => tab.title)).toEqual(["Review patch", "Fix tests"]);
  });

  it("restores saved titles on Home before thread summaries load", () => {
    const props = options();
    const { unmount } = renderHook(useDesktopChatTabs, { initialProps: props });
    unmount();

    const { result } = renderHook(useDesktopChatTabs, {
      initialProps: {
        ...props,
        activeWorkspaceId: null,
        activeThreadId: null,
        threadsByWorkspace: {},
      },
    });

    expect(result.current.tabs).toMatchObject([{ title: "Plan changes" }]);
    expect(result.current.activeTabId).toBeNull();
  });

  it("removes archived chats and still recognizes an empty workspace", () => {
    const props = options();
    const { result, rerender } = renderHook(useDesktopChatTabs, { initialProps: props });

    rerender({
      ...props,
      activeThreadId: null,
      isThreadHidden: (_, threadId) => threadId === "shared",
    });

    expect(result.current.tabs).toMatchObject([{ title: "Project", kind: "workspace" }]);
    expect(result.current.activeTabId).toBe(result.current.tabs[0].id);
  });

  it("opens just one new tab alongside an existing chat and returns to it on close", () => {
    const props = options();
    const { result, rerender } = renderHook(useDesktopChatTabs, { initialProps: props });
    const chat = result.current.tabs[0];
    rerender({ ...props, activeThreadId: null, activeDraftId: "draft-one" });

    expect(result.current.tabs).toMatchObject([chat, { title: "New chat", kind: "draft" }]);
    const draft = result.current.tabs[1];
    expect(result.current.activeTabId).toBe(draft.id);
    act(() => expect(result.current.closeTab(draft)).toEqual(chat));
    expect(result.current.tabs).toEqual([chat]);
  });

  it("returns to the workspace when its only draft closes", () => {
    const props = { ...options(), activeThreadId: null, activeDraftId: "draft-one" as string | null };
    const { result, rerender } = renderHook(useDesktopChatTabs, { initialProps: props });
    expect(result.current.tabs).toMatchObject([{ kind: "draft" }]);
    act(() => expect(result.current.closeTab(result.current.tabs[0])).toBeNull());
    rerender({ ...props, activeDraftId: null });
    expect(result.current.tabs).toMatchObject([{ kind: "workspace" }]);
  });

  it("persists multiple draft tabs across workspaces and restores the active one", () => {
    const props = { ...options(), activeThreadId: null, activeDraftId: "first" };
    const { result, rerender, unmount } = renderHook(useDesktopChatTabs, { initialProps: props });

    rerender({ ...props, activeDraftId: "second" });
    rerender({ ...props, activeWorkspaceId: "worktree", activeDraftId: "third" });

    const drafts = result.current.tabs.filter(({ kind }) => kind === "draft");
    expect(drafts.map(({ workspaceId }) => workspaceId)).toEqual([
      "project",
      "project",
      "worktree",
    ]);
    expect(new Set(drafts.map(({ id }) => id)).size).toBe(3);
    expect(result.current.activeTabId).toBe(drafts[2].id);
    unmount();

    const restored = renderHook(useDesktopChatTabs, {
      initialProps: { ...props, activeWorkspaceId: null, activeDraftId: null },
    });
    expect(restored.result.current.tabs).toEqual(drafts);
    expect(restored.result.current.restoredTab).toEqual(drafts[2]);
  });

  it("converts the originating background draft in place without selecting it", () => {
    const props = { ...options(), activeThreadId: null, activeDraftId: "first" };
    const { result, rerender } = renderHook(useDesktopChatTabs, { initialProps: props });
    rerender({ ...props, activeDraftId: "second" });

    act(() => result.current.convertDraft("first", "project", "new-thread"));
    expect(result.current.tabs).toMatchObject([
      { kind: "chat", threadId: "new-thread" },
      { kind: "draft", draftId: "second" },
    ]);
    expect(result.current.activeTabId).toBe(result.current.tabs[1].id);
  });

  it("does not reopen a closed draft when a pending send creates its thread", () => {
    const props = { ...options(), activeThreadId: null, activeDraftId: "first" };
    const { result, rerender } = renderHook(useDesktopChatTabs, { initialProps: props });
    rerender({ ...props, activeDraftId: "second" });
    const first = result.current.tabs[0];
    act(() => result.current.closeTab(first));
    act(() => result.current.convertDraft("first", "project", "new-thread"));

    expect(result.current.tabs).toMatchObject([
      { kind: "draft", draftId: "second" },
    ]);
  });

  it("restores a draft selection once workspaces finish loading", () => {
    const props = { ...options(), activeThreadId: null, activeDraftId: "first" };
    const { unmount } = renderHook(useDesktopChatTabs, { initialProps: props });
    unmount();

    const startupProps = { ...props, activeWorkspaceId: null, activeDraftId: null };
    const { result, rerender } = renderHook(useDesktopChatTabs, {
      initialProps: { ...startupProps, hasLoaded: false, workspacesById: new Map() },
    });
    expect(result.current.restoredTab).toBeUndefined();
    rerender(startupProps);
    expect(result.current.restoredTab).toMatchObject({
      kind: "draft",
      draftId: "first",
    });
  });

  it("remembers an archive performed in compact layout after quitting", () => {
    const props = options();
    const { rerender, unmount } = renderHook(useDesktopChatTabs, { initialProps: props });

    rerender({
      ...props,
      enabled: false,
      activeThreadId: null,
      isThreadHidden: (_, threadId) => threadId === "shared",
    });
    unmount();

    const { result } = renderHook(useDesktopChatTabs, {
      initialProps: { ...props, activeWorkspaceId: null, activeThreadId: null },
    });
    expect(result.current.tabs).toEqual([]);
  });

  it("does not open tabs in a compact layout", () => {
    const { result } = renderHook(useDesktopChatTabs, {
      initialProps: { ...options(), enabled: false },
    });

    expect(result.current.tabs).toEqual([]);
    expect(result.current.activeTabId).toBeNull();
  });
});

it("keeps the targeted tab when closing others and clears all in one step", () => {
  window.localStorage.clear();
  const props = options();
  const { result, rerender } = renderHook(useDesktopChatTabs, { initialProps: props });
  rerender({ ...props, activeWorkspaceId: "worktree" });
  rerender({ ...props, activeThreadId: "second" });
  const target = result.current.tabs[0];
  act(() => {expect(result.current.closeTab(target, "others")).toEqual(target);});
  rerender(props);
  expect(result.current.tabs).toEqual([target]);
  act(() => {expect(result.current.closeTab(target, "all")).toBeNull();});
  expect(result.current.tabs).toEqual([]);
});

it("moves the same draft in place and restores its new project", () => {
  localStorage.clear();
  const props = { ...options(), activeThreadId: null, activeDraftId: "draft" };
  const hook = renderHook(useDesktopChatTabs, { initialProps: props });
  const id = hook.result.current.activeTabId;
  hook.rerender({ ...props, activeWorkspaceId: "worktree" });
  expect(hook.result.current.tabs).toMatchObject([{ id, workspaceId: "worktree", draftId: "draft" }]);
  hook.unmount();
  const restored = renderHook(() => useDesktopChatTabs({ ...props, activeWorkspaceId: null }));
  expect(restored.result.current.tabs).toMatchObject([{ id, workspaceId: "worktree" }]);
});
