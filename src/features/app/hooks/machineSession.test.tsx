// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { beforeEach, expect, it } from "vitest";
import { useTabDrafts } from "@/features/composer/hooks/useTabDrafts";
import { useThreadStorage } from "@threads/hooks/useThreadStorage";
import { useDesktopChatTabs } from "./useDesktopChatTabs";
import { MachinePrefix, machineId, preserveMachine, selectMachine, storagePrefix } from "./machineSession";

beforeEach(() => localStorage.clear());

const target = { id: "work", name: "Work", host: "pc:4732", provider: "tcp" as const, token: "example-token" };
const local = { backendMode: "local" as const, remoteBackends: [target], activeRemoteBackendId: null,
  remoteBackendHost: "old", remoteBackendToken: null, remoteBackendProvider: "tcp" as const };

it("switches the whole target together without using its token or display name as an identity", () => {
  const remote = selectMachine(local, "work");
  expect(remote).toMatchObject({ backendMode: "remote", remoteBackendHost: target.host,
    activeRemoteBackendId: "work", remoteBackendToken: target.token });
  expect(machineId(remote)).not.toContain(target.token);
  expect(machineId({ ...remote, remoteBackendHost: "different" })).not.toBe(machineId(remote));
  expect(machineId(selectMachine(remote, null))).toBe(machineId(local));
  expect(() => selectMachine(local, "missing")).toThrow();
});

it("keeps A pinned when Settings selects local or a newly saved B", () => {
  const a = selectMachine(local, "work");
  const b = { ...target, id: "other", host: "other:4732" };
  const next = selectMachine({ ...a, remoteBackends: [target, b] }, b.id);
  for (const destination of [selectMachine(a, null), next]) {
    const saved = preserveMachine(a, destination);
    expect(machineId(saved)).toBe(machineId(a));
    expect(saved.remoteBackends).toEqual(destination.remoteBackends);
    expect(selectMachine(saved, "work")).toEqual(saved);
  }
});

it("keeps pre-upgrade tabs and drafts with the original machine", () => {
  localStorage.setItem("codexmonitor.openChatTabs", "[]");
  const id = machineId(selectMachine(local, "work"));
  expect(storagePrefix(id)).toBe("");
  expect(storagePrefix("local")).not.toBe("");
  expect(storagePrefix(id)).toBe("");
});

function mount(prefix: string, active: boolean) {
  return renderHook(() => ({
    drafts: useTabDrafts("codexmonitor.tabText", (v): v is string => typeof v === "string"),
    threads: useThreadStorage(),
    tabs: useDesktopChatTabs({
      enabled: true, hasLoaded: true, activeWorkspaceId: active ? "same" : null,
      activeThreadId: null, activeDraftId: active ? "one" : null, pendingDrafts: new Set(),
      threadStatusById: {}, workspacesById: new Map([["same", { name: "Shared ID" }]]),
      deletingWorktreeIds: new Set(), threadsByWorkspace: {}, isThreadHidden: () => false,
    }),
  }), { wrapper: ({ children }: PropsWithChildren) =>
    <MachinePrefix.Provider value={prefix}>{children}</MachinePrefix.Provider> });
}

it("isolates matching project, tab, thread and draft IDs across remounts", () => {
  const first = mount("", true);
  act(() => {
    first.result.current.drafts[1]({ "draft:one": "local", existing: "unsent" });
    first.result.current.threads.pinThread("same", "existing");
  });
  first.unmount();
  const remote = mount("remote:", false);
  expect(remote.result.current.tabs.tabs).toEqual([]);
  expect(remote.result.current.drafts[0]).toEqual({});
  expect(remote.result.current.threads.isThreadPinned("same", "existing")).toBe(false);
  act(() => remote.result.current.drafts[1]({ "draft:one": "remote" }));
  remote.unmount();
  const back = mount("", false);
  expect(back.result.current.tabs.restoredTab?.draftId).toBe("one");
  expect(back.result.current.drafts[0]).toEqual({ "draft:one": "local", existing: "unsent" });
  expect(back.result.current.threads.isThreadPinned("same", "existing")).toBe(true);
  back.unmount();
  expect(mount("remote:", false).result.current.drafts[0]).toEqual({ "draft:one": "remote" });
});

it("keeps each account's drafts with its original window after a restart", async () => {
  const { accountPrefix } = await import("./machineSession");
  expect(accountPrefix("original", "main")).toBe("");
  const second = accountPrefix("second", "main");
  expect(second).not.toBe("");
  expect(accountPrefix("second", "other-window")).not.toBe(second);
  expect(accountPrefix("second", "main")).toBe(second);
  expect(accountPrefix("original", "main")).toBe("");
});
