import { useRestartSnapshot } from "../../update/hooks/useRestartSnapshot";
import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import ArrowDown from "lucide-react/dist/esm/icons/arrow-down";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down";
import ChevronUp from "lucide-react/dist/esm/icons/chevron-up";
import Terminal from "lucide-react/dist/esm/icons/terminal";
import type {
  ConversationItem,
  OpenAppTarget,
  RequestUserInputRequest,
  RequestUserInputResponse,
} from "../../../types";
import { PlanReadyFollowupMessage } from "../../app/components/PlanReadyFollowupMessage";
import { RequestUserInputMessage } from "../../app/components/RequestUserInputMessage";
import { DownloadChat } from "../hooks/useRemoteDownload";
import { useFileLinkOpener } from "../hooks/useFileLinkOpener";
import { SCROLL_THRESHOLD_PX, formatCount, parseReasoning } from "../utils/messageRenderUtils";
import {
  DiffRow,
  ExploreRow,
  MessageRow,
  ReasoningRow,
  ReviewRow,
  ToolRow,
  UserInputRow,
  WorkingIndicator,
} from "./MessageRows";
import { SIDEBAR_WILL_TOGGLE_EVENT } from "../../layout/hooks/useSidebarToggles";
import { useMessagesViewState } from "./useMessagesViewState";

const ESTIMATED_ROW_HEIGHT = 120;
const ROW_GAP = 14;

// Keep the same line visible even when a single reply spans several screens.
function readingAnchor(panel: HTMLElement) {
  const content = panel.querySelector<HTMLElement>(".messages-inner");
  if (!content) return null;
  const bounds = panel.getBoundingClientRect();
  const column = content.getBoundingClientRect();
  const y = bounds.top + (parseFloat(getComputedStyle(content).marginTop) || 0) + 20;
  const range = document.caretRangeFromPoint?.(column.left + column.width / 3, y);
  if (range && content.contains(range.startContainer) && range.startContainer.nodeType === Node.TEXT_NODE) {
    const rect = range.getBoundingClientRect();
    if (rect.height) return { target: range, node: range.startContainer, top: rect.top };
  }
  // Gaps, images and tool cards may have no text caret.
  for (const row of content.children) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom >= y) return { target: row, node: row, top: rect.top };
  }
  return null;
}

function readScrollPositions(data: unknown) {
  const entries = new Map<string, { top: number; rowKey: string; inset: number; rowTop: number }>();
  if (Array.isArray(data)) {
    for (const entry of data) {
      if (!Array.isArray(entry)) continue;
      const [key, value] = entry;
      if (typeof key === "string" && typeof value?.rowKey === "string" &&
          [value.top, value.inset, value.rowTop].every(Number.isFinite)) entries.set(key, value);
    }
  }
  return entries;
}

type MessagesProps = {
  hasOlderMessages?: boolean;
  onLoadOlderMessages?: () => void;
  items: ConversationItem[];
  threadId: string | null;
  chatTitle?: string | null;
  workspaceId?: string | null;
  isThinking: boolean;
  isLoadingMessages?: boolean;
  processingStartedAt?: number | null;
  lastDurationMs?: number | null;
  showPollingFetchStatus?: boolean;
  pollingIntervalMs?: number;
  workspacePath?: string | null;
  openTargets: OpenAppTarget[];
  selectedOpenAppId: string;
  codeBlockCopyUseModifier?: boolean;
  showMessageFilePath?: boolean;
  userInputRequests?: RequestUserInputRequest[];
  onUserInputSubmit?: (
    request: RequestUserInputRequest,
    response: RequestUserInputResponse,
  ) => void;
  onPlanAccept?: () => void;
  onPlanSubmitChanges?: (changes: string) => void;
  onOpenThreadLink?: (threadId: string, workspaceId?: string | null) => void;
  onQuoteMessage?: (text: string) => void;
  onForkChat?: () => void;
};

export const Messages = memo(function Messages({
  items,
  threadId,
  hasOlderMessages,
  onLoadOlderMessages,
  chatTitle = null,
  workspaceId = null,
  isThinking,
  isLoadingMessages = false,
  processingStartedAt = null,
  lastDurationMs = null,
  showPollingFetchStatus = false,
  pollingIntervalMs = 12000,
  workspacePath = null,
  openTargets,
  selectedOpenAppId,
  codeBlockCopyUseModifier = false,
  showMessageFilePath = true,
  userInputRequests = [],
  onUserInputSubmit,
  onPlanAccept,
  onPlanSubmitChanges,
  onOpenThreadLink,
  onQuoteMessage,
  onForkChat,
}: MessagesProps) {
  const downloadChat = useMemo(() => ({ chatTitle, threadId }), [chatTitle, threadId]);
  const activeUserInputRequestId =
    threadId && userInputRequests.length
      ? (userInputRequests.find(
          (request) =>
            request.params.thread_id === threadId &&
            (!workspaceId || request.workspace_id === workspaceId),
        )?.request_id ?? null)
      : null;
  const { openFileLink, showFileLinkMenu } = useFileLinkOpener(
    workspacePath,
    openTargets,
    selectedOpenAppId,
  );
  const handleOpenThreadLink = useCallback(
    (threadId: string) => {
      onOpenThreadLink?.(threadId, workspaceId ?? null);
    },
    [onOpenThreadLink, workspaceId],
  );

  const hasActiveUserInputRequest = activeUserInputRequestId !== null;
  const hasVisibleUserInputRequest = hasActiveUserInputRequest && Boolean(onUserInputSubmit);
  const userInputNode =
    hasActiveUserInputRequest && onUserInputSubmit ? (
      <RequestUserInputMessage
        requests={userInputRequests}
        activeThreadId={threadId}
        activeWorkspaceId={workspaceId}
        onSubmit={onUserInputSubmit}
      />
    ) : null;
  const {
    autoScrollRef,
    bottomRef,
    containerRef,
    scrollKey,
    requestAutoScroll,
    expandedItems,
    toggleExpanded,
    toolGroupOverrides,
    setToolGroupExpanded,
    copiedMessageId,
    handleCopyMessage,
    handleQuoteMessage,
    reasoningMetaById,
    latestReasoningLabel,
    groupedItems,
    planFollowup,
    dismissPlanFollowup,
  } = useMessagesViewState({
    items,
    threadId,
    isThinking,
    activeUserInputRequestId,
    hasVisibleUserInputRequest,
    onPlanAccept,
    onPlanSubmitChanges,
    onQuoteMessage,
  });

  const chatKey = JSON.stringify([workspaceId, threadId]);
  const resizingSidebar = useRef(false);
  useLayoutEffect(() => {
    const panel = containerRef.current;
    if (!panel) return;
    let frame = 0;
    const cancel = () => {
      cancelAnimationFrame(frame);
      resizingSidebar.current = false;
    };
    const capture = () => {
      cancel();
      const following = autoScrollRef.current;
      const anchor = following ? null : readingAnchor(panel);
      resizingSidebar.current = true;
      const restore = () => {
        if (following) {
          panel.scrollTop = panel.scrollHeight;
        } else if (anchor && panel.contains(anchor.node)) {
          panel.scrollTop += anchor.target.getBoundingClientRect().top - anchor.top;
        }
      };
      frame = requestAnimationFrame(() => {
        restore();
        // Virtual rows report their new heights after the first layout.
        frame = requestAnimationFrame(() => {
          restore();
          resizingSidebar.current = false;
        });
      });
    };
    window.addEventListener(SIDEBAR_WILL_TOGGLE_EVENT, capture);
    panel.addEventListener("wheel", cancel, { passive: true });
    return () => {
      cancel();
      window.removeEventListener(SIDEBAR_WILL_TOGGLE_EVENT, capture);
      panel.removeEventListener("wheel", cancel);
    };
  }, [autoScrollRef, chatKey, containerRef]);

  const windowed = groupedItems.length > 32;
  const getRowKey = useCallback((index: number) => {
    const entry = groupedItems[index];
    return entry.kind === "toolGroup" ? `group:${entry.group.id}` : entry.item.id;
  }, [groupedItems]);
  const restoredPositions: ReturnType<typeof readScrollPositions> = useRestartSnapshot("scroll", readScrollPositions, () => [...positions.current]);
  const positions = useRef(restoredPositions);
  const [restoring] = useState(() => new Set(restoredPositions.keys()));
  const pendingAnchorPage = useRef<string | null>(null);
  const stopRestoring = () => {
    restoring.delete(chatKey);
    pendingAnchorPage.current = null;
  };
  const previousChat = useRef<string | null>(null);
  const previousFirst = useRef<string | undefined>(undefined);
  const requestedOlder = useRef(false);
  const [showJump, setShowJump] = useState(false);
  const history = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    enabled: windowed,
    count: groupedItems.length,
    getScrollElement: () => containerRef.current,
    getItemKey: getRowKey,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    initialOffset: () => autoScrollRef.current
      ? groupedItems.length * (ESTIMATED_ROW_HEIGHT + ROW_GAP)
      : containerRef.current?.scrollTop ?? 0,
    initialRect: { width: 900, height: 800 },
    gap: ROW_GAP,
    overscan: 8,
  });
  // A streaming reply may span the viewport. Only compensate for rows above it.
  history.shouldAdjustScrollPositionOnItemSizeChange = (row, _delta, instance) =>
    !resizingSidebar.current && !autoScrollRef.current && row.end <= (instance.scrollOffset ?? 0);
  const totalHeight = windowed ? history.getTotalSize() : 0;
  const firstKey = groupedItems.length ? getRowKey(0) : undefined;

  const jumpToBottom = () => {
    stopRestoring();
    autoScrollRef.current = true;
    positions.current.delete(chatKey);
    setShowJump(false);
    requestAutoScroll();
  };

  const updateAutoScroll = () => {
    const panel = containerRef.current;
    if (!panel || !firstKey || restoring.has(chatKey)) return;
    const top = panel.scrollTop;
    const movedUp = top < (positions.current.get(chatKey)?.top ?? panel.scrollHeight);
    const following = panel.scrollHeight - top - panel.clientHeight <= 4;
    autoScrollRef.current = following;
    setShowJump(!following);
    if (following) {
      positions.current.delete(chatKey);
    } else {
      const row = windowed ? history.getVirtualItemForOffset(top) : undefined;
      positions.current.set(chatKey, {
        top,
        rowTop: windowed ? 0 : panel.querySelector<HTMLElement>("[data-history-row]")?.offsetTop ?? 0,
        rowKey: row ? String(row.key) : firstKey,
        inset: top - (row?.start ?? 0),
      });
    }
    if (top > SCROLL_THRESHOLD_PX) {
      requestedOlder.current = false;
    } else if (
      !resizingSidebar.current && movedUp && !following && hasOlderMessages && onLoadOlderMessages && !requestedOlder.current
    ) {
      requestedOlder.current = true;
      onLoadOlderMessages();
    }
  };

  useLayoutEffect(() => {
    const panel = containerRef.current;
    if (!panel) return;
    const switched = previousChat.current !== chatKey;
    const prepended = previousFirst.current !== firstKey;
    if (switched) {
      requestedOlder.current = false;
      pendingAnchorPage.current = null;
    }
    if (switched || prepended || restoring.has(chatKey)) {
      previousChat.current = chatKey;
      previousFirst.current = firstKey;
      const saved = positions.current.get(chatKey);
      autoScrollRef.current = !saved;
      setShowJump(Boolean(saved && firstKey));
      if (saved && firstKey) {
        // Recompute the offset from the same row after a prepend or a virtual cache reset.
        const index = groupedItems.findIndex((_, i) => getRowKey(i) === saved.rowKey);
        if (restoring.has(chatKey)) {
          // The paired host initially returns only the latest turns.
          if (index < 0 && (isLoadingMessages || (hasOlderMessages && onLoadOlderMessages))) {
            if (!isLoadingMessages && pendingAnchorPage.current !== firstKey) {
              pendingAnchorPage.current = firstKey;
              onLoadOlderMessages?.();
            }
            return;
          }
          restoring.delete(chatKey);
          pendingAnchorPage.current = null;
        }
        const row = windowed ? history.measurementsCache[index] : undefined;
        if (row) {
          panel.scrollTop = row.start + saved.inset;
        } else if (!switched && index > 0) {
          const anchor = panel.querySelector<HTMLElement>(`[data-history-row="${index}"]`);
          panel.scrollTop = saved.top + (anchor?.offsetTop ?? saved.rowTop) - saved.rowTop;
        } else {
          panel.scrollTop = saved.top;
        }
        saved.top = panel.scrollTop;
        if (!windowed) saved.rowTop = panel.querySelector<HTMLElement>(`[data-history-row="${index}"]`)?.offsetTop ?? 0;
      }
    }
    requestAutoScroll();
  }, [
    autoScrollRef, chatKey, containerRef, firstKey, getRowKey, groupedItems, history,
    isThinking, requestAutoScroll, scrollKey, totalHeight, windowed,
    restoring, isLoadingMessages, hasOlderMessages, onLoadOlderMessages,
  ]);

  useLayoutEffect(() => {
    const content = containerRef.current?.querySelector(".messages-inner");
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(requestAutoScroll);
    observer.observe(content);
    return () => observer.disconnect();
  }, [containerRef, requestAutoScroll]);

  const planFollowupNode =
    planFollowup.shouldShow && onPlanAccept && onPlanSubmitChanges ? (
      <PlanReadyFollowupMessage
        onAccept={() => {
          dismissPlanFollowup();
          onPlanAccept();
        }}
        onSubmitChanges={(changes) => {
          dismissPlanFollowup();
          onPlanSubmitChanges(changes);
        }}
      />
    ) : null;

  const renderItem = (item: ConversationItem) => {
    if (item.kind === "message") {
      const isCopied = copiedMessageId === item.id;
      return (
        <MessageRow
          key={item.id}
          item={item}
          isCopied={isCopied}
          onCopy={handleCopyMessage}
          onQuote={onQuoteMessage ? handleQuoteMessage : undefined}
          onForkChat={onForkChat}
          codeBlockCopyUseModifier={codeBlockCopyUseModifier}
          showMessageFilePath={showMessageFilePath}
          workspacePath={workspacePath}
          onOpenFileLink={openFileLink}
          onOpenFileLinkMenu={showFileLinkMenu}
          onOpenThreadLink={handleOpenThreadLink}
        />
      );
    }
    if (item.kind === "reasoning") {
      const isExpanded = expandedItems.has(item.id);
      const parsed = reasoningMetaById.get(item.id) ?? parseReasoning(item);
      return (
        <ReasoningRow
          key={item.id}
          item={item}
          parsed={parsed}
          isExpanded={isExpanded}
          onToggle={toggleExpanded}
          showMessageFilePath={showMessageFilePath}
          workspacePath={workspacePath}
          onOpenFileLink={openFileLink}
          onOpenFileLinkMenu={showFileLinkMenu}
          onOpenThreadLink={handleOpenThreadLink}
        />
      );
    }
    if (item.kind === "review") {
      return (
        <ReviewRow
          key={item.id}
          item={item}
          showMessageFilePath={showMessageFilePath}
          workspacePath={workspacePath}
          onOpenFileLink={openFileLink}
          onOpenFileLinkMenu={showFileLinkMenu}
          onOpenThreadLink={handleOpenThreadLink}
        />
      );
    }
    if (item.kind === "userInput") {
      const isExpanded = expandedItems.has(item.id);
      return (
        <UserInputRow
          key={item.id}
          item={item}
          isExpanded={isExpanded}
          onToggle={toggleExpanded}
        />
      );
    }
    if (item.kind === "diff") {
      return <DiffRow key={item.id} item={item} />;
    }
    if (item.kind === "tool") {
      const isExpanded = expandedItems.has(item.id);
      return (
        <ToolRow
          key={item.id}
          item={item}
          isExpanded={isExpanded}
          onToggle={toggleExpanded}
          showMessageFilePath={showMessageFilePath}
          workspacePath={workspacePath}
          onOpenFileLink={openFileLink}
          onOpenFileLinkMenu={showFileLinkMenu}
          onOpenThreadLink={handleOpenThreadLink}
          onRequestAutoScroll={requestAutoScroll}
        />
      );
    }
    if (item.kind === "explore") {
      return <ExploreRow key={item.id} item={item} />;
    }
    return null;
  };

  const renderEntry = (entry: (typeof groupedItems)[number]) => {
    if (entry.kind === "toolGroup") {
      const { group } = entry;
      const groupKey = `${threadId ?? ""}:${group.id}`;
      const showByDefault = group.items.some(
        (item) => item.kind === "userInput" || (item.kind === "tool" && item.toolType === "plan"),
      );
      const isExpanded = toolGroupOverrides.get(groupKey) ?? showByDefault;
      const summaryParts = [
        formatCount(group.toolCount, "tool call", "tool calls"),
      ];
      if (group.messageCount > 0) {
        summaryParts.push(formatCount(group.messageCount, "message", "messages"));
      }
      const summaryText = summaryParts.join(", ");
      const groupBodyId = `tool-group-${group.id}`;
      const ChevronIcon = isExpanded ? ChevronUp : ChevronDown;
      return (
        <div
          key={`tool-group-${group.id}`}
          className={`tool-group ${isExpanded ? "" : "tool-group-collapsed"}`}
        >
          <div className="tool-group-header">
            <button
              type="button"
              className="tool-group-toggle"
              onClick={() => setToolGroupExpanded(groupKey, !isExpanded)}
              aria-expanded={isExpanded}
              aria-controls={groupBodyId}
              aria-label={isExpanded ? "Collapse tool calls" : "Expand tool calls"}
            >
              <Terminal size={14} aria-hidden />
              <span className="tool-group-summary">{summaryText}</span>
              <span className="tool-group-chevron" aria-hidden>
                <ChevronIcon size={14} />
              </span>
            </button>
          </div>
          {isExpanded && (
            <div className="tool-group-body" id={groupBodyId}>
              {group.items.map(renderItem)}
            </div>
          )}
        </div>
      );
    }
    return renderItem(entry.item);
  };

  return (
    <>
    <div
      className="messages messages-full"
      ref={containerRef}
      onWheel={stopRestoring}
      onPointerDown={stopRestoring}
      onKeyDown={stopRestoring}
      onScroll={updateAutoScroll}
    >
      <DownloadChat.Provider value={downloadChat}>
      <div className="messages-inner">
        {hasOlderMessages && onLoadOlderMessages && (
          <button className="messages-earlier" type="button" onClick={onLoadOlderMessages}>
            Load earlier messages
          </button>
        )}
        {windowed ? history.getVirtualItems().map((row, index, rows) => (
          <div
            key={row.key}
            data-index={row.index}
            ref={history.measureElement}
            style={{
              marginTop: index === 0 ? row.start : 0,
              marginBottom: index === rows.length - 1 ? totalHeight - row.end : 0,
            }}
          >
            {renderEntry(groupedItems[row.index])}
          </div>
        )) : groupedItems.map((entry, index) => (
          <div key={getRowKey(index)} data-history-row={index}>{renderEntry(entry)}</div>
        ))}
        {planFollowupNode}
        {userInputNode}
        <WorkingIndicator
          isThinking={isThinking}
          processingStartedAt={processingStartedAt}
          lastDurationMs={lastDurationMs}
          hasItems={items.length > 0}
          reasoningLabel={latestReasoningLabel}
          showPollingFetchStatus={showPollingFetchStatus}
          pollingIntervalMs={pollingIntervalMs}
        />
        {!items.length && !userInputNode && !isThinking && !isLoadingMessages && (
          <div className="empty messages-empty">
            {threadId ? "Send a prompt to the agent." : "Send a prompt to start a new agent."}
          </div>
        )}
        {!items.length && !userInputNode && !isThinking && isLoadingMessages && (
          <div className="empty messages-empty">
            <div className="messages-loading-indicator" role="status" aria-live="polite">
              <span className="working-spinner" aria-hidden />
              <span className="messages-loading-label">Loading…</span>
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>
      </DownloadChat.Provider>
    </div>
    {showJump && (
      <button className="messages-jump" type="button" aria-label="Scroll to bottom"
        onClick={jumpToBottom}>
        <ArrowDown size={16} aria-hidden />
        {isThinking && (
          <span className="messages-jump-dots" aria-hidden><i /><i /><i /></span>
        )}
      </button>
    )}
    </>
  );
});
