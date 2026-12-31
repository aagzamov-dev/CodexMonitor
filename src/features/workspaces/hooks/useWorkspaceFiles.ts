import { useCallback, useEffect, useRef, useState } from "react";
import type { DebugEntry, WorkspaceInfo } from "../../../types";
import { getWorkspaceFiles } from "../../../services/tauri";

type UseWorkspaceFilesOptions = {
  activeWorkspace: WorkspaceInfo | null;
  onDebug?: (entry: DebugEntry) => void;
  enabled?: boolean;
  pollingEnabled?: boolean;
  reconnecting?: boolean;
};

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
  reconnecting = false,
}: UseWorkspaceFilesOptions) {
  const cache = useRef(new Map<string, string[]>());
  const [listing, setListing] = useState<{ key: string; files: string[]; error: string | null }>({
    key: "", files: [], error: null,
  });
  const [isLoading, setIsLoading] = useState(false);
  const [isDocumentVisible, setIsDocumentVisible] = useState(
    () => document.visibilityState !== "hidden",
  );
  const inFlight = useRef<symbol | null>(null);
  const debug = useRef(onDebug);
  useEffect(() => { debug.current = onDebug; }, [onDebug]);

  const REFRESH_INTERVAL_MS = 30000;
  const LARGE_REFRESH_INTERVAL_MS = 60000;
  const LARGE_FILE_COUNT = 20000;
  const workspaceId = activeWorkspace?.id ?? null;
  const key = JSON.stringify([workspaceId, activeWorkspace?.path]);
  const isConnected = Boolean(activeWorkspace?.connected) && !reconnecting;
  const isPollingEnabled = pollingEnabled ?? enabled;

  const refreshFiles = useCallback(async () => {
    if (!workspaceId || !isConnected || !enabled || inFlight.current) return;
    const request = Symbol();
    inFlight.current = request;
    setIsLoading(true);
    debug.current?.({
      id: `${Date.now()}-client-files-list`, timestamp: Date.now(), source: "client",
      label: "files/list", payload: { workspaceId },
    });
    try {
      const response = await getWorkspaceFiles(workspaceId);
      if (inFlight.current !== request) return;
      const previous = cache.current.get(key);
      const files = previous && areStringArraysEqual(previous, response) ? previous : response;
      cache.current.delete(key);
      cache.current.set(key, files);
      if (cache.current.size > 8) cache.current.delete(cache.current.keys().next().value!);
      setListing(prev => prev.key === key && prev.files === files && !prev.error
        ? prev : { key, files, error: null });
      debug.current?.({
        id: `${Date.now()}-server-files-list`, timestamp: Date.now(), source: "server",
        label: "files/list response", payload: { workspaceId, count: files.length },
      });
    } catch (reason) {
      if (inFlight.current !== request) return;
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
  }, [enabled, isConnected, key, workspaceId]);

  useEffect(() => {
    setListing({ key, files: cache.current.get(key) ?? [], error: null });
    setIsLoading(false);
    void refreshFiles();
    return () => { inFlight.current = null; };
  }, [key, refreshFiles]);

  useEffect(() => {
    const handleVisibilityChange = () => {
      setIsDocumentVisible(document.visibilityState !== "hidden");
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  const files = listing.key === key ? listing.files : [];
  useEffect(() => {
    if (!workspaceId || !isConnected || !isPollingEnabled || !isDocumentVisible) {
      return;
    }
    const refreshInterval =
      files.length > LARGE_FILE_COUNT ? LARGE_REFRESH_INTERVAL_MS : REFRESH_INTERVAL_MS;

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
  }, [files.length, isConnected, isDocumentVisible, isPollingEnabled, refreshFiles, workspaceId]);

  const error = reconnecting || (workspaceId && !isConnected)
    ? "Waiting for connection…"
    : listing.key === key ? listing.error : null;
  return { files, isLoading, error, refreshFiles, canRetry: isConnected && !isLoading };
}
