import { useCallback, useState } from "react";
import type {
  AppMention,
  ComposerSendIntent,
  FollowUpMessageBehavior,
  QueuedMessage,
  SendMessageResult,
  WorkspaceInfo,
} from "../../../types";
import type { AppMentionBinding } from "../../apps/utils/appMentions";
import { useTabDrafts } from "../../composer/hooks/useTabDrafts";
import { useComposerImages } from "../../composer/hooks/useComposerImages";
import { useQueuedSend } from "../../threads/hooks/useQueuedSend";

export function useComposerController({
  activeDraftId,
  activeThreadId,
  activeTurnId,
  activeWorkspaceId,
  activeWorkspace,
  isProcessing,
  isReviewing,
  queueFlushPaused = false,
  steerEnabled,
  followUpMessageBehavior,
  appsEnabled,
  connectWorkspace,
  startDraftThread,
  startThreadForWorkspace,
  sendUserMessage,
  sendUserMessageToThread,
  startFork,
  startReview,
  startResume,
  startCompact,
  startApps,
  startMcp,
  startFast,
  startStatus,
}: {
  activeDraftId: string | null;
  activeThreadId: string | null;
  activeTurnId: string | null;
  activeWorkspaceId: string | null;
  activeWorkspace: WorkspaceInfo | null;
  isProcessing: boolean;
  isReviewing: boolean;
  queueFlushPaused?: boolean;
  steerEnabled: boolean;
  followUpMessageBehavior: FollowUpMessageBehavior;
  appsEnabled: boolean;
  connectWorkspace: (workspace: WorkspaceInfo) => Promise<void>;
  startDraftThread?: () => Promise<string | null>;
  startThreadForWorkspace: (
    workspaceId: string,
    options?: { activate?: boolean },
  ) => Promise<string | null>;
  sendUserMessage: (
    text: string,
    images?: string[],
    appMentions?: AppMention[],
    options?: { sendIntent?: ComposerSendIntent; startDraftThread?: () => Promise<string | null> },
  ) => Promise<{ status: "sent" | "blocked" | "steer_failed" }>;
  sendUserMessageToThread: (
    workspace: WorkspaceInfo,
    threadId: string,
    text: string,
    images?: string[],
  ) => Promise<void | SendMessageResult>;
  startFork: (text: string) => Promise<void>;
  startReview: (text: string) => Promise<void>;
  startResume: (text: string) => Promise<void>;
  startCompact: (text: string) => Promise<void>;
  startApps: (text: string) => Promise<void>;
  startMcp: (text: string) => Promise<void>;
  startFast: (text: string) => Promise<void>;
  startStatus: (text: string) => Promise<void>;
}) {
  const draftKey = activeThreadId ?? (activeDraftId ? `draft:${activeDraftId}` : null);
  const [composerDraftsByThread, setComposerDraftsByThread, persistDraftText] = useTabDrafts(
    "codexmonitor.tabText",
    (value): value is string => typeof value === "string",
    draftKey,
  );
  const [mentions, setMentions, persistDraftMentions] = useTabDrafts(
    "codexmonitor.tabMentions",
    (value): value is AppMentionBinding[] =>
      Array.isArray(value) && value.every((item) =>
        typeof item?.slug === "string" &&
        typeof item.mention?.name === "string" &&
        typeof item.mention?.path === "string",
      ),
  );
  const [prefillDraft, setPrefillDraft] = useState<QueuedMessage | null>(null);
  const [composerInsert, setComposerInsert] = useState<QueuedMessage | null>(
    null,
  );

  const {
    imagesByThread,
    persistDraftImages,
    activeImages,
    attachImages,
    pickImages,
    removeImage,
    clearActiveImages,
    setImagesForThread,
    removeImagesForThread,
  } = useComposerImages({ activeThreadId, activeDraftId, activeWorkspaceId });

  const {
    queuedByThread,
    activeQueue,
    handleSend,
    queueMessage,
    removeQueuedMessage,
  } = useQueuedSend({
    activeThreadId,
    activeTurnId,
    isProcessing,
    isReviewing,
    queueFlushPaused,
    steerEnabled,
    followUpMessageBehavior,
    appsEnabled,
    activeWorkspace,
    connectWorkspace,
    startDraftThread,
    startThreadForWorkspace,
    sendUserMessage,
    sendUserMessageToThread,
    startFork,
    startReview,
    startResume,
    startCompact,
    startApps,
    startMcp,
    startFast,
    startStatus,
    clearActiveImages,
  });

  const setBindings = useCallback((bindings: AppMentionBinding[]) => {
    if (draftKey) {
      setMentions((previous) => ({ ...previous, [draftKey]: bindings }));
    }
  }, [draftKey, setMentions]);
  const tabMentions = activeDraftId && draftKey
    ? { bindings: mentions[draftKey] ?? [], setBindings }
    : undefined;
  const activeDraft = draftKey ? composerDraftsByThread[draftKey] ?? "" : "";
  const getTabDraftText = (id: string) => composerDraftsByThread[`draft:${id}`] ?? "";

  const handleDraftChange = useCallback(
    (next: string, insert = false) => {
      if (draftKey) {
        // Only new tabs display the live draft as their title.
        setComposerDraftsByThread(
          (prev) => ({ ...prev, [draftKey]: next }),
          { notify: insert || Boolean(activeDraftId), immediate: insert || next === "" },
        );
      }
    },
    [activeDraftId, draftKey, setComposerDraftsByThread],
  );

  const [draftInsertRevision, setDraftInsertRevision] = useState(0);
  const handleDraftInsert = useCallback(
    (next: string) => {
      handleDraftChange(next, true);
      // The live editor can differ even when the inserted result matches the last prop.
      setDraftInsertRevision((value) => value + 1);
    },
    [handleDraftChange],
  );

  const handleSendPrompt = useCallback(
    (text: string, appMentions?: AppMention[]) => {
      if (!text.trim()) {
        return;
      }
      void handleSend(text, [], appMentions);
    },
    [handleSend],
  );

  const handleEditQueued = useCallback(
    (item: QueuedMessage) => {
      if (!activeThreadId) {
        return;
      }
      removeQueuedMessage(activeThreadId, item.id);
      setImagesForThread(activeThreadId, item.images ?? []);
      setPrefillDraft(item);
    },
    [activeThreadId, removeQueuedMessage, setImagesForThread],
  );

  const handleDeleteQueued = useCallback(
    (id: string) => {
      if (!activeThreadId) {
        return;
      }
      removeQueuedMessage(activeThreadId, id);
    },
    [activeThreadId, removeQueuedMessage],
  );

  const clearDraftForThread = useCallback((threadId: string) => {
    setComposerDraftsByThread((prev) => {
      if (!(threadId in prev)) {
        return prev;
      }
      const { [threadId]: _, ...rest } = prev;
      return rest;
    }, { immediate: true });
  }, [setComposerDraftsByThread]);

  const clearTabDraft = useCallback((id: string) => {
    clearDraftForThread(`draft:${id}`);
    removeImagesForThread(`draft:${id}`);
    setMentions((previous) => {
      const { [`draft:${id}`]: _, ...rest } = previous;
      return rest;
    });
  }, [clearDraftForThread, removeImagesForThread, setMentions]);

  return {
    activeDraftId,
    tabMentions,
    getTabDraftText,
    draftTexts: composerDraftsByThread,
    draftImages: imagesByThread,
    saveDraftsForRestart: () => persistDraftText() && persistDraftImages() && persistDraftMentions(),
    hasQueuedMessages: Object.values(queuedByThread).some((messages) => messages.length > 0),
    clearTabDraft,
    activeImages,
    attachImages,
    pickImages,
    removeImage,
    clearActiveImages,
    setImagesForThread,
    removeImagesForThread,
    activeQueue,
    handleSend,
    queueMessage,
    removeQueuedMessage,
    prefillDraft,
    setPrefillDraft,
    composerInsert,
    setComposerInsert,
    activeDraft,
    handleDraftChange,
    handleDraftInsert,
    draftInsertRevision,
    handleSendPrompt,
    handleEditQueued,
    handleDeleteQueued,
    clearDraftForThread,
  };
}
