import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { GitLogEntry, WorkspaceInfo } from "../../../types";
import { getGitLog } from "../../../services/tauri";

type GitLogState = {
  entries: GitLogEntry[];
  total: number;
  ahead: number;
  behind: number;
  aheadEntries: GitLogEntry[];
  behindEntries: GitLogEntry[];
  upstream: string | null;
  isLoading: boolean;
  error: string | null;
};

const emptyState: GitLogState = {
  entries: [],
  total: 0,
  ahead: 0,
  behind: 0,
  aheadEntries: [],
  behindEntries: [],
  upstream: null,
  isLoading: false,
  error: null,
};

const REFRESH_INTERVAL_MS = 10000;

export function useGitLog(
  activeWorkspace: WorkspaceInfo | null,
  enabled: boolean,
) {
  const [state, setState] = useState<GitLogState>(emptyState);
  const requestIdRef = useRef(0);
  const workspaceId = activeWorkspace?.id;
  const key = JSON.stringify([workspaceId, activeWorkspace?.settings.gitRoot]);
  const activeKey = useRef(key);
  const recent = useRef(new Map<string, GitLogState>());

  const refresh = useCallback(async () => {
    if (activeKey.current !== key) {
      return;
    }
    if (!workspaceId) {
      setState(emptyState);
      return;
    }
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    setState((prev) => ({ ...prev, isLoading: true, error: null }));
    try {
      const response = await getGitLog(workspaceId);
      if (
        requestIdRef.current !== requestId ||
        activeKey.current !== key
      ) {
        return;
      }
      const loaded = { ...response, isLoading: false, error: null };
      recent.current.delete(key);
      recent.current.set(key, loaded);
      if (recent.current.size > 24) {
        const oldest = recent.current.keys().next().value;
        if (oldest !== undefined) recent.current.delete(oldest);
      }
      setState(loaded);
    } catch (error) {
      console.error("Failed to load git log", error);
      if (
        requestIdRef.current !== requestId ||
        activeKey.current !== key
      ) {
        return;
      }
      setState({
        ...(recent.current.get(key) ?? emptyState),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }, [key, workspaceId]);

  useLayoutEffect(() => {
    activeKey.current = key;
    requestIdRef.current += 1;
    setState(recent.current.get(key) ?? emptyState);
  }, [key]);

  useEffect(() => {
    if (!enabled || !workspaceId) {
      return;
    }
    void refresh();
    const interval = window.setInterval(() => {
      refresh().catch(() => {});
    }, REFRESH_INTERVAL_MS);
    return () => {
      window.clearInterval(interval);
    };
  }, [workspaceId, activeWorkspace?.settings.gitRoot, enabled, refresh]);

  return {
    entries: state.entries,
    total: state.total,
    ahead: state.ahead,
    behind: state.behind,
    aheadEntries: state.aheadEntries,
    behindEntries: state.behindEntries,
    upstream: state.upstream,
    isLoading: state.isLoading,
    error: state.error,
    refresh,
  };
}
