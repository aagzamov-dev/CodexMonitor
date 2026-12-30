import { subscribeRemoteBackendDisconnected } from "@services/events";
import { useEffect, useRef, useState } from "react";
import type { WorkspaceInfo } from "../../../types";

export const REMOTE_WORKSPACE_REFRESH_INTERVAL_MS = 15_000;

type WorkspaceRefreshOptions = {
  workspaces: WorkspaceInfo[];
  refreshWorkspaces: () => Promise<WorkspaceInfo[] | void>;
  listThreadsForWorkspaces: (
    workspaces: WorkspaceInfo[],
    options?: { preserveState?: boolean },
  ) => Promise<void>;
  backendMode?: string;
  activeWorkspaceId?: string | null;
  connectWorkspace?: (workspace: WorkspaceInfo) => Promise<void>;
  initialLoadFailed?: boolean;
  pollIntervalMs?: number;
};

export function useWorkspaceRefreshOnFocus(options: WorkspaceRefreshOptions) {
  const { backendMode = "local", pollIntervalMs = REMOTE_WORKSPACE_REFRESH_INTERVAL_MS } = options;
  const optionsRef = useRef(options);
  const [reconnecting, setReconnecting] = useState(false);
  const [recoveryVersion, setRecoveryVersion] = useState(0);
  const retryRef = useRef<() => void>(() => {});
  useEffect(() => {
    optionsRef.current = options;
  });

  useEffect(() => {
    const remote = backendMode === "remote";
    let disposed = false;
    let busy = false;
    let retryDelay = 500;
    let generation = 0;
    let recovering = false;
    let timer: number | undefined;
    const previousConnections = new Set<string>();
    setReconnecting(false);

    function schedule(delay: number) {
      window.clearTimeout(timer);
      if (!disposed && document.visibilityState === "visible") {
        timer = window.setTimeout(runRefreshCycle, delay);
      }
    }

    function disconnected() {
      if (disposed || !remote) return;
      generation++;
      for (const workspace of optionsRef.current.workspaces) {
        if (workspace.connected) previousConnections.add(workspace.id);
      }
      recovering = true;
      setReconnecting(true);
      schedule(retryDelay);
    }

    async function runRefreshCycle() {
      if (disposed || busy || document.visibilityState !== "visible") return;
      const attempt = generation;
      busy = true;
      try {
        const entries = await optionsRef.current.refreshWorkspaces();
        if (disposed || attempt !== generation) return;
        if (!entries && remote) throw new Error("Remote backend unavailable");
        const { workspaces, connectWorkspace, activeWorkspaceId } = optionsRef.current;
        const latest = entries ?? workspaces;
        const connected = latest.filter(entry => entry.connected);
        if (remote && connectWorkspace) {
          const pending = latest.filter(entry => !entry.connected &&
            (entry.id === activeWorkspaceId || previousConnections.has(entry.id)));
          pending.sort((a, b) => Number(b.id === activeWorkspaceId) - Number(a.id === activeWorkspaceId));
          for (const entry of pending) {
            if (disposed || attempt !== generation) return;
            try {
              await connectWorkspace(entry);
              connected.push({ ...entry, connected: true });
              previousConnections.delete(entry.id);
            } catch {
              if (entry.id === optionsRef.current.activeWorkspaceId) {
                throw new Error("Active workspace unavailable");
              }
            }
          }
        }
        if (disposed || attempt !== generation) return;
        if (recovering) {
          recovering = false;
          retryDelay = 500;
          setReconnecting(false);
          setRecoveryVersion(value => value + 1);
        }
        if (connected.length) {
          const connectedIds = new Set(connected.map(entry => entry.id));
          const discovered = latest.filter(entry => entry.codexProject?.discovered && !connectedIds.has(entry.id));
          await optionsRef.current.listThreadsForWorkspaces([...connected, ...discovered], { preserveState: true });
        }
      } catch {
        if (remote && !disposed && attempt === generation) {
          if (!recovering) disconnected();
          else retryDelay = Math.min(retryDelay * 2, 15000);
        }
      } finally {
        busy = false;
        if (remote && !disposed) schedule(recovering ? retryDelay : pollIntervalMs);
      }
    }

    const focus = () => schedule(recovering ? 0 : 500);
    const online = () => schedule(0);
    const visibility = () => {
      if (document.visibilityState === "visible") focus();
      else window.clearTimeout(timer);
    };
    const unsubscribe = remote ? subscribeRemoteBackendDisconnected(disconnected) : undefined;
    retryRef.current = disconnected;
    window.addEventListener("focus", focus);
    if (remote) window.addEventListener("online", online);
    document.addEventListener("visibilitychange", visibility);
    if (remote) schedule(pollIntervalMs);
    return () => {
      disposed = true;
      unsubscribe?.();
      window.clearTimeout(timer);
      window.removeEventListener("focus", focus);
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [backendMode, pollIntervalMs]);

  useEffect(() => {
    if (options.initialLoadFailed) retryRef.current();
  }, [backendMode, options.initialLoadFailed]);

  return { reconnecting, recoveryVersion };
}
