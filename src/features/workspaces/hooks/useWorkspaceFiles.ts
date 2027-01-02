import { useCallback, useEffect, useRef, useState } from "react";
import { useMachinePrefix } from "@app/hooks/machineSession";
import { withoutInternalWorkspaceFiles } from "@utils/workspaceFilePaths";
import type { DebugEntry, WorkspaceInfo } from "../../../types";
import { getWorkspaceFiles } from "../../../services/tauri";

type UseWorkspaceFilesOptions = {
  activeWorkspace: WorkspaceInfo | null;
  onDebug?: (entry: DebugEntry) => void;
  enabled?: boolean;
  pollingEnabled?: boolean;
  shallow?: boolean;
  showInternal?: boolean;
  reconnecting?: boolean;
};

const EMPTY_FILES: string[] = [];
const REOPEN_GRACE_MS = 5_000;
const REFRESH_INTERVAL_MS = 30_000;
const LARGE_REFRESH_INTERVAL_MS = 60_000;
const LARGE_FILE_COUNT = 20_000;

function areStringArraysEqual(a: string[], b: string[]) {
  if (a === b) {
    return true;
  }
  if (a.length !== b.length) {
    return false;
  }
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) {
      return false;
    }
  }
  return true;
}

export function useWorkspaceFiles({
  activeWorkspace,
  onDebug,
  enabled = true,
  pollingEnabled,
  shallow = false,
  showInternal = false,
  reconnecting = false,
}: UseWorkspaceFilesOptions) {
  const machinePrefix = useMachinePrefix();
  const cache = useRef(new Map<string, string[]>());
  const [listing, setListing] = useState<{ key: string; files: string[]; error: string | null }>({
    key: "", files: [], error: null,
  });
  const [isLoading, setIsLoading] = useState(false);
  const [isDocumentVisible, setIsDocumentVisible] = useState(
    () => document.visibilityState !== "hidden",
  );
  const inFlight = useRef<symbol | null>(null);
  const lastRequestAt = useRef<number | null>(null);
  const lastSuccess = useRef<number | null>(null);
  const debug = useRef(onDebug);
  useEffect(() => { debug.current = onDebug; }, [onDebug]);

  const workspaceId = activeWorkspace?.id ?? null;
  const key = JSON.stringify([machinePrefix, workspaceId, activeWorkspace?.path, shallow, showInternal]);
  const alternateKey = JSON.stringify([machinePrefix, workspaceId, activeWorkspace?.path, shallow, !showInternal]);
  const isConnected = Boolean(activeWorkspace?.connected) && !reconnecting;
  const isPollingEnabled = pollingEnabled ?? enabled;

  const refreshFiles = useCallback(async () => {
    if (!workspaceId || !isConnected || !enabled || inFlight.current) return;
    const request = Symbol();
    inFlight.current = request;
    lastRequestAt.current = Date.now();
    setIsLoading(true);
    debug.current?.({
      id: `${Date.now()}-client-files-list`, timestamp: Date.now(), source: "client",
      label: "files/list", payload: { workspaceId },
    });
    try {
      const response = await (shallow
        ? getWorkspaceFiles(workspaceId, "", showInternal, true)
        : getWorkspaceFiles(workspaceId, undefined, showInternal));
      if (inFlight.current !== request) return;
      lastSuccess.current = Date.now();
      const visible = showInternal ? response : withoutInternalWorkspaceFiles(response);
      const previous = cache.current.get(key);
      const files = previous && areStringArraysEqual(previous, visible) ? previous : visible;
      cache.current.delete(key);
      cache.current.set(key, files);
      // Retain the active index even if it alone exceeds the history budget.
      let retainedPaths = 0;
      for (const [storedKey, paths] of [...cache.current].reverse()) {
        retainedPaths += paths.length;
        if (storedKey !== key && retainedPaths > 100_000) cache.current.delete(storedKey);
      }
      if (cache.current.size > 8) cache.current.delete(cache.current.keys().next().value!);
      setListing(prev => prev.key === key && prev.files === files && !prev.error
        ? prev : { key, files, error: null });
      debug.current?.({
        id: `${Date.now()}-server-files-list`, timestamp: Date.now(), source: "server",
        label: "files/list response", payload: { workspaceId, count: files.length },
      });
    } catch (reason) {
      if (inFlight.current !== request) return;
      lastSuccess.current = null;
      const error = reason instanceof Error ? reason.message : String(reason);
      setListing(prev => ({ ...prev, error }));
      debug.current?.({
        id: `${Date.now()}-client-files-list-error`, timestamp: Date.now(), source: "error",
        label: "files/list error", payload: error,
      });
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null;
        setIsLoading(false);
      }
    }
  }, [enabled, isConnected, key, shallow, showInternal, workspaceId]);

  useEffect(() => {
    lastSuccess.current = null;
  }, [key, isConnected]);

  useEffect(() => {
    const fallback = cache.current.get(alternateKey) ?? EMPTY_FILES;
    setListing({
      key,
      files: cache.current.get(key) ?? (showInternal ? fallback : withoutInternalWorkspaceFiles(fallback)),
      error: null,
    });
    setIsLoading(false);
    lastRequestAt.current = lastSuccess.current !== null &&
      Date.now() - lastSuccess.current < REOPEN_GRACE_MS ? lastSuccess.current : null;
    return () => { inFlight.current = null; };
  }, [alternateKey, key, refreshFiles, showInternal]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      setIsDocumentVisible(document.visibilityState !== "hidden");
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  const files = listing.key === key ? listing.files : EMPTY_FILES;
  const refreshInterval =
    shallow || files.length > LARGE_FILE_COUNT ? LARGE_REFRESH_INTERVAL_MS : REFRESH_INTERVAL_MS;

  useEffect(() => {
    if (lastRequestAt.current === null
        || (isDocumentVisible && isPollingEnabled && Date.now() - lastRequestAt.current >= refreshInterval)) {
      void refreshFiles();
    }
  }, [isDocumentVisible, isPollingEnabled, refreshFiles, refreshInterval]);

  useEffect(() => {
    if (!workspaceId || !isConnected || !isPollingEnabled || !isDocumentVisible) {
      return;
    }
    const interval = window.setInterval(() => {
      // Skip if tab is hidden
      if (document.visibilityState === "hidden") {
        return;
      }
      refreshFiles().catch(() => {});
    }, refreshInterval);

    return () => {
      window.clearInterval(interval);
    };
  }, [isDocumentVisible, isConnected, isPollingEnabled, refreshFiles, refreshInterval, workspaceId]);

  const error = reconnecting || (workspaceId && !isConnected)
    ? "Waiting for connection…"
    : listing.key === key ? listing.error : null;
  return {
    files,
    isLoading: isLoading || (enabled && isConnected && listing.key !== key),
    error,
    refreshFiles,
    canRetry: isConnected && enabled,
  };
}
