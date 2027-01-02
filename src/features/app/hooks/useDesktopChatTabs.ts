import { useMachinePrefix } from "@app/hooks/machineSession";
import { useCallback, useEffect, useState } from "react";
import type { ThreadSummary, WorkspaceInfo } from "@/types";

const STORAGE_KEY = "codexmonitor.openChatTabs";

type OpenChat = { workspaceId: string; threadId: string; title: string };
type OpenDraft = { workspaceId: string; draftId: string };
type OpenTab = OpenChat | OpenDraft;

export type TabCloseMode = "current" | "others" | "all";

export type DesktopChatTab = Omit<OpenChat, "threadId"> & {
  id: string;
  threadId: string | null;
  draftId?: string;
  workspaceName: string;
  kind: "chat" | "workspace" | "draft";
  isRunning?: boolean;
};

type UseDesktopChatTabsOptions = {
  enabled: boolean;
  hasLoaded: boolean;
  activeWorkspaceId: string | null;
  activeThreadId: string | null;
  activeDraftId: string | null;
  pendingDrafts: ReadonlySet<string>;
  threadStatusById: Readonly<Record<string, { isProcessing: boolean } | undefined>>;
  workspacesById: ReadonlyMap<string, Pick<WorkspaceInfo, "name">>;
  deletingWorktreeIds: ReadonlySet<string>;
  threadsByWorkspace: Record<string, ThreadSummary[]>;
  isThreadHidden: (workspaceId: string, threadId: string) => boolean;
};

export function chatTabId(workspaceId: string, threadId: string | null) {
  return JSON.stringify([workspaceId, threadId]);
}

function draftTabId(draftId: string) {
  return `draft:${draftId}`;
}

function openTabId(tab: OpenTab) {
  return "draftId" in tab ? draftTabId(tab.draftId) : chatTabId(tab.workspaceId, tab.threadId);
}

function isOpenTab(value: unknown): value is OpenTab {
  if (
    typeof value !== "object" ||
    value === null ||
    !("workspaceId" in value) ||
    typeof value.workspaceId !== "string"
  ) {
    return false;
  }
  return (
    ("draftId" in value && typeof value.draftId === "string") ||
    ("threadId" in value &&
      typeof value.threadId === "string" &&
      "title" in value &&
      typeof value.title === "string")
  );
}

function readSession(key: string): { tabs: OpenTab[]; activeTabId: string | null } {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(key) ?? "null");
    // Earlier versions stored just the array of open chats.
    const session = typeof stored === "object" && stored !== null ? stored : {};
    const entries = Array.isArray(stored) ? stored : "tabs" in session ? session.tabs : null;
    const tabs = new Map<string, OpenTab>();
    if (Array.isArray(entries)) {
      for (const entry of entries) {
        if (isOpenTab(entry)) {
          tabs.set(openTabId(entry), entry);
        }
      }
    }
    return {
      tabs: [...tabs.values()],
      activeTabId:
        "activeTabId" in session && typeof session.activeTabId === "string"
          ? session.activeTabId
          : null,
    };
  } catch {
    return { tabs: [], activeTabId: null };
  }
}

export function useDesktopChatTabs({
  enabled,
  hasLoaded,
  activeWorkspaceId,
  activeThreadId,
  activeDraftId,
  pendingDrafts,
  threadStatusById,
  workspacesById,
  deletingWorktreeIds,
  threadsByWorkspace,
  isThreadHidden,
}: UseDesktopChatTabsOptions) {
  const storageKey = useMachinePrefix() + STORAGE_KEY;
  const [initialSession] = useState(() => readSession(storageKey));
  const [openTabs, setOpenTabs] = useState(initialSession.tabs);

  useEffect(() => {
    setOpenTabs((previous) => {
      const next: OpenTab[] = [];
      for (const tab of previous) {
        if ("draftId" in tab) {
          const moved = enabled && !activeThreadId && activeWorkspaceId &&
            tab.draftId === activeDraftId && tab.workspaceId !== activeWorkspaceId;
          next.push(moved ? { ...tab, workspaceId: activeWorkspaceId } : tab);
          continue;
        }
        if (isThreadHidden(tab.workspaceId, tab.threadId)) {
          continue;
        }
        const title = threadsByWorkspace[tab.workspaceId]?.find(
          (thread) => thread.id === tab.threadId,
        )?.name;
        next.push(title && title !== tab.title ? { ...tab, title } : tab);
      }
      if (
        enabled &&
        activeWorkspaceId &&
        workspacesById.has(activeWorkspaceId) &&
        !deletingWorktreeIds.has(activeWorkspaceId)
      ) {
        if (activeThreadId && !isThreadHidden(activeWorkspaceId, activeThreadId)) {
          const chat: OpenChat = {
            workspaceId: activeWorkspaceId,
            threadId: activeThreadId,
            title: threadsByWorkspace[activeWorkspaceId]?.find(
              (thread) => thread.id === activeThreadId,
            )?.name || "Chat",
          };
          if (!next.some((tab) => openTabId(tab) === openTabId(chat))) {
            next.push(chat);
          }
        } else if (activeDraftId && !next.some(
          (tab) => "draftId" in tab && tab.draftId === activeDraftId,
        )) {
          next.push({ workspaceId: activeWorkspaceId, draftId: activeDraftId });
        }
      }
      return next.length === previous.length && next.every((tab, index) => tab === previous[index])
        ? previous
        : next;
    });
  }, [
    enabled,
    activeWorkspaceId,
    activeThreadId,
    activeDraftId,
    workspacesById,
    deletingWorktreeIds,
    threadsByWorkspace,
    isThreadHidden,
  ]);

  const activeWorkspace = enabled && activeWorkspaceId && !deletingWorktreeIds.has(activeWorkspaceId)
    ? workspacesById.get(activeWorkspaceId)
    : null;
  const activeTabId = activeWorkspace && activeWorkspaceId
    ? activeDraftId
      ? draftTabId(activeDraftId)
      : chatTabId(activeWorkspaceId, activeThreadId)
    : null;
  const savedActiveId = enabled && hasLoaded
    ? activeTabId && openTabs.some((tab) => openTabId(tab) === activeTabId) ? activeTabId : null
    : initialSession.activeTabId;

  const persistOpenTabs = useCallback(() => {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({
        tabs: openTabs,
        activeTabId: savedActiveId,
      }));
      return true;
    } catch {
      // Tabs still work for the current session when storage is unavailable.
      return false;
    }
  }, [openTabs, savedActiveId, storageKey]);

  useEffect(() => {
    persistOpenTabs();
  }, [persistOpenTabs]);

  const tabs: DesktopChatTab[] = [];
  if (enabled) {
    for (const tab of openTabs) {
      const workspace = workspacesById.get(tab.workspaceId);
      if (!workspace || deletingWorktreeIds.has(tab.workspaceId)) {
        continue;
      }
      if ("draftId" in tab) {
        tabs.push({
          ...tab,
          id: draftTabId(tab.draftId),
          title: "New chat",
          workspaceName: workspace.name,
          threadId: null,
          kind: "draft",
          isRunning: pendingDrafts.has(tab.draftId),
        });
      } else if (!isThreadHidden(tab.workspaceId, tab.threadId)) {
        tabs.push({
          ...tab,
          id: chatTabId(tab.workspaceId, tab.threadId),
          workspaceName: workspace.name,
          kind: "chat",
          isRunning: threadStatusById[tab.threadId]?.isProcessing,
        });
      }
    }
    if (activeWorkspace && activeWorkspaceId && !activeThreadId && !activeDraftId) {
      tabs.unshift({
        id: chatTabId(activeWorkspaceId, null),
        workspaceId: activeWorkspaceId,
        workspaceName: activeWorkspace.name,
        threadId: null,
        kind: "workspace",
        title: activeWorkspace.name,
      });
    }
  }

  function closeTab(tab: DesktopChatTab, mode: TabCloseMode = "current"): DesktopChatTab | null | undefined {
    const index = tabs.findIndex(({ id }) => id === tab.id);
    if (index < 0) return undefined;
    if (mode !== "current") {
      const keepId = mode === "others" ? tab.id : null;
      setOpenTabs(previous => previous.filter(entry => openTabId(entry) === keepId));
      if (!activeTabId || activeTabId === keepId || tabs.some(t => t.id === activeTabId && t.kind === "workspace" && mode === "all")) return undefined;
      return mode === "others" ? tab : null;
    }
    if (tab.kind === "workspace") {
      return undefined;
    }
    setOpenTabs((previous) => previous.filter((entry) => openTabId(entry) !== tab.id));
    if (tab.id !== activeTabId) {
      return undefined;
    }
    return tabs[index + 1] ?? tabs[index - 1] ?? null;
  }

  const convertDraft = useCallback((draftId: string, workspaceId: string, threadId: string) => {
    const chat = { workspaceId, threadId, title: "Chat" };
    setOpenTabs((previous) => {
      const existingId = chatTabId(workspaceId, threadId);
      if (!previous.some((tab) => "draftId" in tab && tab.draftId === draftId)) {
        return previous;
      }
      return previous
        .filter((tab) => openTabId(tab) !== existingId)
        .map((tab) => "draftId" in tab && tab.draftId === draftId ? chat : tab);
    });
  }, []);

  const restoredTab = hasLoaded
    ? tabs.find((tab) => tab.id === initialSession.activeTabId)
    : undefined;
  return {
    persistOpenTabs,
    tabs,
    activeTabId,
    restoredTab,
    closeTab,
    convertDraft,
  };
}
