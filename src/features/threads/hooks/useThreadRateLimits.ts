import { useAccountRead } from "./useAccountRead";
import { useCallback, useEffect, useRef } from "react";
import type { DebugEntry, RateLimitSnapshot } from "@/types";
import { getAccountRateLimits } from "@services/tauri";
import { normalizeRateLimits } from "@threads/utils/threadNormalize";
import type { ThreadAction } from "./useThreadsReducer";

type UseThreadRateLimitsOptions = {
  activeWorkspaceId: string | null;
  activeWorkspaceConnected?: boolean;
  getCurrentRateLimits?: (workspaceId: string) => RateLimitSnapshot | null;
  dispatch: React.Dispatch<ThreadAction>;
  onDebug?: (entry: DebugEntry) => void;
};

export function useThreadRateLimits({
  activeWorkspaceId,
  activeWorkspaceConnected,
  getCurrentRateLimits,
  dispatch,
  onDebug,
}: UseThreadRateLimitsOptions) {
  const getCurrentRateLimitsRef = useRef(getCurrentRateLimits);
  useEffect(() => {
    getCurrentRateLimitsRef.current = getCurrentRateLimits;
  }, [getCurrentRateLimits]);

  const runRead = useAccountRead();
  const refreshAccountRateLimits = useCallback(
    async (workspaceId?: string, replace = false) => {
      const targetId = workspaceId ?? activeWorkspaceId;
      if (!targetId) {
        return;
      }
      return runRead(targetId, replace, async (current) => {
        onDebug?.({
          id: `${Date.now()}-client-account-rate-limits`,
          timestamp: Date.now(),
          source: "client",
          label: "account/rateLimits/read",
          payload: { workspaceId: targetId },
        });
        try {
          const response = await getAccountRateLimits(targetId);
          if (!current()) return;
          onDebug?.({
            id: `${Date.now()}-server-account-rate-limits`,
            timestamp: Date.now(),
            source: "server",
            label: "account/rateLimits/read response",
            payload: response,
          });
          const rateLimits =
            (response?.result?.rateLimits as Record<string, unknown> | undefined) ??
            (response?.result?.rate_limits as Record<string, unknown> | undefined) ??
            (response?.rateLimits as Record<string, unknown> | undefined) ??
            (response?.rate_limits as Record<string, unknown> | undefined);
          if (rateLimits) {
            const previousRateLimits =
              getCurrentRateLimitsRef.current?.(targetId) ?? null;
            dispatch({
              type: "setRateLimits",
              workspaceId: targetId,
              rateLimits: normalizeRateLimits(rateLimits, previousRateLimits),
            });
          }
        } catch (error) {
          if (!current()) return;
          onDebug?.({
            id: `${Date.now()}-client-account-rate-limits-error`,
            timestamp: Date.now(),
            source: "error",
            label: "account/rateLimits/read error",
            payload: error instanceof Error ? error.message : String(error),
          });
        }
      });
    },
    [activeWorkspaceId, dispatch, onDebug, runRead],
  );

  useEffect(() => {
    if (activeWorkspaceConnected && activeWorkspaceId) {
      void refreshAccountRateLimits(activeWorkspaceId);
    }
  }, [activeWorkspaceConnected, activeWorkspaceId, refreshAccountRateLimits]);

  return { refreshAccountRateLimits };
}
