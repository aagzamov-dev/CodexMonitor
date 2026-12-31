import { useVirtualizer } from "@tanstack/react-virtual";
import { memo, useCallback, useLayoutEffect, useMemo } from "react";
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
import { formatCount, parseReasoning } from "../utils/messageRenderUtils";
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
import { useMessagesViewState } from "./useMessagesViewState";

const ESTIMATED_ROW_HEIGHT = 120;
const ROW_GAP = 14;

type MessagesProps = {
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
    updateAutoScroll,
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

  const windowed = groupedItems.length > 32;
  const getRowKey = useCallback((index: number) => {
    const entry = groupedItems[index];
    return entry.kind === "toolGroup" ? `group:${entry.group.id}` : entry.item.id;
  }, [groupedItems]);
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
    !autoScrollRef.current && row.end <= (instance.scrollOffset ?? 0);
  const totalHeight = windowed ? history.getTotalSize() : 0;
  useLayoutEffect(() => {
    // A measured Markdown row can be taller than its estimate.
    if (windowed && autoScrollRef.current) requestAutoScroll();
  }, [autoScrollRef, requestAutoScroll, totalHeight, windowed]);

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
    <div
      className="messages messages-full"
      ref={containerRef}
      onScroll={updateAutoScroll}
    >
      <DownloadChat.Provider value={downloadChat}>
      <div className="messages-inner">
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
        )) : groupedItems.map(renderEntry)}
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
  );
});
