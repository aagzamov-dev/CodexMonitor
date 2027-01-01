// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createElement, type ReactNode } from "react";
import { MachinePrefix } from "./machineSession";
import { useChatPreferences, useActiveChats, defaultPreferences } from "./useActiveChats";

const tab = { id: '["w","t"]', threadId: "t", title: "Task", workspaceId: "w", workspaceName: "Project", kind: "chat" as const };
const options = {
  tabs: [tab], activeId: null as string | null, preferences: defaultPreferences,
  statuses: { t: { isProcessing: false, hasUnread: false } },
  waiting: new Set<string>(), pinned: new Set<string>(), drafts: new Set<string>(),
};
const running = { ...options, statuses: { t: { isProcessing: true, hasUnread: false } } };
afterEach(() => { localStorage.clear(); vi.useRealTimers(); });

it("ignores passive visits and expires completed work only after it has been read", () => {
  vi.useFakeTimers();
  const { result, rerender } = renderHook(useActiveChats, { initialProps: options });
  expect(result.current.items).toEqual([]);
  rerender(running);
  expect(result.current.items[0].activity).toBe("running");
  rerender({ ...options, statuses: { t: { isProcessing: false, hasUnread: true } } });
  act(() => vi.advanceTimersByTime(3600000));
  expect(result.current.items[0].activity).toBe("unread");
  rerender({ ...options, activeId: tab.id });
  expect(result.current.items[0].activity).toBe("recent");
  act(() => vi.advanceTimersByTime(1800001));
  expect(result.current.items).toEqual([]);
});
it("restores recent work, respects dismissal and readmits new work", () => {
  const first = renderHook(useActiveChats, { initialProps: running });
  first.rerender(options);
  first.unmount();
  const { result, rerender } = renderHook(useActiveChats, { initialProps: options });
  expect(result.current.items[0].activity).toBe("recent");
  act(() => result.current.remove(tab.id));
  expect(result.current.items).toEqual([]);
  rerender(running);
  expect(result.current.items[0].activity).toBe("running");
});
it("orders drafts and pins by selection and prioritizes input requests", () => {
  const other = { ...tab, id: "draft:b", threadId: null, draftId: "b", kind: "draft" as const };
  const state = { ...options, tabs: [tab, other], pinned: new Set([tab.id]), drafts: new Set([other.id]), activeId: other.id };
  const { result, rerender } = renderHook(useActiveChats, { initialProps: state });
  expect(result.current.items.map(item => item.activity)).toEqual(["draft", "pinned"]);
  rerender({ ...state, activeId: tab.id, waiting: new Set([tab.id]) });
  expect(result.current.items[0].activity).toBe("waiting");
});

it("puts a draft first seen on departure directly behind the current chat", () => {
  const b = { ...tab, id: "b", threadId: "b" };
  const c = { ...tab, id: "c", threadId: "c" };
  const state = { ...options, tabs: [b, c, tab], activeId: tab.id, pinned: new Set(["b", "c"]) };
  const { result, rerender } = renderHook(useActiveChats, { initialProps: state });
  rerender({ ...state, activeId: "b", drafts: new Set([tab.id]) });
  expect(result.current.items.map(item => item.id)).toEqual(["b", tab.id, "c"]);
});

it("isolates tab visibility and activity between the Mac and a paired PC", () => {
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(MachinePrefix.Provider, { value: "paired.pc." }, children);
  const remote = renderHook(useChatPreferences, { wrapper });
  expect(remote.result.current.preferences.showTabs).toBe(false);
  act(() => remote.result.current.update({ showTabs: true }));
  remote.unmount();
  const runningChat = renderHook(useActiveChats, { initialProps: running, wrapper });
  runningChat.rerender(options);
  runningChat.unmount();
  expect(renderHook(useChatPreferences).result.current.preferences.showTabs).toBe(false);
  expect(renderHook(useActiveChats, { initialProps: options }).result.current.items).toEqual([]);
  expect(renderHook(useChatPreferences, { wrapper }).result.current.preferences.showTabs).toBe(true);
  expect(renderHook(useActiveChats, { initialProps: options, wrapper }).result.current.items).toHaveLength(1);
});

it("can hide drafts and pins without discarding them", () => {
  const state = { ...options, pinned: new Set([tab.id]), drafts: new Set([tab.id]) };
  const { result, rerender } = renderHook(useActiveChats, { initialProps: state });
  rerender({ ...state, preferences: { ...defaultPreferences, includePinned: false, includeDrafts: false } });
  expect(result.current.items).toHaveLength(0);
  rerender(state);
  expect(result.current.items[0].activity).toBe("draft");
});
