// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useComposerController } from "./useComposerController";

function setup(activeDraftId: string) {
  const options = {
    activeThreadId: null,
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
  const hook = renderHook(
    (props) => useComposerController({ ...options, ...props }),
    { initialProps: { activeDraftId, activeWorkspaceId: "project" } },
  );
  return { ...hook, options };
}

afterEach(() => window.localStorage.clear());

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
