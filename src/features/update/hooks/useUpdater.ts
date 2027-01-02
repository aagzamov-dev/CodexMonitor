import { rememberUpdateWindows } from "./useUpdateWindows";
import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import {
  cancelAppUpdateDownload,
  prepareUpdateRestart,
  cancelUpdateRestart,
  checkAppUpdate,
  discardAppUpdateDownload,
  downloadAppUpdate,
  getAppUpdateInstallBlocker,
  installAppUpdate,
  openExternalUrl,
  relaunchApp,
} from "@services/tauri";
import type { DebugEntry } from "../../../types";
import {
  buildReleaseTagUrl,
  LATEST_RELEASE_URL,
  clearPendingPostUpdateVersion,
  fetchReleaseNotesForVersion,
  loadPendingPostUpdateVersion,
  normalizeReleaseVersion,
  savePendingPostUpdateVersion,
} from "../utils/postUpdateRelease";

type UpdateStage =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "cancelling"
  | "ready"
  | "restart-required"
  | "installing"
  | "restarting"
  | "latest"
  | "error";

type UpdateProgress = {
  totalBytes?: number;
  downloadedBytes: number;
};

export type UpdateState = {
  stage: UpdateStage;
  version?: string;
  notes?: string;
  progress?: UpdateProgress;
  error?: string;
};

type PostUpdateNotice =
  | {
      stage: "loading";
      version: string;
      htmlUrl: string;
    }
  | {
      stage: "ready";
      version: string;
      body: string;
      htmlUrl: string;
    }
  | {
      stage: "fallback";
      version: string;
      htmlUrl: string;
    };

export type PostUpdateNoticeState = PostUpdateNotice | null;

type UseUpdaterOptions = {
  enabled?: boolean;
  automaticChecks?: boolean;
  onDebug?: (entry: DebugEntry) => void;
};

const DAILY_CHECK_MS = 24 * 60 * 60 * 1000;
const UPDATE_CHECK_RETRY_MS = 60 * 1000;
const LAST_CHECK_KEY = "codexmonitor.lastAppUpdateCheck";
const AVAILABLE_UPDATE_KEY = "codexmonitor.availableAppUpdate";

function readCachedUpdate() {
  try {
    const raw = window.localStorage.getItem(AVAILABLE_UPDATE_KEY);
    if (!raw) return null;
    const update = JSON.parse(raw) as { currentVersion?: unknown; version?: unknown; notes?: unknown } | null;
    if (typeof update?.version !== "string") return null;
    return {
      currentVersion: update.currentVersion,
      version: normalizeReleaseVersion(update.version),
      notes: typeof update.notes === "string" ? update.notes : undefined,
    };
  } catch {
    return null;
  }
}

function readAvailableUpdate(enabled: boolean): UpdateState {
  if (!enabled || import.meta.env.VITE_MANUAL_UPDATES !== "false") return { stage: "idle" };
  const cached = readCachedUpdate();
  if (cached?.currentVersion === __APP_VERSION__ && cached.version !== __APP_VERSION__) {
    return { stage: "available", version: cached.version, notes: cached.notes };
  }
  return { stage: "idle" };
}

function cacheAvailableUpdate(update: Awaited<ReturnType<typeof checkAppUpdate>>) {
  try {
    if (update) {
      window.localStorage.setItem(AVAILABLE_UPDATE_KEY, JSON.stringify({
        currentVersion: __APP_VERSION__,
        version: update.version,
        notes: update.body,
      }));
    } else {
      window.localStorage.removeItem(AVAILABLE_UPDATE_KEY);
    }
  } catch {
    // The checked release is still available for the current session.
  }
}

function readLastCheck(): number {
  try {
    return Number(window.localStorage.getItem(LAST_CHECK_KEY)) || 0;
  } catch {
    return 0;
  }
}

function recordCheck(value: number) {
  try {
    window.localStorage.setItem(LAST_CHECK_KEY, String(value));
  } catch {
    // The in-memory timestamp still prevents repeat checks during this session.
  }
}

export function useUpdater({
  enabled = true,
  automaticChecks = true,
  onDebug,
}: UseUpdaterOptions) {
  const [state, setState] = useState<UpdateState>(() => readAvailableUpdate(enabled));
  const [dialogOpen, setDialogOpen] = useState(false);
  const [postUpdateNotice, setPostUpdateNotice] = useState<PostUpdateNoticeState>(null);
  const current = useRef(state);
  const updateRef = useRef<Awaited<ReturnType<typeof checkAppUpdate>>>(null);
  const bytesIdRef = useRef<number | null>(null);
  const downloadRef = useRef<Promise<number> | null>(null);
  const lastCheck = useRef(0);
  const postUpdateFetchGenerationRef = useRef(0);
  const latestTimeoutRef = useRef<number | null>(null);

  const publish = useCallback((next: UpdateState) => {
    current.current = next;
    setState(next);
  }, []);

  const reportError = useCallback((error: unknown) => {
    const errorText = error instanceof Error ? error.message : String(error);
    onDebug?.({
      id: `${Date.now()}-client-updater-error`,
      timestamp: Date.now(),
      source: "error",
      label: "updater/error",
      payload: errorText,
    });
    return errorText;
  }, [onDebug]);

  const clearLatestTimeout = useCallback(() => {
    if (latestTimeoutRef.current !== null) {
      window.clearTimeout(latestTimeoutRef.current);
      latestTimeoutRef.current = null;
    }
  }, []);

  const dismissStatus = useCallback(() => {
    if (current.current.stage === "latest" || current.current.stage === "error") {
      clearLatestTimeout();
      publish({ stage: "idle" });
    }
  }, [clearLatestTimeout, publish]);

  const checkForUpdates = useCallback(async ({ announceNoUpdate = true } = {}) => {
    const previous = current.current;
    if (!enabled || !["idle", "available", "latest", "error"].includes(previous.stage)) {
      return;
    }

    clearLatestTimeout();
    publish({ ...previous, stage: "checking", error: undefined });
    try {
      if (import.meta.env.VITE_MANUAL_UPDATES !== "false") {
        if (announceNoUpdate) await openExternalUrl(LATEST_RELEASE_URL);
        publish({ stage: "idle" });
        return;
      }

      lastCheck.current = Date.now();
      recordCheck(lastCheck.current);
      const update = await checkAppUpdate({ timeout: 15000 });
      const previousUpdate = updateRef.current;
      updateRef.current = update;
      cacheAvailableUpdate(update);
      void previousUpdate?.close().catch(reportError);

      if (update) {
        publish({ stage: "available", version: update.version, notes: update.body });
        if (announceNoUpdate) setDialogOpen(true);
      } else {
        setDialogOpen(false);
        publish({ stage: announceNoUpdate ? "latest" : "idle" });
        if (announceNoUpdate) {
          latestTimeoutRef.current = window.setTimeout(dismissStatus, 2000);
        }
      }
    } catch (error) {
      const errorText = reportError(error);
      publish({
        ...previous,
        stage: previous.version ? "available" : announceNoUpdate ? "error" : "idle",
        error: announceNoUpdate ? errorText : undefined,
      });
    }
  }, [clearLatestTimeout, dismissStatus, enabled, publish, reportError]);

  const startUpdate = useCallback(async () => {
    const previous = current.current;
    if (!enabled || previous.stage !== "available") return;
    // A cached notice can be shown immediately after launch. Resolve a fresh signed update
    // before downloading, and let the user review it if the version has changed.
    if (!updateRef.current) await checkForUpdates();
    const update = updateRef.current;
    if (!update || update.version !== previous.version) return;

    const info = { version: update.version, notes: update.body };
    publish({ ...info, stage: "downloading", progress: { downloadedBytes: 0 } });
    try {
      const transfer = downloadAppUpdate(update.rid, (event) => {
        const previous = current.current;
        if (previous.stage !== "downloading") return;
        if (event.event === "Started") {
          publish({
            ...previous,
            progress: { totalBytes: event.data.contentLength, downloadedBytes: 0 },
          });
        } else if (event.event === "Progress") {
          publish({
            ...previous,
            progress: {
              totalBytes: previous.progress?.totalBytes,
              downloadedBytes: (previous.progress?.downloadedBytes ?? 0) + event.data.chunkLength,
            },
          });
        }
      });
      downloadRef.current = transfer;
      const bytesId = await transfer;
      if (current.current.stage === "cancelling") {
        await discardAppUpdateDownload(bytesId);
        return;
      }
      bytesIdRef.current = bytesId;
      publish({ ...current.current, stage: "ready" });
    } catch (error) {
      if (current.current.stage !== "cancelling") {
        publish({ ...current.current, stage: "available", error: reportError(error) });
      }
    } finally {
      downloadRef.current = null;
    }
  }, [checkForUpdates, enabled, publish, reportError]);

  const cancelDownload = useCallback(async () => {
    const update = updateRef.current;
    const transfer = downloadRef.current;
    if (!update || !transfer || current.current.stage !== "downloading") return;

    publish({ ...current.current, stage: "cancelling" });
    let errorText: string | undefined;
    try {
      await cancelAppUpdateDownload(update.rid);
    } catch (error) {
      errorText = reportError(error);
    }
    await transfer.catch(() => undefined);
    publish({ stage: "available", version: update.version, notes: update.body, error: errorText });
  }, [publish, reportError]);

  const installAndRestart = useCallback(async (prepareRestart: (version: string) => string | null) => {
    const previous = current.current;
    const update = updateRef.current;
    const bytesId = bytesIdRef.current;
    if (!enabled || !update || (previous.stage !== "ready" && previous.stage !== "restart-required")) return;
    if (previous.stage === "ready" && bytesId === null) return;

    const blocker = prepareRestart(update.version);
    if (blocker) {
      window.dispatchEvent(new Event("monitor-cancel-restart"));
      publish({ ...previous, error: blocker });
      return;
    }

    publish({ ...previous, stage: "installing", error: undefined });
    let installed = previous.stage === "restart-required";
    try {
      const windows = await prepareUpdateRestart(update.version);
      rememberUpdateWindows(update.version, windows);
      if (installed) {
        const blocker = await getAppUpdateInstallBlocker();
        if (blocker) throw new Error(blocker);
      } else if (bytesId !== null) {
        // Some installers can terminate the process before this call returns.
        savePendingPostUpdateVersion(update.version);
        await installAppUpdate(update.rid, bytesId);
        bytesIdRef.current = null;
        installed = true;
      }
      publish({ ...previous, stage: "restarting", error: undefined });
      await relaunchApp();
    } catch (error) {
      await cancelUpdateRestart().catch(reportError);
      if (!installed) {
        window.dispatchEvent(new Event("monitor-cancel-restart"));
        clearPendingPostUpdateVersion();
        try { rememberUpdateWindows(update.version, []); } catch { /* Storage unavailable. */ }
      }
      publish({ ...previous, stage: installed ? "restart-required" : "ready", error: reportError(error) });
    }
  }, [enabled, publish, reportError]);

  useEffect(() => {
    if (!enabled || !automaticChecks || import.meta.env.DEV ||
        import.meta.env.VITE_MANUAL_UPDATES !== "false" || !isTauri()) return;
    let timer: number | undefined;
    let cancelled = false;
    let running = false;
    const schedule = async () => {
      window.clearTimeout(timer);
      if (cancelled || running || document.visibilityState === "hidden") return;
      const now = Date.now();
      const last = Math.max(lastCheck.current, readLastCheck());
      const wait = last > 0 && last <= now ? DAILY_CHECK_MS - (now - last) : 0;
      if (wait > 0) {
        timer = window.setTimeout(schedule, wait);
        return;
      }
      running = true;
      await checkForUpdates({ announceNoUpdate: false });
      running = false;
      if (!cancelled) {
        const nextCheck = lastCheck.current + DAILY_CHECK_MS - Date.now();
        timer = window.setTimeout(schedule, nextCheck > 0 ? nextCheck : UPDATE_CHECK_RETRY_MS);
      }
    };
    void schedule();
    document.addEventListener("visibilitychange", schedule);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [automaticChecks, checkForUpdates, enabled]);

  useEffect(() => {
    if (import.meta.env.VITE_MANUAL_UPDATES !== "false" || !enabled || !isTauri()) {
      return;
    }
    const pendingVersion = loadPendingPostUpdateVersion();
    if (!pendingVersion) {
      return;
    }

    const normalizedPendingVersion = normalizeReleaseVersion(pendingVersion);
    const normalizedCurrentVersion = normalizeReleaseVersion(__APP_VERSION__);
    if (
      !normalizedPendingVersion ||
      normalizedPendingVersion !== normalizedCurrentVersion
    ) {
      clearPendingPostUpdateVersion();
      return;
    }

    const fallbackUrl = buildReleaseTagUrl(normalizedPendingVersion);
    const cached = readCachedUpdate();
    if (cached?.version === normalizedPendingVersion && cached.notes) {
      setPostUpdateNotice({
        stage: "ready",
        version: normalizedPendingVersion,
        body: cached.notes,
        htmlUrl: fallbackUrl,
      });
      return;
    }
    const generation = postUpdateFetchGenerationRef.current + 1;
    postUpdateFetchGenerationRef.current = generation;
    let cancelled = false;
    setPostUpdateNotice({
      stage: "loading",
      version: normalizedPendingVersion,
      htmlUrl: fallbackUrl,
    });

    void fetchReleaseNotesForVersion(normalizedPendingVersion)
      .then((releaseInfo) => {
        if (
          cancelled ||
          postUpdateFetchGenerationRef.current !== generation
        ) {
          return;
        }
        if (releaseInfo.body) {
          setPostUpdateNotice({
            stage: "ready",
            version: normalizedPendingVersion,
            body: releaseInfo.body,
            htmlUrl: releaseInfo.htmlUrl,
          });
          return;
        }
        setPostUpdateNotice({
          stage: "fallback",
          version: normalizedPendingVersion,
          htmlUrl: releaseInfo.htmlUrl,
        });
      })
      .catch((error) => {
        if (
          cancelled ||
          postUpdateFetchGenerationRef.current !== generation
        ) {
          return;
        }
        const message =
          error instanceof Error ? error.message : JSON.stringify(error);
        onDebug?.({
          id: `${Date.now()}-client-updater-release-notes-error`,
          timestamp: Date.now(),
          source: "error",
          label: "updater/release-notes-error",
          payload: message,
        });
        setPostUpdateNotice({
          stage: "fallback",
          version: normalizedPendingVersion,
          htmlUrl: fallbackUrl,
        });
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, onDebug]);

  useEffect(() => {
    return () => {
      clearLatestTimeout();
    };
  }, [clearLatestTimeout]);

  const dismissPostUpdateNotice = useCallback(() => {
    postUpdateFetchGenerationRef.current += 1;
    clearPendingPostUpdateVersion();
    setPostUpdateNotice(null);
  }, []);

  return {
    state,
    startUpdate,
    checkForUpdates,
    cancelDownload,
    installAndRestart,
    enabled,
    dialogOpen,
    setDialogOpen,
    dismissStatus,
    postUpdateNotice,
    dismissPostUpdateNotice,
  };
}
