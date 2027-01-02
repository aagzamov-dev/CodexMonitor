import { subscribeRemoteBackendDisconnected } from "@services/events";
import { useEffect, useRef, useState } from "react";
import type { WorkspaceInfo } from "../../../types";

export const REMOTE_WORKSPACE_REFRESH_INTERVAL_MS = 15_000;
const MAX_CHAT_RESTORE_ATTEMPTS = 3;

type WorkspaceRefreshOptions = {
  workspaces: WorkspaceInfo[];
  refreshWorkspaces: () => Promise<WorkspaceInfo[] | void>;
  listThreadsForWorkspaces: (
    workspaces: WorkspaceInfo[],
    options?: { preserveState?: boolean; knownWorkspaces?: WorkspaceInfo[] },
  ) => Promise<void>;
  backendMode?: string;
  activeWorkspaceId?: string | null;
  activeThreadId?: string | null;
  connectWorkspace?: (workspace: WorkspaceInfo) => Promise<void>;
  reopenBackend?: () => Promise<void>;
  onBackendDisconnected?: () => void;
  restoreActiveThread?: () => Promise<boolean>;
  initialLoadFailed?: boolean;
  pollIntervalMs?: number;
  deferRefresh?: boolean;
};

export function useWorkspaceRefreshOnFocus(options: WorkspaceRefreshOptions) {
  const { backendMode = "local", pollIntervalMs = REMOTE_WORKSPACE_REFRESH_INTERVAL_MS } = options;
  const canReopenBackend = Boolean(options.reopenBackend);
  const optionsRef = useRef(options);
  const [reconnecting, setReconnecting] = useState(false);
  const [recoveryVersion, setRecoveryVersion] = useState(0);
  const retryRef = useRef<() => void>(() => {});
  useEffect(() => {
    optionsRef.current = options;
  });

  useEffect(() => {
    const remote = backendMode === "remote";
    const canRecover = remote || canReopenBackend;
    let disposed = false;
    let busy = false;
    let retryDelay = 500;
    let generation = 0;
    let recovering = false;
    let backendReopened = false;
    let restoreAttempts = 0;
    let restoringThreadId: string | null | undefined;
    let timer: number | undefined;
    const previousConnections = new Set<string>();
    setReconnecting(false);

    let blurred = false;
    const canRefresh = () =>
      (document.visibilityState === "visible" && (!blurred || recovering)) ||
      (canReopenBackend && recovering);

    function schedule(delay: number) {
      window.clearTimeout(timer);
      if (!disposed && canRefresh()) {
        timer = window.setTimeout(runRefreshCycle, delay);
      }
    }

    function disconnected() {
      if (disposed || !canRecover) return;
      generation++;
      if (!recovering) {
        restoreAttempts = 0;
        for (const workspace of optionsRef.current.workspaces) {
          if (workspace.connected) previousConnections.add(workspace.id);
        }
      }
      if (!recovering || backendReopened) {
        optionsRef.current.onBackendDisconnected?.();
      }
      backendReopened = false;
      recovering = true;
      setReconnecting(true);
      // WebKit may suspend timers when the user switches to the local window.
      if (canReopenBackend && !busy && document.visibilityState === "hidden") {
        void runRefreshCycle();
      } else {
        schedule(retryDelay);
      }
    }

    async function runRefreshCycle() {
      if (disposed || busy || !canRefresh()) return;
      if (!recovering && optionsRef.current.deferRefresh) {
        if (remote) schedule(pollIntervalMs);
        return;
      }
      const attempt = generation;
      busy = true;
      try {
        if (recovering && !backendReopened && optionsRef.current.reopenBackend) {
          await optionsRef.current.reopenBackend();
          if (disposed || attempt !== generation) return;
          backendReopened = true;
        }
        const entries = await optionsRef.current.refreshWorkspaces();
        if (disposed || attempt !== generation) return;
        if (!entries && canRecover) throw new Error("Remote backend unavailable");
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
          const { activeThreadId, restoreActiveThread } = optionsRef.current;
          if (activeThreadId !== restoringThreadId) {
            restoringThreadId = activeThreadId;
            restoreAttempts = 0;
          }
          if (restoreActiveThread && restoreAttempts < MAX_CHAT_RESTORE_ATTEMPTS) {
            // A timeout may close the transport before the restore promise settles.
            restoreAttempts++;
            const restored = await restoreActiveThread().catch(() => false);
            if (disposed || attempt !== generation) return;
            if (optionsRef.current.activeThreadId !== activeThreadId) return;
            if (!restored && restoreAttempts < MAX_CHAT_RESTORE_ATTEMPTS) {
              retryDelay = Math.min(retryDelay * 2, 15000);
              return;
            }
          }
          recovering = false;
          retryDelay = 500;
          setReconnecting(false);
          setRecoveryVersion(value => value + 1);
        }
        if (connected.length) {
          const connectedIds = new Set(connected.map(entry => entry.id));
          const discovered = latest.filter(entry => entry.codexProject?.discovered && !connectedIds.has(entry.id));
          await optionsRef.current.listThreadsForWorkspaces([...connected, ...discovered], {
            preserveState: true,
            knownWorkspaces: latest,
          });
        }
      } catch {
        if (canRecover && !disposed && attempt === generation) {
          if (!recovering) disconnected();
          else retryDelay = Math.min(retryDelay * 2, 15000);
        }
      } finally {
        busy = false;
        if (recovering && !disposed) {
          // A second drop during recovery also increases the delay.
          if (attempt !== generation && canReopenBackend) retryDelay = Math.min(retryDelay * 2, 15000);
          schedule(retryDelay);
        } else if (remote && !disposed) {
          schedule(pollIntervalMs);
        }
      }
    }

    const focus = () => {
      blurred = false;
      schedule(recovering ? 0 : 500);
    };
    const blur = () => {
      blurred = true;
      if (!recovering) window.clearTimeout(timer);
    };
    const online = () => schedule(0);
    const visibility = () => {
      if (document.visibilityState === "visible") focus();
      else if (!canRefresh()) window.clearTimeout(timer);
    };
    const unsubscribe = canRecover ? subscribeRemoteBackendDisconnected(disconnected) : undefined;
    retryRef.current = disconnected;
    window.addEventListener("focus", focus);
    window.addEventListener("blur", blur);
    if (canRecover) window.addEventListener("online", online);
    document.addEventListener("visibilitychange", visibility);
    if (remote) schedule(pollIntervalMs);
    return () => {
      disposed = true;
      unsubscribe?.();
      window.clearTimeout(timer);
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", blur);
      window.removeEventListener("online", online);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [backendMode, canReopenBackend, pollIntervalMs]);

  useEffect(() => {
    if (options.initialLoadFailed) retryRef.current();
  }, [backendMode, canReopenBackend, options.initialLoadFailed]);

  return { reconnecting, recoveryVersion };
}
