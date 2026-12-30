import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkspaceInfo } from "../../../types";

const STARTING_DRAFT_CLEAR_MS = 1500;
const STARTING_DRAFT_FALLBACK_MS = 4000;

type DraftSelection = { workspaceId: string; draftId: string };
type StartingDraft = { workspaceId: string; draftId: string | null };

type UseNewAgentDraftOptions = {
  activeWorkspace: WorkspaceInfo | null;
  activeWorkspaceId: string | null;
  activeThreadId: string | null;
};

export function useNewAgentDraft({
  activeWorkspace,
  activeWorkspaceId,
  activeThreadId,
}: UseNewAgentDraftOptions) {
  const clearStartingTimeoutRef = useRef<number | null>(null);
  const draftStartChainByWorkspaceRef = useRef<Record<string, Promise<void>>>({});
  const [selectedDraft, setSelectedDraft] = useState<DraftSelection | null>(null);
  const selectedDraftRef = useRef<DraftSelection | null>(null);
  const [pendingDrafts, setPendingDrafts] = useState<ReadonlySet<string>>(new Set());
  const [startingDraft, setStartingDraft] = useState<StartingDraft | null>(null);

  const clearStartingTimeout = useCallback(() => {
    if (clearStartingTimeoutRef.current !== null) {
      window.clearTimeout(clearStartingTimeoutRef.current);
      clearStartingTimeoutRef.current = null;
    }
  }, []);

  const clearDraftState = useCallback(() => {
    clearStartingTimeout();
    selectedDraftRef.current = null;
    setSelectedDraft(null);
    setStartingDraft(null);
  }, [clearStartingTimeout]);

  useEffect(() => () => clearStartingTimeout(), [clearStartingTimeout]);

  useEffect(() => {
    if (!activeWorkspaceId) {
      clearDraftState();
      return;
    }
    if (activeThreadId && selectedDraft?.workspaceId === activeWorkspaceId) {
      selectedDraftRef.current = null;
      setSelectedDraft(null);
      clearStartingTimeout();
      clearStartingTimeoutRef.current = window.setTimeout(() => {
        clearStartingTimeoutRef.current = null;
        setStartingDraft((current) =>
          current?.workspaceId === activeWorkspaceId ? null : current,
        );
      }, STARTING_DRAFT_CLEAR_MS);
    }
  }, [
    activeThreadId,
    activeWorkspaceId,
    clearDraftState,
    clearStartingTimeout,
    selectedDraft,
  ]);

  const activeDraftId = !activeThreadId && selectedDraft && selectedDraft.workspaceId === activeWorkspaceId
    ? selectedDraft.draftId
    : null;

  const startNewAgentDraft = useCallback((workspaceId: string, draftId: string = crypto.randomUUID()) => {
    clearStartingTimeout();
    const draft = { workspaceId, draftId };
    selectedDraftRef.current = draft;
    setSelectedDraft(draft);
    setStartingDraft(null);
  }, [clearStartingTimeout]);

  const isDraftSelected = useCallback(
    (draftId: string) => selectedDraftRef.current?.draftId === draftId,
    [],
  );

  const clearDraftStateIfDifferentWorkspace = useCallback(
    (workspaceId: string) => {
      if (workspaceId !== selectedDraftRef.current?.workspaceId) {
        clearDraftState();
      }
    },
    [clearDraftState],
  );

  const runWithDraftStart = useCallback(
    async (runner: () => Promise<void>) => {
      const shouldMarkStarting = Boolean(activeWorkspace && !activeThreadId);
      const draftWorkspaceId = activeWorkspace?.id ?? null;
      if (activeDraftId && draftWorkspaceId) {
        setPendingDrafts((previous) => new Set(previous).add(activeDraftId));
        try {
          await runner();
        } finally {
          setPendingDrafts((previous) => {
            const next = new Set(previous);
            next.delete(activeDraftId);
            return next;
          });
        }
        return;
      }
      if (shouldMarkStarting && draftWorkspaceId) {
        const previous = draftStartChainByWorkspaceRef.current[draftWorkspaceId] ?? Promise.resolve();
        const current = previous
          .catch(() => {
            // Keep the chain alive even if a previous send fails.
          })
          .then(async () => {
            const starting = { workspaceId: draftWorkspaceId, draftId: activeDraftId };
            setStartingDraft(starting);
            try {
              await runner();
              clearStartingTimeout();
              clearStartingTimeoutRef.current = window.setTimeout(() => {
                clearStartingTimeoutRef.current = null;
                setStartingDraft((value) =>
                  value === starting ? null : value,
                );
              }, STARTING_DRAFT_FALLBACK_MS);
            } catch (error) {
              clearStartingTimeout();
              setStartingDraft((value) =>
                value === starting ? null : value,
              );
              throw error;
            }
          })
          .finally(() => {
            if (draftStartChainByWorkspaceRef.current[draftWorkspaceId] === current) {
              delete draftStartChainByWorkspaceRef.current[draftWorkspaceId];
            }
          });
        draftStartChainByWorkspaceRef.current[draftWorkspaceId] = current;
        await current;
        return;
      }

      await runner();
    },
    [activeDraftId, activeThreadId, activeWorkspace, clearStartingTimeout],
  );

  return {
    newAgentDraftWorkspaceId: selectedDraft?.workspaceId ?? null,
    startingDraftThreadWorkspaceId: activeDraftId
      ? pendingDrafts.has(activeDraftId) ? activeWorkspaceId : null
      : startingDraft?.workspaceId ?? null,
    pendingDrafts,
    isDraftModeForActiveWorkspace: activeDraftId !== null,
    activeDraftId,
    isDraftSelected,
    startNewAgentDraft,
    clearDraftState,
    clearDraftStateIfDifferentWorkspace,
    runWithDraftStart,
  };
}
