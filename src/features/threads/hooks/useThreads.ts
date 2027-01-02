import { useMachineActive, useMachinePrefix } from "@app/hooks/machineSession";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { pairedHost } from "@services/pairedHost";
import * as Sentry from "@sentry/react";
import type {
  CollabAgentRef,
  ConversationItem,
  CustomPromptOption,
  DebugEntry,
  ServiceTier,
  ThreadListSortKey,
  WorkspaceInfo,
} from "@/types";
import { CHAT_SCROLLBACK_DEFAULT } from "@utils/chatScrollback";
import { buildItemsFromThread, prepareThreadItems } from "@utils/threadItems";
import { useAppServerEvents } from "@app/hooks/useAppServerEvents";
import { initialState, threadReducer } from "./useThreadsReducer";
import { useThreadStorage } from "./useThreadStorage";
import { useThreadLinking } from "./useThreadLinking";
import { useThreadEventHandlers } from "./useThreadEventHandlers";
import { useThreadActions } from "./useThreadActions";
import { useThreadMessaging } from "./useThreadMessaging";
import { useThreadApprovals } from "./useThreadApprovals";
import { useThreadAccountInfo } from "./useThreadAccountInfo";
import { useThreadRateLimits } from "./useThreadRateLimits";
import { useThreadSelectors } from "./useThreadSelectors";
import { useThreadStatus } from "./useThreadStatus";
import { useThreadUserInput } from "./useThreadUserInput";
import { useThreadTitleAutogeneration } from "./useThreadTitleAutogeneration";
import { useDetachedReviewTracking } from "./useDetachedReviewTracking";
import {
  archiveThread as archiveThreadService,
  readThread as readThreadService,
  readThreadHistory,
  releaseThread,
  setThreadName as setThreadNameService,
} from "@services/tauri";
import {
  makeCustomNameKey,
  saveCustomName,
} from "@threads/utils/threadStorage";
import { getParentThreadIdFromThread } from "@threads/utils/threadRpc";
import {
  buildThreadSummaryFromThread,
  extractThreadFromResponse,
} from "@threads/utils/threadSummary";
import { getSubagentDescendantThreadIds } from "@threads/utils/subagentTree";

type UseThreadsOptions = {
  activeWorkspace: WorkspaceInfo | null;
  connectOnSelect?: (workspaceId: string, forceReconnect?: boolean) => Promise<void> | undefined;
  onWorkspaceConnected: (id: string) => void;
  onDebug?: (entry: DebugEntry) => void;
  ensureWorkspaceRuntimeCodexArgs?: (
    workspaceId: string,
    threadId: string | null,
  ) => Promise<void>;
  model?: string | null;
  effort?: string | null;
  serviceTier?: ServiceTier | null | undefined;
  collaborationMode?: Record<string, unknown> | null;
  accessMode?: "read-only" | "current" | "full-access";
  onSelectServiceTier?: (tier: ServiceTier | null | undefined) => void;
  reviewDeliveryMode?: "inline" | "detached";
  steerEnabled?: boolean;
  threadTitleAutogenerationEnabled?: boolean;
  chatHistoryScrollbackItems?: number | null;
  customPrompts?: CustomPromptOption[];
  onMessageActivity?: () => void;
  threadSortKey?: ThreadListSortKey;
  onThreadCodexMetadataDetected?: (
    workspaceId: string,
    threadId: string,
    metadata: { modelId: string | null; effort: string | null },
  ) => void;
};

function buildWorkspaceThreadKey(workspaceId: string, threadId: string) {
  return `${workspaceId}:${threadId}`;
}

const CASCADE_ARCHIVE_SKIP_TTL_MS = 120_000;
const SAVED_HISTORY_FALLBACK_DELAY_MS = 250;

type ThreadOpening = { historyTimer?: ReturnType<typeof setTimeout> };
type ThreadHistoryHydration = symbol | "complete" | "needs-read";
type SavedThreadPage = { items: ConversationItem[]; olderCursor?: string };

export function useThreads({
  activeWorkspace,
  connectOnSelect,
  onWorkspaceConnected,
  onDebug,
  ensureWorkspaceRuntimeCodexArgs,
  model,
  effort,
  serviceTier,
  collaborationMode,
  accessMode,
  onSelectServiceTier,
  reviewDeliveryMode = "inline",
  steerEnabled = false,
  threadTitleAutogenerationEnabled = false,
  chatHistoryScrollbackItems,
  customPrompts = [],
  onMessageActivity,
  threadSortKey = "updated_at",
  onThreadCodexMetadataDetected,
}: UseThreadsOptions) {
  const prefix = useMachinePrefix();
  const machineActive = useMachineActive();
  const maxItemsPerThread =
    chatHistoryScrollbackItems === undefined
      ? CHAT_SCROLLBACK_DEFAULT
      : chatHistoryScrollbackItems;

  const [state, dispatch] = useReducer(
    threadReducer,
    maxItemsPerThread,
    (initialMaxItemsPerThread) => ({
      ...initialState,
      maxItemsPerThread: initialMaxItemsPerThread,
    }),
  );
  useEffect(() => {
    dispatch({ type: "setMaxItemsPerThread", maxItemsPerThread });
  }, [dispatch, maxItemsPerThread]);
  const loadedThreadsRef = useRef<Record<string, boolean>>({});
  const replaceOnResumeRef = useRef<Record<string, boolean>>({});
  const pendingInterruptsRef = useRef<Set<string>>(new Set());
  const planByThreadRef = useRef(state.planByThread);
  const itemsByThreadRef = useRef(state.itemsByThread);
  const threadsByWorkspaceRef = useRef(state.threadsByWorkspace);
  const activeTurnIdByThreadRef = useRef(state.activeTurnIdByThread);
  const subagentThreadByWorkspaceThreadRef = useRef<Record<string, true>>({});
  const threadParentByIdRef = useRef(state.threadParentById);
  const cascadeArchiveSkipRef = useRef<Record<string, number>>({});
  const subagentHydrationInFlightRef = useRef<Record<string, true>>({});
  planByThreadRef.current = state.planByThread;
  itemsByThreadRef.current = state.itemsByThread;
  threadsByWorkspaceRef.current = state.threadsByWorkspace;
  activeTurnIdByThreadRef.current = state.activeTurnIdByThread;
  threadParentByIdRef.current = state.threadParentById;
  const rateLimitsByWorkspaceRef = useRef(state.rateLimitsByWorkspace);
  rateLimitsByWorkspaceRef.current = state.rateLimitsByWorkspace;
  const { approvalAllowlistRef, handleApprovalDecision, handleApprovalRemember } =
    useThreadApprovals({ dispatch, onDebug });
  const { handleUserInputSubmit } = useThreadUserInput({ dispatch });
  const {
    customNamesRef,
    threadActivityRef,
    pinnedThreadsVersion,
    getCustomName,
    recordThreadActivity,
    pinThread,
    unpinThread,
    isThreadPinned,
    getPinTimestamp,
  } = useThreadStorage();

  const activeWorkspaceId = activeWorkspace?.id ?? null;
  const { activeThreadId, activeItems } = useThreadSelectors({
    activeWorkspaceId,
    activeThreadIdByWorkspace: state.activeThreadIdByWorkspace,
    itemsByThread: state.itemsByThread,
    threadsByWorkspace: state.threadsByWorkspace,
  });

  const getCurrentRateLimits = useCallback(
    (workspaceId: string) => rateLimitsByWorkspaceRef.current[workspaceId] ?? null,
    [],
  );

  const { refreshAccountRateLimits } = useThreadRateLimits({
    activeWorkspaceId,
    activeWorkspaceConnected: activeWorkspace?.connected,
    getCurrentRateLimits,
    dispatch,
    onDebug,
  });
  const { refreshAccountInfo } = useThreadAccountInfo({
    activeWorkspaceId,
    activeWorkspaceConnected: activeWorkspace?.connected,
    dispatch,
    onDebug,
  });

  const { markProcessing, markReviewing, setActiveTurnId } = useThreadStatus({
    dispatch,
  });

  const pushThreadErrorMessage = useCallback(
    (threadId: string, message: string) => {
      dispatch({
        type: "addAssistantMessage",
        threadId,
        text: message,
      });
      if (threadId !== activeThreadId) {
        dispatch({ type: "markUnread", threadId, hasUnread: true });
      }
    },
    [activeThreadId, dispatch],
  );

  const safeMessageActivity = useCallback(() => {
    try {
      void onMessageActivity?.();
    } catch {
      // Ignore refresh errors to avoid breaking the UI.
    }
  }, [onMessageActivity]);

  const setThreadLoaded = useCallback((threadId: string, isLoaded: boolean) => {
    loadedThreadsRef.current[threadId] = isLoaded;
  }, []);

  const renameThread = useCallback(
    (workspaceId: string, threadId: string, newName: string) => {
      saveCustomName(workspaceId, threadId, newName, prefix);
      const key = makeCustomNameKey(workspaceId, threadId);
      customNamesRef.current[key] = newName;
      dispatch({ type: "setThreadName", workspaceId, threadId, name: newName });
      void Promise.resolve(
        setThreadNameService(workspaceId, threadId, newName),
      ).catch((error) => {
        onDebug?.({
          id: `${Date.now()}-client-thread-rename-error`,
          timestamp: Date.now(),
          source: "error",
          label: "thread/name/set error",
          payload: error instanceof Error ? error.message : String(error),
        });
      });
    },
    [customNamesRef, dispatch, onDebug, prefix],
  );

  const onSubagentThreadDetected = useCallback(
    (workspaceId: string, threadId: string) => {
      if (!workspaceId || !threadId) {
        return;
      }
      subagentThreadByWorkspaceThreadRef.current[
        buildWorkspaceThreadKey(workspaceId, threadId)
      ] = true;
    },
    [],
  );

  const isSubagentThread = useCallback(
    (workspaceId: string, threadId: string) =>
      Boolean(
        subagentThreadByWorkspaceThreadRef.current[
          buildWorkspaceThreadKey(workspaceId, threadId)
        ],
      ),
    [],
  );

  const { applyCollabThreadLinks, applyCollabThreadLinksFromThread, updateThreadParent } =
    useThreadLinking({
      dispatch,
      threadParentById: state.threadParentById,
      onSubagentThreadDetected,
    });

  const handleWorkspaceConnected = useCallback(
    (workspaceId: string) => {
      onWorkspaceConnected(workspaceId);
      void refreshAccountRateLimits(workspaceId);
      void refreshAccountInfo(workspaceId);
    },
    [onWorkspaceConnected, refreshAccountRateLimits, refreshAccountInfo],
  );

  const handleAccountUpdated = useCallback(
    (workspaceId: string) => {
      void refreshAccountRateLimits(workspaceId, true);
      void refreshAccountInfo(workspaceId, true);
    },
    [refreshAccountRateLimits, refreshAccountInfo],
  );

  const isThreadHidden = useCallback(
    (workspaceId: string, threadId: string) =>
      Boolean(state.hiddenThreadIdsByWorkspace[workspaceId]?.[threadId]),
    [state.hiddenThreadIdsByWorkspace],
  );

  const getActiveTurnId = useCallback(
    (threadId: string) => activeTurnIdByThreadRef.current[threadId] ?? null,
    [],
  );

  const { registerDetachedReviewChild, handleReviewExited } =
    useDetachedReviewTracking({
      activeThreadId,
      dispatch,
      recordThreadActivity,
      safeMessageActivity,
      threadsByWorkspace: state.threadsByWorkspace,
      threadParentById: state.threadParentById,
      updateThreadParent,
    });

  const hydrateSubagentThreads = useCallback(
    async (workspaceId: string, receivers: CollabAgentRef[]) => {
      if (!workspaceId || receivers.length === 0) {
        return;
      }
      const uniqueThreadIds = Array.from(
        new Set(
          receivers
            .map((receiver) => receiver.threadId.trim())
            .filter((threadId) => threadId.length > 0),
        ),
      );
      if (uniqueThreadIds.length === 0) {
        return;
      }

      await Promise.all(
        uniqueThreadIds.map(async (threadId) => {
          const key = buildWorkspaceThreadKey(workspaceId, threadId);
          if (subagentHydrationInFlightRef.current[key]) {
            return;
          }
          const existingThread = threadsByWorkspaceRef.current[workspaceId]?.find(
            (thread) => thread.id === threadId,
          );
          if (existingThread?.subagentNickname && existingThread.subagentRole) {
            return;
          }

          subagentHydrationInFlightRef.current[key] = true;
          try {
            const response = await readThreadService(workspaceId, threadId);
            const thread = extractThreadFromResponse(response);
            if (!thread) {
              return;
            }
            const fallbackIndex =
              threadsByWorkspaceRef.current[workspaceId]?.length ?? 0;
            const summary = buildThreadSummaryFromThread({
              workspaceId,
              thread,
              fallbackIndex,
              getCustomName,
            });
            if (!summary) {
              return;
            }

            dispatch({ type: "ensureThread", workspaceId, threadId: summary.id });
            const preview = String(thread.preview ?? "").trim();
            const customName = getCustomName(workspaceId, summary.id);
            if (preview || customName) {
              dispatch({
                type: "setThreadName",
                workspaceId,
                threadId: summary.id,
                name: summary.name,
              });
            }
            dispatch({
              type: "mergeThreadSummary",
              workspaceId,
              threadId: summary.id,
              patch: {
                ...(summary.isSubagent ? { isSubagent: true } : {}),
                ...(summary.subagentNickname
                  ? { subagentNickname: summary.subagentNickname }
                  : {}),
                ...(summary.subagentRole ? { subagentRole: summary.subagentRole } : {}),
                ...(summary.createdAt !== undefined ? { createdAt: summary.createdAt } : {}),
              },
            });
            if (summary.updatedAt > 0) {
              dispatch({
                type: "setThreadTimestamp",
                workspaceId,
                threadId: summary.id,
                timestamp: summary.updatedAt,
              });
            }
            const parentThreadId = getParentThreadIdFromThread(thread);
            if (parentThreadId) {
              updateThreadParent(parentThreadId, [summary.id]);
            }
            if (summary.isSubagent) {
              onSubagentThreadDetected(workspaceId, summary.id);
            }
          } catch (error) {
            onDebug?.({
              id: `${Date.now()}-client-thread-read-error`,
              timestamp: Date.now(),
              source: "error",
              label: "thread/read error",
              payload: {
                workspaceId,
                threadId,
                error: error instanceof Error ? error.message : String(error),
              },
            });
          } finally {
            delete subagentHydrationInFlightRef.current[key];
          }
        }),
      );
    },
    [dispatch, getCustomName, onDebug, onSubagentThreadDetected, updateThreadParent],
  );

  const { onUserMessageCreated } = useThreadTitleAutogeneration({
    enabled: threadTitleAutogenerationEnabled,
    itemsByThreadRef,
    threadsByWorkspaceRef,
    getCustomName,
    renameThread,
    onDebug,
  });

  const threadHandlers = useThreadEventHandlers({
    activeThreadId,
    dispatch,
    getItemsForThread: (threadId) => itemsByThreadRef.current[threadId] ?? [],
    planByThreadRef,
    getCurrentRateLimits,
    getCustomName,
    isThreadHidden,
    setThreadLoaded,
    markProcessing,
    markReviewing,
    setActiveTurnId,
    getActiveTurnId,
    safeMessageActivity,
    recordThreadActivity,
    onUserMessageCreated,
    pushThreadErrorMessage,
    onDebug,
    onWorkspaceConnected: handleWorkspaceConnected,
    applyCollabThreadLinks,
    hydrateSubagentThreads,
    onReviewExited: handleReviewExited,
    approvalAllowlistRef,
    pendingInterruptsRef,
  });

  const handleAccountLoginCompleted = useCallback(
    (workspaceId: string) => {
      handleAccountUpdated(workspaceId);
    },
    [handleAccountUpdated],
  );

  const handleThreadStarted = useCallback(
    (workspaceId: string, thread: Record<string, unknown>) => {
      threadHandlers.onThreadStarted(workspaceId, thread);
      const threadId = String(thread.id ?? "").trim();
      if (!threadId) {
        return;
      }
      const parentThreadId = getParentThreadIdFromThread(thread);
      if (!parentThreadId) {
        return;
      }
      updateThreadParent(parentThreadId, [threadId]);
      onSubagentThreadDetected(workspaceId, threadId);
    },
    [onSubagentThreadDetected, threadHandlers, updateThreadParent],
  );

  const handleThreadArchived = useCallback(
    (workspaceId: string, threadId: string) => {
      if (!workspaceId || !threadId) {
        return;
      }
      threadHandlers.onThreadArchived?.(workspaceId, threadId);
      unpinThread(workspaceId, threadId);

      const skipKey = buildWorkspaceThreadKey(workspaceId, threadId);
      const skipAt = cascadeArchiveSkipRef.current[skipKey] ?? null;
      if (skipAt !== null) {
        delete cascadeArchiveSkipRef.current[skipKey];
        if (
          skipAt > 0 &&
          Date.now() - skipAt >= 0 &&
          Date.now() - skipAt < CASCADE_ARCHIVE_SKIP_TTL_MS
        ) {
          return;
        }
      }

      const descendants = getSubagentDescendantThreadIds({
        rootThreadId: threadId,
        threadParentById: threadParentByIdRef.current,
        isSubagentThread: (candidateId) =>
          isSubagentThread(workspaceId, candidateId),
      });
      if (descendants.length === 0) {
        return;
      }

      onDebug?.({
        id: `${Date.now()}-client-thread-archive-cascade`,
        timestamp: Date.now(),
        source: "client",
        label: "thread/archive cascade",
        payload: { workspaceId, rootThreadId: threadId, descendantCount: descendants.length },
      });

      const now = Date.now();
      Object.entries(cascadeArchiveSkipRef.current).forEach(([key, timestamp]) => {
        if (now - timestamp >= CASCADE_ARCHIVE_SKIP_TTL_MS) {
          delete cascadeArchiveSkipRef.current[key];
        }
      });

      void (async () => {
        for (const descendantId of descendants) {
          if (!machineActive()) return;
          const descendantKey = buildWorkspaceThreadKey(workspaceId, descendantId);
          cascadeArchiveSkipRef.current[descendantKey] = Date.now();
          try {
            await archiveThreadService(workspaceId, descendantId);
          } catch (error) {
            delete cascadeArchiveSkipRef.current[descendantKey];
            onDebug?.({
              id: `${Date.now()}-client-thread-archive-cascade-error`,
              timestamp: Date.now(),
              source: "error",
              label: "thread/archive cascade error",
              payload: {
                workspaceId,
                rootThreadId: threadId,
                threadId: descendantId,
                error: error instanceof Error ? error.message : String(error),
              },
            });
          }
        }
      })();
    },
    [isSubagentThread, machineActive, onDebug, threadHandlers, unpinThread],
  );

  const handleThreadUnarchived = useCallback(
    (workspaceId: string, threadId: string) => {
      threadHandlers.onThreadUnarchived?.(workspaceId, threadId);
    },
    [threadHandlers],
  );

  const handlers = useMemo(
    () => ({
      ...threadHandlers,
      onThreadStarted: handleThreadStarted,
      onThreadArchived: handleThreadArchived,
      onThreadUnarchived: handleThreadUnarchived,
      onAccountUpdated: handleAccountUpdated,
      onAccountLoginCompleted: handleAccountLoginCompleted,
    }),
    [
      threadHandlers,
      handleThreadStarted,
      handleThreadArchived,
      handleThreadUnarchived,
      handleAccountUpdated,
      handleAccountLoginCompleted,
    ],
  );

  useAppServerEvents(handlers);

  const opening = useRef(new Map<string, ThreadOpening>());
  const pendingClose = useRef(new Map<string, string>());
  const releases = useRef(new Map<string, Promise<void>>());
  const fallbackReads = useRef(new Map<string, Promise<SavedThreadPage | null>>());
  const historyHydrations = useRef(new Map<string, ThreadHistoryHydration>());
  const closedHistoryThreads = useRef(new Set<string>());
  const historyMounted = useRef(true);
  const [savedHistoryByThread, setSavedHistoryByThread] = useState<
    Record<string, ConversationItem[]>
  >({});
  const olderCursors = useRef(new Map<string, string>());
  const visibleWorkspace = useRef(activeWorkspaceId);
  visibleWorkspace.current = activeWorkspaceId;
  const visibleThread = useRef(activeThreadId);
  visibleThread.current = activeThreadId;
  const pendingPage = useRef<symbol | null>(null);
  useEffect(() => {
    return () => { pendingPage.current = null; };
  }, [activeWorkspaceId, activeThreadId]);

  const onLoadOlderMessages = useCallback(async () => {
    if (!activeThreadId || !activeWorkspaceId || pendingPage.current) return;
    const cursor = olderCursors.current.get(activeThreadId);
    if (!cursor) return;
    const request = Symbol();
    pendingPage.current = request;
    try {
      const response = await readThreadHistory(activeWorkspaceId, activeThreadId, cursor);
      if (pendingPage.current !== request || !machineActive() ||
          olderCursors.current.get(activeThreadId) !== cursor) return;
      if (!response || typeof response !== "object") return;
      const thread = extractThreadFromResponse(response as Record<string, unknown>);
      if (thread?.id !== activeThreadId || !Array.isArray(thread.turns)) return;
      const next = "olderCursor" in response ? response.olderCursor : undefined;
      if (typeof next === "string" && next && next !== cursor) {
        olderCursors.current.set(activeThreadId, next);
      } else {
        olderCursors.current.delete(activeThreadId);
        historyHydrations.current.set(activeThreadId, "complete");
      }
      const items = buildItemsFromThread(thread);
      if (savedHistoryByThread[activeThreadId] && !itemsByThreadRef.current[activeThreadId]?.length) {
        setSavedHistoryByThread(previous => {
          const saved = previous[activeThreadId];
          if (!saved) return previous;
          const existing = new Set(saved.map(item => item.id));
          return { ...previous, [activeThreadId]: [...items.filter(item => !existing.has(item.id)), ...saved] };
        });
      } else {
        dispatch({ type: "prependThreadHistory", threadId: activeThreadId, items });
      }
    } catch (error) {
      onDebug?.({ id: `${Date.now()}-older-turns`, timestamp: Date.now(), source: "error",
        label: "Loading older messages failed", payload: String(error) });
    } finally {
      if (pendingPage.current === request) pendingPage.current = null;
    }
  }, [activeThreadId, activeWorkspaceId, machineActive, onDebug, savedHistoryByThread]);
  const clearSavedHistory = useCallback((threadIds: string[]) => {
    setSavedHistoryByThread(previous => {
      if (!threadIds.some(threadId => threadId in previous)) return previous;
      const next = { ...previous };
      for (const threadId of threadIds) delete next[threadId];
      return next;
    });
  }, []);

  useEffect(() => {
    const hydrated = Object.keys(savedHistoryByThread).filter(threadId =>
      loadedThreadsRef.current[threadId] || state.itemsByThread[threadId]?.length,
    );
    if (hydrated.length > 0) clearSavedHistory(hydrated);
  }, [clearSavedHistory, savedHistoryByThread, state.itemsByThread, state.threadResumeLoadingById]);

  useEffect(() => {
    historyMounted.current = true;
    const openings = opening.current;
    const reads = fallbackReads.current;
    const hydrations = historyHydrations.current;
    return () => {
      historyMounted.current = false;
      for (const request of openings.values()) clearTimeout(request.historyTimer);
      openings.clear();
      reads.clear();
      hydrations.clear();
    };
  }, []);

  const readSavedThreadHistory = useCallback(async (workspaceId: string, threadId: string, preview = false) => {
    try {
      const response = preview
        ? await readThreadHistory(workspaceId, threadId, "")
        : await readThreadHistory(workspaceId, threadId);
      const thread = response && typeof response === "object"
        ? extractThreadFromResponse(response as Record<string, unknown>)
        : null;
      if (thread?.id !== threadId) return null;
      const olderCursor = response && typeof response === "object" && "olderCursor" in response &&
        typeof response.olderCursor === "string" ? response.olderCursor : undefined;
      return { items: buildItemsFromThread(thread), olderCursor };
    } catch (error) {
      onDebug?.({
        id: `${Date.now()}-thread-history-read-error`,
        timestamp: Date.now(),
        source: "error",
        label: "thread/read history error",
        payload: String(error),
      });
      return null;
    }
  }, [onDebug]);

  const loadSavedThreadHistory = useCallback((workspaceId: string, threadId: string) => {
    if (visibleThread.current !== threadId || !machineActive() ||
      closedHistoryThreads.current.has(threadId) || fallbackReads.current.has(threadId) ||
      loadedThreadsRef.current[threadId] ||
      itemsByThreadRef.current[threadId]?.length) {
      return;
    }
    const read = readSavedThreadHistory(workspaceId, threadId, true);
    fallbackReads.current.set(threadId, read);
    void read.then(page => {
      if (fallbackReads.current.get(threadId) !== read) return;
      if (page && !loadedThreadsRef.current[threadId]) {
        if (page.olderCursor) olderCursors.current.set(threadId, page.olderCursor);
        setSavedHistoryByThread(previous => ({ ...previous, [threadId]: page.items }));
      }
      // A partial resume can reuse this read even if the history arrived first.
      if (!page || !opening.current.has(threadId)) fallbackReads.current.delete(threadId);
    });
  }, [machineActive, readSavedThreadHistory]);

  const handleThreadResumeSnapshot = useCallback(
    (
      workspaceId: string, threadId: string, hasEarlierTurns: boolean,
      didHydrate: boolean, olderCursor?: string, resetBoundary?: boolean,
    ) => {
      if (!historyMounted.current) return;
      if (resetBoundary) {
        historyHydrations.current.delete(threadId);
        olderCursors.current.delete(threadId);
      }
      if (olderCursor) {
        // Keep the oldest loaded boundary across reconnects and writer handoffs.
        if (!itemsByThreadRef.current[threadId]?.length ||
            (!olderCursors.current.has(threadId) && historyHydrations.current.get(threadId) !== "complete")) {
          olderCursors.current.set(threadId, olderCursor);
        }
        fallbackReads.current.delete(threadId);
        clearSavedHistory([threadId]);
        return;
      }
      if (closedHistoryThreads.current.has(threadId)) {
        if (didHydrate) historyHydrations.current.set(threadId, hasEarlierTurns ? "needs-read" : "complete");
        return;
      }
      const previousHydration = historyHydrations.current.get(threadId);
      if (!didHydrate && (!hasEarlierTurns || previousHydration === "complete" ||
        typeof previousHydration === "symbol")) return;
      const fallback = fallbackReads.current.get(threadId);
      fallbackReads.current.delete(threadId);
      if (!hasEarlierTurns) {
        olderCursors.current.delete(threadId);
        historyHydrations.current.set(threadId, "complete");
        clearSavedHistory([threadId]);
        return;
      }

      const hydration = Symbol();
      historyHydrations.current.set(threadId, hydration);
      void (async () => {
        let page = await (fallback ?? readSavedThreadHistory(workspaceId, threadId));
        if (historyHydrations.current.get(threadId) !== hydration) return;
        if (!page) page = await readSavedThreadHistory(workspaceId, threadId);
        if (historyHydrations.current.get(threadId) !== hydration) return;
        if (!page) {
          historyHydrations.current.set(threadId, "needs-read");
          return;
        }
        if (page.olderCursor) {
          olderCursors.current.set(threadId, page.olderCursor);
          historyHydrations.current.delete(threadId);
        } else {
          olderCursors.current.delete(threadId);
          historyHydrations.current.set(threadId, "complete");
        }
        dispatch({ type: "prependThreadHistory", threadId, items: page.items });
        clearSavedHistory([threadId]);
      })();
    },
    [clearSavedHistory, readSavedThreadHistory],
  );

  const {
    readOnlyThreads,
    isThreadResumePending,
    startThreadForWorkspace: startThreadForWorkspaceInternal,
    forkThreadForWorkspace,
    resumeThreadForWorkspace,
    resumeThreadWithSnapshot,
    refreshThread: refreshThreadInternal,
    resetWorkspaceThreads,
    listThreadsForWorkspaces,
    listThreadsForWorkspace,
    loadOlderThreadsForWorkspace,
    archiveThread,
  } = useThreadActions({
    dispatch,
    itemsByThread: state.itemsByThread,
    threadsByWorkspace: state.threadsByWorkspace,
    activeThreadIdByWorkspace: state.activeThreadIdByWorkspace,
    activeTurnIdByThread: state.activeTurnIdByThread,
    threadParentById: state.threadParentById,
    threadListCursorByWorkspace: state.threadListCursorByWorkspace,
    threadStatusById: state.threadStatusById,
    threadSortKey,
    onDebug,
    getCustomName,
    threadActivityRef,
    loadedThreadsRef,
    replaceOnResumeRef,
    applyCollabThreadLinksFromThread,
    updateThreadParent,
    onSubagentThreadDetected,
    onThreadCodexMetadataDetected,
    onThreadResumeSnapshot: handleThreadResumeSnapshot,
  });

  const refreshThread = useCallback((workspaceId: string, threadId: string) => {
    if (!isThreadResumePending(threadId)) closedHistoryThreads.current.delete(threadId);
    return refreshThreadInternal(workspaceId, threadId);
  }, [isThreadResumePending, refreshThreadInternal]);

  const restoreThreadAfterReconnect = useCallback(async (workspaceId: string, threadId: string) => {
    if (!isThreadResumePending(threadId)) closedHistoryThreads.current.delete(threadId);
    const { hasSnapshot } = await resumeThreadWithSnapshot(workspaceId, threadId, true, true);
    return hasSnapshot;
  }, [isThreadResumePending, resumeThreadWithSnapshot]);

  const ensureWorkspaceRuntimeCodexArgsBestEffort = useCallback(
    async (workspaceId: string, threadId: string | null, phase: string) => {
      if (!ensureWorkspaceRuntimeCodexArgs) {
        return;
      }
      try {
        await ensureWorkspaceRuntimeCodexArgs(workspaceId, threadId);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        onDebug?.({
          id: `${Date.now()}-client-thread-runtime-codex-args-sync-error`,
          timestamp: Date.now(),
          source: "error",
          label: "thread/runtime-codex-args sync error",
          payload: `${phase}: ${detail}`,
        });
      }
    },
    [ensureWorkspaceRuntimeCodexArgs, onDebug],
  );

  const getWorkspaceThreadIds = useCallback(
    (workspaceId: string, includeThreadId?: string) => {
      const visibleThreadIds = (state.threadsByWorkspace[workspaceId] ?? [])
        .map((thread) => String(thread.id ?? "").trim())
        .filter((threadId) => threadId.length > 0);
      const hiddenThreadIds = Object.keys(
        state.hiddenThreadIdsByWorkspace[workspaceId] ?? {},
      );
      const activeThreadIdForWorkspace =
        state.activeThreadIdByWorkspace[workspaceId] ?? null;
      const threadIds = new Set([...visibleThreadIds, ...hiddenThreadIds]);
      if (activeThreadIdForWorkspace) {
        threadIds.add(activeThreadIdForWorkspace);
      }
      if (includeThreadId) {
        threadIds.add(includeThreadId);
      }
      return Array.from(threadIds);
    },
    [
      state.activeThreadIdByWorkspace,
      state.hiddenThreadIdsByWorkspace,
      state.threadsByWorkspace,
    ],
  );

  const hasProcessingThreadInWorkspace = useCallback(
    (workspaceId: string, excludedThreadId?: string) =>
      getWorkspaceThreadIds(workspaceId, excludedThreadId).some(
        (candidateThreadId) =>
          candidateThreadId !== excludedThreadId &&
          Boolean(state.threadStatusById[candidateThreadId]?.isProcessing),
      ),
    [getWorkspaceThreadIds, state.threadStatusById],
  );

  const shouldPreflightRuntimeCodexArgsForSend = useCallback(
    (workspaceId: string, threadId: string) =>
      !hasProcessingThreadInWorkspace(workspaceId, threadId),
    [hasProcessingThreadInWorkspace],
  );

  const startThreadForWorkspace = useCallback(
    async (workspaceId: string, options?: { activate?: boolean }) => {
      if (!machineActive()) return null;
      await ensureWorkspaceRuntimeCodexArgsBestEffort(workspaceId, null, "start");
      if (!machineActive()) return null;
      return startThreadForWorkspaceInternal(workspaceId, options);
    },
    [ensureWorkspaceRuntimeCodexArgsBestEffort, machineActive, startThreadForWorkspaceInternal],
  );

  const startThread = useCallback(async () => {
    if (!activeWorkspaceId) {
      return null;
    }
    return startThreadForWorkspace(activeWorkspaceId);
  }, [activeWorkspaceId, startThreadForWorkspace]);

  const ensureThreadForActiveWorkspace = useCallback(async () => {
    if (!activeWorkspace) {
      return null;
    }
    let threadId = activeThreadId;
    if (!threadId) {
      threadId = await startThreadForWorkspace(activeWorkspace.id);
      if (!threadId) {
        return null;
      }
    } else if (!loadedThreadsRef.current[threadId]) {
      await ensureWorkspaceRuntimeCodexArgsBestEffort(
        activeWorkspace.id,
        threadId,
        "resume",
      );
      if (!machineActive()) return null;
      return resumeThreadForWorkspace(activeWorkspace.id, threadId);
    }
    return threadId;
  }, [
    activeWorkspace,
    activeThreadId,
    ensureWorkspaceRuntimeCodexArgsBestEffort,
    machineActive,
    resumeThreadForWorkspace,
    startThreadForWorkspace,
  ]);

  const ensureThreadForWorkspace = useCallback(
    async (workspaceId: string) => {
      const currentActiveThreadId = state.activeThreadIdByWorkspace[workspaceId] ?? null;
      const shouldActivate = workspaceId === activeWorkspaceId;
      let threadId = currentActiveThreadId;
      if (!threadId) {
        threadId = await startThreadForWorkspace(workspaceId, {
          activate: shouldActivate,
        });
        if (!threadId) {
          return null;
        }
      } else if (!loadedThreadsRef.current[threadId]) {
        await ensureWorkspaceRuntimeCodexArgsBestEffort(workspaceId, threadId, "resume");
        if (!machineActive() || !await resumeThreadForWorkspace(workspaceId, threadId)) return null;
      }
      if (shouldActivate && currentActiveThreadId !== threadId) {
        dispatch({ type: "setActiveThreadId", workspaceId, threadId });
      }
      return threadId;
    },
    [
      activeWorkspaceId,
      dispatch,
      ensureWorkspaceRuntimeCodexArgsBestEffort,
      machineActive,
      loadedThreadsRef,
      resumeThreadForWorkspace,
      startThreadForWorkspace,
      state.activeThreadIdByWorkspace,
    ],
  );

  const {
    interruptTurn,
    sendUserMessage,
    sendUserMessageToThread,
    startFork,
    startReview,
    startUncommittedReview,
    startResume,
    startCompact,
    startApps,
    startMcp,
    startFast,
    startStatus,
    reviewPrompt,
    openReviewPrompt,
    closeReviewPrompt,
    showPresetStep,
    choosePreset,
    highlightedPresetIndex,
    setHighlightedPresetIndex,
    highlightedBranchIndex,
    setHighlightedBranchIndex,
    highlightedCommitIndex,
    setHighlightedCommitIndex,
    handleReviewPromptKeyDown,
    confirmBranch,
    selectBranch,
    selectBranchAtIndex,
    selectCommit,
    selectCommitAtIndex,
    confirmCommit,
    updateCustomInstructions,
    confirmCustom,
  } = useThreadMessaging({
    threadsByWorkspaceRef,
    activeWorkspace,
    activeThreadId,
    accessMode,
    model,
    effort,
    serviceTier,
    collaborationMode,
    onSelectServiceTier,
    reviewDeliveryMode,
    steerEnabled,
    customPrompts,
    ensureWorkspaceRuntimeCodexArgs,
    shouldPreflightRuntimeCodexArgsForSend,
    threadStatusById: state.threadStatusById,
    activeTurnIdByThread: state.activeTurnIdByThread,
    rateLimitsByWorkspace: state.rateLimitsByWorkspace,
    pendingInterruptsRef,
    dispatch,
    getCustomName,
    markProcessing,
    markReviewing,
    setActiveTurnId,
    recordThreadActivity,
    safeMessageActivity,
    onDebug,
    pushThreadErrorMessage,
    ensureThreadForActiveWorkspace,
    ensureThreadForWorkspace,
    refreshThread,
    forkThreadForWorkspace,
    updateThreadParent,
    registerDetachedReviewChild,
    renameThread,
  });

  const releaseThreadForWorkspace = useCallback((workspaceId: string, threadId: string) => {
    const request = opening.current.get(threadId);
    if (request) {
      clearTimeout(request.historyTimer);
      opening.current.delete(threadId);
    }
    closedHistoryThreads.current.add(threadId);
    fallbackReads.current.delete(threadId);
    if (typeof historyHydrations.current.get(threadId) === "symbol") {
      historyHydrations.current.set(threadId, "needs-read");
    }
    clearSavedHistory([threadId]);
    if (isThreadResumePending(threadId)) {
      pendingClose.current.set(threadId, workspaceId);
      return;
    }
    if (request) {
      dispatch({ type: "setThreadResumeLoading", threadId, isLoading: false });
    }
    if (readOnlyThreads.has(threadId)) {
      pendingClose.current.delete(threadId);
      replaceOnResumeRef.current[threadId] = true;
      return;
    }
    // A running turn still needs its approval and completion events.
    if (state.threadStatusById[threadId]?.isProcessing) {
      pendingClose.current.set(threadId, workspaceId);
      return;
    }
    pendingClose.current.delete(threadId);
    if (!loadedThreadsRef.current[threadId]) {
      replaceOnResumeRef.current[threadId] = true;
      return;
    }
    loadedThreadsRef.current[threadId] = false;
    replaceOnResumeRef.current[threadId] = true;
    const release = releaseThread(workspaceId, threadId).catch(error => {
      onDebug?.({
        id: `${Date.now()}-release-thread`,
        timestamp: Date.now(),
        source: "error",
        label: "thread/unsubscribe",
        payload: String(error),
      });
    }).finally(() => releases.current.delete(threadId));
    releases.current.set(threadId, release);
  }, [clearSavedHistory, isThreadResumePending, onDebug, readOnlyThreads, state.threadStatusById]);

  useEffect(() => {
    for (const [threadId, workspaceId] of pendingClose.current) {
      releaseThreadForWorkspace(workspaceId, threadId);
    }
  }, [releaseThreadForWorkspace, state.threadResumeLoadingById]);

  const hasLocalThreadSnapshot = useCallback(
    (threadId: string | null) => {
      if (!threadId || replaceOnResumeRef.current[threadId]) {
        return false;
      }
      return (
        loadedThreadsRef.current[threadId] === true ||
        (itemsByThreadRef.current[threadId]?.length ?? 0) > 0
      );
    },
    [itemsByThreadRef, loadedThreadsRef],
  );

  const setActiveThreadId = useCallback(
    (threadId: string | null, workspaceId?: string) => {
      const targetId = workspaceId ?? activeWorkspaceId;
      if (!targetId) {
        return;
      }
      const currentThreadId = state.activeThreadIdByWorkspace[targetId] ?? null;
      dispatch({ type: "setActiveThreadId", workspaceId: targetId, threadId });
      if (threadId && currentThreadId !== threadId) {
        Sentry.metrics.count("thread_switched", 1, {
          attributes: {
            workspace_id: targetId,
            thread_id: threadId,
            reason: "select",
          },
        });
      }
      if (threadId) {
        pendingClose.current.delete(threadId);
        closedHistoryThreads.current.delete(threadId);
        if (opening.current.has(threadId) || isThreadResumePending(threadId)) return;
        const request: ThreadOpening = {};
        opening.current.set(threadId, request);
        dispatch({ type: "setThreadResumeLoading", threadId, isLoading: true });
        void (async () => {
          try {
            const releasing = releases.current.get(threadId);
            if (releasing) await releasing;
            if (opening.current.get(threadId) !== request) return;
            let retried = false;
            const stillSelected = () =>
              opening.current.get(threadId) === request && machineActive() &&
              visibleWorkspace.current === targetId && visibleThread.current === threadId;
            const retryConnection = async (error: unknown) => {
              const message = error instanceof Error ? error.message : String(error);
              const closing = message.includes("is closing; retry thread/resume");
              const disconnected = message.startsWith("Codex app-server did not respond to initialize.") ||
                /workspace not connected|Codex session has closed|^request canceled$|^broken pipe/i.test(message);
              if (retried || pairedHost || (!closing && !disconnected)) return false;
              retried = true;
              await new Promise(resolve => setTimeout(resolve, 300));
              if (!stillSelected()) return false;
              onDebug?.({
                id: `${Date.now()}-thread-open-retry`,
                timestamp: Date.now(),
                source: "client",
                label: "thread/open retry",
                payload: { workspaceId: targetId, threadId, reason: message },
              });
              try {
                if (disconnected) await connectOnSelect?.(targetId, true);
                return stillSelected();
              } catch {
                return false;
              }
            };
            try {
              const connection = connectOnSelect?.(targetId);
              if (connection) await connection;
            } catch (error) {
              if (!(await retryConnection(error))) return;
            }
            if (opening.current.get(threadId) !== request) return;
            if (loadedThreadsRef.current[threadId] && !readOnlyThreads.has(threadId)) {
              if (historyHydrations.current.get(threadId) === "needs-read") {
                handleThreadResumeSnapshot(targetId, threadId, true, false);
              }
              return;
            }
            request.historyTimer = setTimeout(() => {
              loadSavedThreadHistory(targetId, threadId);
            }, pairedHost ? 600 : SAVED_HISTORY_FALLBACK_DELAY_MS);
            if (!hasProcessingThreadInWorkspace(targetId)) {
              await ensureWorkspaceRuntimeCodexArgsBestEffort(targetId, threadId, "resume");
            }
            if (opening.current.get(threadId) !== request) return;
            // Another writer may have appended messages since this tab was last visible.
            const { hasSnapshot } = await resumeThreadWithSnapshot(
              targetId, threadId, false, readOnlyThreads.has(threadId), retryConnection,
            );
            if (!hasSnapshot && opening.current.get(threadId) === request) {
              loadSavedThreadHistory(targetId, threadId);
            }
          } finally {
            clearTimeout(request.historyTimer);
            if (opening.current.get(threadId) === request) {
              opening.current.delete(threadId);
              const read = fallbackReads.current.get(threadId);
              void read?.then(() => {
                if (!opening.current.has(threadId) && fallbackReads.current.get(threadId) === read) {
                  fallbackReads.current.delete(threadId);
                }
              });
              dispatch({ type: "setThreadResumeLoading", threadId, isLoading: false });
            }
          }
        })();
      }
    },
    [
      activeWorkspaceId,
      connectOnSelect,
      machineActive,
      onDebug,
      ensureWorkspaceRuntimeCodexArgsBestEffort,
      handleThreadResumeSnapshot,
      isThreadResumePending,
      loadSavedThreadHistory,
      readOnlyThreads,
      hasProcessingThreadInWorkspace,
      loadedThreadsRef,
      resumeThreadWithSnapshot,
      state.activeThreadIdByWorkspace,
    ],
  );

  const removeThread = useCallback(
    (workspaceId: string, threadId: string) => {
      closedHistoryThreads.current.add(threadId);
      fallbackReads.current.delete(threadId);
      historyHydrations.current.delete(threadId);
      olderCursors.current.delete(threadId);
      clearSavedHistory([threadId]);
      unpinThread(workspaceId, threadId);
      dispatch({ type: "removeThread", workspaceId, threadId });
      void archiveThread(workspaceId, threadId);
    },
    [archiveThread, clearSavedHistory, unpinThread],
  );

  const activeWriterElsewhere = Boolean(activeThreadId && readOnlyThreads.has(activeThreadId));
  const invalidateThreadConnections = useCallback(() => {
    for (const threadId of Object.keys(loadedThreadsRef.current)) {
      loadedThreadsRef.current[threadId] = false;
      replaceOnResumeRef.current[threadId] = true;
    }
  }, []);
  const activeThreadWritable = Boolean(
    activeThreadId && loadedThreadsRef.current[activeThreadId] && !activeWriterElsewhere,
  );
  const savedItems = activeThreadId && !activeThreadWritable
    ? savedHistoryByThread[activeThreadId]
    : undefined;
  const preparedSavedItems = useMemo(
    () => savedItems ? prepareThreadItems(savedItems, { maxItemsPerThread }) : undefined,
    [maxItemsPerThread, savedItems],
  );

  return {
    activeThreadId,
    setActiveThreadId,
    releaseThreadForWorkspace,
    invalidateThreadConnections,
    restoreThreadAfterReconnect,
    activeWriterElsewhere,
    activeThreadWritable,
    activeThreadOpening: Boolean(activeThreadId && state.threadResumeLoadingById[activeThreadId]),
    hasLocalThreadSnapshot,
    hasOlderMessages: Boolean(activeThreadId && !state.threadResumeLoadingById[activeThreadId] &&
      olderCursors.current.has(activeThreadId) &&
      (maxItemsPerThread === null || (activeItems.length || preparedSavedItems?.length || 0) < maxItemsPerThread)),
    onLoadOlderMessages,
    activeItems: activeItems.length === 0 && preparedSavedItems ? preparedSavedItems : activeItems,
    approvals: state.approvals,
    userInputRequests: state.userInputRequests,
    threadsByWorkspace: state.threadsByWorkspace,
    threadParentById: state.threadParentById,
    isSubagentThread,
    isThreadHidden,
    threadStatusById: state.threadStatusById,
    threadResumeLoadingById: state.threadResumeLoadingById,
    threadListLoadingByWorkspace: state.threadListLoadingByWorkspace,
    threadListPagingByWorkspace: state.threadListPagingByWorkspace,
    threadListCursorByWorkspace: state.threadListCursorByWorkspace,
    activeTurnIdByThread: state.activeTurnIdByThread,
    turnDiffByThread: state.turnDiffByThread,
    tokenUsageByThread: state.tokenUsageByThread,
    rateLimitsByWorkspace: state.rateLimitsByWorkspace,
    accountByWorkspace: state.accountByWorkspace,
    planByThread: state.planByThread,
    lastAgentMessageByThread: state.lastAgentMessageByThread,
    pinnedThreadsVersion,
    refreshAccountRateLimits,
    refreshAccountInfo,
    interruptTurn,
    removeThread,
    pinThread,
    unpinThread,
    isThreadPinned,
    getPinTimestamp,
    renameThread,
    startThread,
    startThreadForWorkspace,
    forkThreadForWorkspace,
    listThreadsForWorkspaces,
    listThreadsForWorkspace,
    refreshThread,
    resetWorkspaceThreads,
    loadOlderThreadsForWorkspace,
    sendUserMessage,
    sendUserMessageToThread,
    startFork,
    startReview,
    startUncommittedReview,
    startResume,
    startCompact,
    startApps,
    startMcp,
    startFast,
    startStatus,
    reviewPrompt,
    openReviewPrompt,
    closeReviewPrompt,
    showPresetStep,
    choosePreset,
    highlightedPresetIndex,
    setHighlightedPresetIndex,
    highlightedBranchIndex,
    setHighlightedBranchIndex,
    highlightedCommitIndex,
    setHighlightedCommitIndex,
    handleReviewPromptKeyDown,
    confirmBranch,
    selectBranch,
    selectBranchAtIndex,
    selectCommit,
    selectCommitAtIndex,
    confirmCommit,
    updateCustomInstructions,
    confirmCustom,
    handleApprovalDecision,
    handleApprovalRemember,
    handleUserInputSubmit,
  };
}
