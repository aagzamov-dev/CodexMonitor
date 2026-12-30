import { expect, it, vi } from "vitest";
import type { ConversationItem } from "@/types";
import {
  buildResumeHydrationPlan,
  buildWorkspacePathLookup,
  resolveThreadWorkspace,
} from "./threadActionHelpers";

it("uses Codex project identity and explicit assignments before directory matching", () => {
  const lookup = buildWorkspacePathLookup([
    { id: "manual", name: "Manual", path: "/repo/child", connected: true,
      settings: { sidebarCollapsed: false }, codexProjectlessThreadIds: ["none"] },
    { id: "saved", name: "Saved", path: "/repo", connected: false,
      settings: { sidebarCollapsed: true }, codexProject: {
        ids: ["old", "canonical"], rootPaths: ["/repo", "/other"], threadIds: ["assigned"], discovered: true,
      } },
  ]);
  const all = new Set(["manual", "saved"]);
  const child = { cwd: "/repo/child" };
  expect(resolveThreadWorkspace({ ...child, projectId: "canonical" }, lookup, all)).toBe("saved");
  expect(resolveThreadWorkspace({ ...child, id: "assigned" }, lookup, all)).toBe("saved");
  expect(resolveThreadWorkspace({ ...child, id: "none" }, lookup, all)).toBeNull();
  expect(resolveThreadWorkspace({ cwd: "/other" }, lookup, all)).toBe("saved");
  expect(resolveThreadWorkspace(child, lookup, all)).toBe("manual");
  expect(resolveThreadWorkspace({ ...child, id: "assigned" }, lookup, new Set(["manual"]))).toBeNull();
});

const resumeContext = {
  getCustomName: () => undefined,
  localActiveTurnId: null,
  localStatus: undefined,
  threadId: "thread-1",
  workspaceId: "ws-1",
};

it("keeps the visible snapshot without converting a full resume response", () => {
  const remoteText = vi.fn(() => "Saved reply");
  const localItems: ConversationItem[] = [
    { kind: "message", id: "local", role: "assistant", text: "Visible reply" },
  ];
  const plan = buildResumeHydrationPlan({
    ...resumeContext,
    localItems,
    replaceLocal: false,
    thread: { turns: [{ items: [{ id: "saved", type: "agentMessage", get text() {
      return remoteText();
    } }] }] },
  });

  expect(plan.shouldHydrate).toBe(false);
  expect(plan.mergedItems).toBe(localItems);
  expect(remoteText).not.toHaveBeenCalled();
});

it("replaces a stale snapshot without comparing each saved item to it", () => {
  const localId = vi.fn(() => "stale");
  const localItems: ConversationItem[] = [
    { kind: "message", get id() { return localId(); }, role: "assistant", text: "Stale reply" },
  ];
  const plan = buildResumeHydrationPlan({
    ...resumeContext,
    localItems,
    replaceLocal: true,
    thread: { turns: [{ items: [
      { id: "earliest", type: "agentMessage", text: "First reply" },
      { id: "latest", type: "agentMessage", text: "Latest reply" },
      { id: "prompt", type: "userMessage", content: [{ type: "text", text: "Follow-up" }] },
    ] }] },
  });

  expect(plan.mergedItems.map((item) => item.id)).toEqual(["earliest", "latest", "prompt"]);
  expect(plan.lastMessageText).toBe("Latest reply");
  expect(localId).not.toHaveBeenCalled();
});

it("keeps the Codex title after resuming a named fork", () => {
  const plan = buildResumeHydrationPlan({
    ...resumeContext,
    localItems: [],
    replaceLocal: false,
    thread: { name: "Named fork", preview: "Shared prompt", turns: [] },
  });
  expect(plan.threadName).toBe("Named fork");
  expect(plan.lastMessageText).toBe("Shared prompt");
});

it("keeps earlier visible messages while reconciling a recent history page", () => {
  const plan = buildResumeHydrationPlan({
    ...resumeContext,
    localItems: [
      { kind: "message", id: "old", role: "assistant", text: "Earlier reply" },
      { kind: "message", id: "current", role: "assistant", text: "Partial reply" },
    ],
    replaceLocal: true,
    preserveEarlierItems: true,
    thread: { turns: [{ items: [
      { id: "new", type: "agentMessage", text: "New message" },
      { id: "current", type: "agentMessage", text: "Completed reply" },
    ] }] },
  });

  expect(plan.mergedItems.map(item => item.id)).toEqual(["old", "new", "current"]);
  expect(plan.lastMessageText).toBe("Completed reply");
});
