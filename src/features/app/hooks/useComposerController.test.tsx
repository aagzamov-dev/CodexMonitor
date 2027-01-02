// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useComposerController } from "./useComposerController";

function setup(activeDraftId: string | null, activeThreadId: string | null = null) {
  const options = {
    activeThreadId,
    activeTurnId: null,
    activeWorkspace: null,
    isProcessing: false,
    isReviewing: false,
    steerEnabled: false,
    followUpMessageBehavior: "queue" as const,
    appsEnabled: true,
    connectWorkspace: vi.fn(),
    startThreadForWorkspace: vi.fn(),
    startDraftThread: vi.fn().mockResolvedValue("created"),
    sendUserMessage: vi.fn().mockResolvedValue({ status: "sent" }),
    sendUserMessageToThread: vi.fn(),
    startFork: vi.fn(),
    startReview: vi.fn(),
    startResume: vi.fn(),
    startCompact: vi.fn(),
    startApps: vi.fn(),
    startMcp: vi.fn(),
    startFast: vi.fn(),
    startStatus: vi.fn(),
  };
  const initialProps: {
    activeDraftId: string | null;
    activeWorkspaceId: string;
    activeThreadId?: string | null;
  } = { activeDraftId, activeWorkspaceId: "project" };
  const hook = renderHook(
    (props) =>
      useComposerController({ ...options, ...props }),
    { initialProps },
  );
  return { ...hook, options };
}

afterEach(() => {
  vi.useRealTimers();
  window.localStorage.clear();
});

it("keeps existing thread edits out of app renders and flushes the latest drafts", () => {
  vi.useFakeTimers();
  const { result, rerender, unmount } = setup(null, "one");
  const initial = result.current;
  const key = "codexmonitor.tabText";
  act(() => initial.handleDraftChange("a"));
  act(() => initial.handleDraftChange("ab"));
  expect(result.current).toBe(initial);
  expect(localStorage.getItem(key)).toBeNull();
  rerender({ activeDraftId: null, activeThreadId: "two", activeWorkspaceId: "project" });
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ one: "ab" });
  expect(result.current.activeDraft).toBe("");
  act(() => result.current.handleDraftChange("second"));
  rerender({ activeDraftId: null, activeWorkspaceId: "project" });
  expect(result.current.activeDraft).toBe("ab");
  act(() => vi.advanceTimersByTime(300));
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ one: "ab", two: "second" });
  act(() => result.current.handleDraftChange("pending"));
  act(() => result.current.handleDraftChange(""));
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ two: "second" });
  act(() => result.current.handleDraftChange("closing"));
  window.dispatchEvent(new Event("pagehide"));
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ one: "closing", two: "second" });
  act(() => result.current.handleDraftChange("last"));
  unmount();
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ one: "last", two: "second" });
});

it("flushes a pending draft before restart and reports a storage failure", () => {
  const { result, unmount } = setup(null, "one");
  act(() => result.current.handleDraftChange("Unsaved message"));
  const key = "codexmonitor.tabText";
  expect(localStorage.getItem(key)).toBeNull();

  const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new Error("Storage full");
  });
  try {
    expect(result.current.saveDraftsForRestart()).toBe(false);
    expect(result.current.saveDraftsForRestart()).toBe(true);
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ one: "Unsaved message" });
  } finally {
    setItem.mockRestore();
    unmount();
  }
});

it("saves during sustained typing without publishing thread edits", () => {
  vi.useFakeTimers();
  const { result, unmount } = setup(null, "one");
  const initial = result.current;
  for (let index = 0; index < 10; index++) {
    act(() => {
      result.current.handleDraftChange(String(index));
      vi.advanceTimersByTime(200);
    });
  }
  expect(JSON.parse(localStorage.getItem("codexmonitor.tabText")!)).toEqual({ one: "9" });
  expect(result.current).toBe(initial);
  unmount();
});

it("updates a tab title after idle and publishes inserted text immediately", () => {
  vi.useFakeTimers();
  const { result, unmount } = setup("a");
  const initial = result.current;
  act(() => initial.handleDraftChange("typing"));
  expect(result.current).toBe(initial);
  act(() => vi.advanceTimersByTime(300));
  expect(result.current.getTabDraftText("a")).toBe("typing");
  act(() => result.current.handleDraftInsert("inserted"));
  expect(result.current.activeDraft).toBe("inserted");
  act(() => window.dispatchEvent(new Event("blur")));
  expect(JSON.parse(localStorage.getItem("codexmonitor.tabText")!)).toEqual({ "draft:a": "inserted" });
  unmount();
});

it("keeps tab text and attachments separate across projects and restarts", () => {
  const { result, rerender, unmount } = setup("a");
  act(() => {
    result.current.handleDraftChange("first\nline two");
    result.current.attachImages(["/tmp/first.png"]);
  });
  rerender({ activeDraftId: "b", activeWorkspaceId: "project" });
  expect(result.current.activeDraft).toBe("");
  expect(result.current.activeImages).toEqual([]);
  act(() => result.current.handleDraftChange("second"));
  rerender({ activeDraftId: "c", activeWorkspaceId: "other" });
  expect(result.current.activeDraft).toBe("");
  rerender({ activeDraftId: "a", activeWorkspaceId: "project" });
  expect(result.current.activeDraft).toBe("first\nline two");
  expect(result.current.activeImages).toEqual(["/tmp/first.png"]);
  unmount();

  const restored = setup("b");
  expect(restored.result.current.activeDraft).toBe("second");
  restored.rerender({ activeDraftId: "a", activeWorkspaceId: "project" });
  expect(restored.result.current.activeDraft).toBe("first\nline two");
  expect(restored.result.current.activeImages).toEqual(["/tmp/first.png"]);
  act(() => restored.result.current.clearTabDraft("a"));
  restored.unmount();
  const reopened = setup("a");
  expect(reopened.result.current.activeDraft).toBe("");
  expect(reopened.result.current.activeImages).toEqual([]);
  expect(reopened.result.current.getTabDraftText("b")).toBe("second");
});

it("passes the originating tab's thread starter on first send", async () => {
  const { result, options } = setup("a");
  await act(() => result.current.handleSend("hello", []));
  expect(options.sendUserMessage).toHaveBeenCalledWith("hello", [], undefined,
    expect.objectContaining({ startDraftThread: options.startDraftThread }));
});

it("restores a selected app only for the draft that references it", () => {
  const binding = { slug: "calendar", mention: { name: "Calendar", path: "app://calendar" } };
  const draft = setup("a");
  act(() => {
    draft.result.current.handleDraftChange("Ask $calendar");
    draft.result.current.tabMentions?.setBindings([binding]);
  });
  draft.rerender({ activeDraftId: "b", activeWorkspaceId: "project" });
  expect(draft.result.current.tabMentions?.bindings).toEqual([]);
  draft.unmount();
  const restored = setup("a");
  expect(restored.result.current.tabMentions?.bindings).toEqual([binding]);
  act(() => restored.result.current.clearTabDraft("a"));
  expect(restored.result.current.tabMentions?.bindings).toEqual([]);
});

it("keeps unflushed text and attachments when moving a draft between projects", () => {
  const hook = setup("moving");
  act(() => {
    hook.result.current.handleDraftChange("keep me");
    hook.result.current.attachImages(["/tmp/keep.png"]);
  });
  hook.rerender({ activeDraftId: "moving", activeWorkspaceId: "other" });
  expect(hook.result.current.activeDraft).toBe("keep me");
  expect(hook.result.current.activeImages).toEqual(["/tmp/keep.png"]);
});
