// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openUrl } from "@tauri-apps/plugin-opener";
import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import {
  cancelAppUpdateDownload,
  discardAppUpdateDownload,
  downloadAppUpdate,
  prepareUpdateRestart,
  cancelUpdateRestart,
  installAppUpdate,
} from "@services/tauri";
import type { DebugEntry } from "../../../types";
import { useUpdater } from "./useUpdater";
import { STORAGE_KEY_PENDING_POST_UPDATE_VERSION } from "../utils/postUpdateRelease";

vi.mock("@tauri-apps/api/core", () => ({
  isTauri: vi.fn(() => true),
}));

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-updater", () => ({
  check: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-process", () => ({
  relaunch: vi.fn(),
}));

vi.mock("@services/tauri", async () => ({
  checkAppUpdate: (await import("@tauri-apps/plugin-updater")).check,
  openExternalUrl: (await import("@tauri-apps/plugin-opener")).openUrl,
  relaunchApp: (await import("@tauri-apps/plugin-process")).relaunch,
  downloadAppUpdate: vi.fn(),
  cancelAppUpdateDownload: vi.fn(),
  discardAppUpdateDownload: vi.fn(),
  prepareUpdateRestart: vi.fn(async () => []),
  cancelUpdateRestart: vi.fn(async () => {}),
  installAppUpdate: vi.fn(),
  getAppUpdateInstallBlocker: vi.fn(),
}));

const checkMock = vi.mocked(check);
const relaunchMock = vi.mocked(relaunch);
const fetchMock = vi.fn();
const downloadMock = vi.mocked(downloadAppUpdate);
const cancelMock = vi.mocked(cancelAppUpdateDownload);
const installMock = vi.mocked(installAppUpdate);

function availableUpdate(version = "1.2.3", body = "Release notes") {
  return { rid: 42, version, body, close: vi.fn().mockResolvedValue(undefined) } as unknown as
    NonNullable<Awaited<ReturnType<typeof check>>>;
}

describe("useUpdater", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_MANUAL_UPDATES", "false");
    vi.clearAllMocks();
    cancelMock.mockReset();
    installMock.mockReset();
    downloadMock.mockResolvedValue(13);
    window.localStorage.clear();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(["true", undefined])("opens the fork release only on request for manual mode %s", async (mode) => {
    vi.stubEnv("VITE_MANUAL_UPDATES", mode);
    vi.stubEnv("DEV", false);
    const { result } = renderHook(() => useUpdater({}));

    expect(openUrl).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.checkForUpdates({ announceNoUpdate: true });
    });

    expect(checkMock).not.toHaveBeenCalled();
    expect(openUrl).toHaveBeenCalledWith(
      "https://github.com/aagzamov-dev/CodexMonitor/releases/latest",
    );
    expect(result.current.state.stage).toBe("idle");
  });

  it("sets error state when update check fails", async () => {
    checkMock.mockRejectedValue(new Error("nope"));
    const onDebug = vi.fn();
    const { result } = renderHook(() => useUpdater({ onDebug }));

    await act(async () => {
      await result.current.checkForUpdates();
    });

    expect(result.current.state.stage).toBe("error");
    expect(result.current.state.error).toBe("nope");
    expect(onDebug).toHaveBeenCalledWith(
      expect.objectContaining({
        id: expect.any(String),
        timestamp: expect.any(Number),
        label: "updater/error",
        source: "error",
        payload: "nope",
      } satisfies Partial<DebugEntry>),
    );
  });

  it("returns to idle when no update is available", async () => {
    checkMock.mockResolvedValue(null);
    const { result } = renderHook(() => useUpdater({}));

    await act(async () => {
      await result.current.checkForUpdates({ announceNoUpdate: false });
    });

    expect(result.current.state.stage).toBe("idle");
  });

  it("announces when no update is available for manual checks", async () => {
    vi.useFakeTimers();
    checkMock.mockResolvedValue(null);
    const { result } = renderHook(() => useUpdater({}));

    await act(async () => {
      await result.current.checkForUpdates({ announceNoUpdate: true });
    });

    expect(result.current.state.stage).toBe("latest");

    await act(async () => {
      vi.advanceTimersByTime(2000);
    });

    expect(result.current.state.stage).toBe("idle");
  });

  it("downloads and defers installation until an explicit restart request", async () => {
    checkMock.mockResolvedValue(availableUpdate());
    const { result } = renderHook(() => useUpdater({}));
    await act(async () => result.current.checkForUpdates());

    expect(result.current.dialogOpen).toBe(true);
    expect(result.current.state.notes).toBe("Release notes");
    await act(async () => result.current.startUpdate());
    expect(result.current.state.stage).toBe("ready");
    expect(installMock).not.toHaveBeenCalled();
    expect(relaunchMock).not.toHaveBeenCalled();

    act(() => result.current.setDialogOpen(false));
    expect(result.current.state.stage).toBe("ready");
    await act(async () => result.current.installAndRestart(() => "Active chat"));
    expect(result.current.state.error).toBe("Active chat");
    expect(installMock).not.toHaveBeenCalled();

    await act(async () => result.current.installAndRestart(() => null));
    expect(installMock).toHaveBeenCalledWith(42, 13);
    expect(relaunchMock).toHaveBeenCalledTimes(1);
    expect(result.current.state.stage).toBe("restarting");
    expect(window.localStorage.getItem(STORAGE_KEY_PENDING_POST_UPDATE_VERSION)).toBe("1.2.3");
  });

  it("keeps the download and releases idle windows if a remote chat is busy", async () => {
    checkMock.mockResolvedValue(availableUpdate());
    const { result } = renderHook(() => useUpdater({}));
    await act(async () => result.current.checkForUpdates());
    await act(async () => result.current.startUpdate());
    vi.mocked(prepareUpdateRestart).mockRejectedValueOnce("PC is running a chat");
    await act(async () => result.current.installAndRestart(() => null));
    expect(result.current.state).toMatchObject({ stage: "ready", error: "PC is running a chat" });
    expect(cancelUpdateRestart).toHaveBeenCalledOnce();
    expect(installMock).not.toHaveBeenCalled();
    expect(relaunchMock).not.toHaveBeenCalled();
    await act(async () => result.current.installAndRestart(() => null));
    expect(prepareUpdateRestart).toHaveBeenCalledWith("1.2.3");
    expect(installMock).toHaveBeenCalledOnce();
    expect(downloadMock).toHaveBeenCalledOnce();
  });

  it("keeps verified bytes for a retry when installation is blocked", async () => {
    checkMock.mockResolvedValue(availableUpdate());
    installMock.mockRejectedValueOnce("Active file transfer");
    const { result } = renderHook(() => useUpdater({}));
    await act(async () => result.current.checkForUpdates());
    await act(async () => result.current.startUpdate());
    await act(async () => result.current.installAndRestart(() => null));

    expect(result.current.state).toMatchObject({ stage: "ready", error: "Active file transfer" });
    expect(relaunchMock).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(STORAGE_KEY_PENDING_POST_UPDATE_VERSION)).toBeNull();

    await act(async () => result.current.installAndRestart(() => null));
    expect(downloadMock).toHaveBeenCalledTimes(1);
    expect(installMock).toHaveBeenNthCalledWith(2, 42, 13);
    expect(relaunchMock).toHaveBeenCalledTimes(1);
  });

  it("cancels a transfer and discards bytes when the download completes during cancellation", async () => {
    checkMock.mockResolvedValue(availableUpdate());
    let finish!: (id: number) => void;
    downloadMock.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { result } = renderHook(() => useUpdater({}));
    await act(async () => result.current.checkForUpdates());

    act(() => { void result.current.startUpdate(); });
    expect(result.current.state.stage).toBe("downloading");
    act(() => { void result.current.cancelDownload(); });
    expect(result.current.state.stage).toBe("cancelling");
    expect(cancelMock).toHaveBeenCalledWith(42);
    await act(async () => finish(13));

    expect(discardAppUpdateDownload).toHaveBeenCalledWith(13);
    expect(result.current.state.stage).toBe("available");
    expect(installMock).not.toHaveBeenCalled();
  });

  it("reports progress and keeps the update available after a download failure", async () => {
    checkMock.mockResolvedValue(availableUpdate());
    downloadMock.mockImplementation(async (_id, onEvent) => {
      onEvent({ event: "Started", data: { contentLength: 50 } });
      onEvent({ event: "Progress", data: { chunkLength: 20 } });
      throw new Error("download failed");
    });
    const { result } = renderHook(() => useUpdater({}));
    await act(async () => result.current.checkForUpdates());
    await act(async () => result.current.startUpdate());

    expect(result.current.state).toMatchObject({
      stage: "available",
      error: "download failed",
      progress: { downloadedBytes: 20 },
    });
  });

  it("uses the installed version’s saved notes offline without offering it again", async () => {
    window.localStorage.setItem("codexmonitor.availableAppUpdate", JSON.stringify({
      currentVersion: __APP_VERSION__, version: __APP_VERSION__, notes: "Offline notes",
    }));
    window.localStorage.setItem(STORAGE_KEY_PENDING_POST_UPDATE_VERSION, __APP_VERSION__);
    const { result } = renderHook(() => useUpdater({ automaticChecks: false }));
    expect(result.current.state.stage).toBe("idle");
    expect(result.current.postUpdateNotice).toMatchObject({ stage: "ready", body: "Offline notes" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("remembers an available update after relaunch and verifies its metadata before downloading", async () => {
    checkMock.mockResolvedValue(availableUpdate());
    const first = renderHook(() => useUpdater({}));
    await act(async () => first.result.current.checkForUpdates({ announceNoUpdate: false }));
    expect(first.result.current.dialogOpen).toBe(false);
    first.unmount();
    const next = renderHook(() => useUpdater({}));
    expect(next.result.current.state).toMatchObject({ stage: "available", version: "1.2.3" });
    await act(async () => next.result.current.startUpdate());
    expect(checkMock).toHaveBeenCalledTimes(2);
    expect(downloadMock).toHaveBeenCalledTimes(1);
    expect(next.result.current.state.stage).toBe("ready");
  });

  it("only checks once every 24 hours across relaunches and when left open", async () => {
    vi.stubEnv("DEV", false);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-30T12:00:00Z"));
    checkMock.mockRejectedValue(new Error("offline"));
    const first = renderHook(() => useUpdater({}));
    await act(async () => {});
    expect(checkMock).toHaveBeenCalledTimes(1);
    first.unmount();
    const next = renderHook(() => useUpdater({}));
    await act(async () => vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000 - 1));
    expect(checkMock).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(checkMock).toHaveBeenCalledTimes(2);
    expect(next.result.current.state.stage).toBe("idle");
    expect(downloadMock).not.toHaveBeenCalled();
  });

  it("does not run updater workflow when disabled", async () => {
    checkMock.mockResolvedValue(availableUpdate("9.9.9"));
    const { result } = renderHook(() => useUpdater({ enabled: false }));

    await act(async () => {
      await result.current.checkForUpdates({ announceNoUpdate: true });
      await result.current.startUpdate();
    });

    expect(checkMock).not.toHaveBeenCalled();
    expect(result.current.state.stage).toBe("idle");
  });

  it("skips automatic startup checks when auto-check is disabled but still allows manual checks", async () => {
    checkMock.mockResolvedValue(null);

    const { result } = renderHook(() =>
      useUpdater({ automaticChecks: false }),
    );

    expect(checkMock).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.checkForUpdates({ announceNoUpdate: true });
    });

    expect(checkMock).toHaveBeenCalledTimes(1);
    expect(result.current.state.stage).toBe("latest");
  });

  it("loads post-update release notes after restart when marker matches current version", async () => {
    window.localStorage.setItem(
      STORAGE_KEY_PENDING_POST_UPDATE_VERSION,
      __APP_VERSION__,
    );
    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        tag_name: `v${__APP_VERSION__}`,
        html_url: `https://github.com/aagzamov-dev/CodexMonitor/releases/tag/v${__APP_VERSION__}`,
        body: "## New\n- Added updater notes",
      }),
    } as Response);

    const { result } = renderHook(() => useUpdater({}));

    await waitFor(() =>
      expect(result.current.postUpdateNotice?.stage).toBe("ready"),
    );

    expect(result.current.postUpdateNotice).toMatchObject({
      stage: "ready",
      version: __APP_VERSION__,
      htmlUrl: `https://github.com/aagzamov-dev/CodexMonitor/releases/tag/v${__APP_VERSION__}`,
      body: "## New\n- Added updater notes",
    });

    await act(async () => {
      result.current.dismissPostUpdateNotice();
    });
    expect(result.current.postUpdateNotice).toBeNull();
    expect(
      window.localStorage.getItem(STORAGE_KEY_PENDING_POST_UPDATE_VERSION),
    ).toBeNull();
  });

  it("shows post-update fallback when release notes fetch fails", async () => {
    window.localStorage.setItem(
      STORAGE_KEY_PENDING_POST_UPDATE_VERSION,
      __APP_VERSION__,
    );
    fetchMock.mockRejectedValue(new Error("offline"));
    const onDebug = vi.fn();
    const { result } = renderHook(() => useUpdater({ onDebug }));

    await waitFor(() =>
      expect(result.current.postUpdateNotice?.stage).toBe("fallback"),
    );

    expect(result.current.postUpdateNotice).toMatchObject({
      stage: "fallback",
      version: __APP_VERSION__,
      htmlUrl: `https://github.com/aagzamov-dev/CodexMonitor/releases/tag/v${__APP_VERSION__}`,
    });
    expect(onDebug).toHaveBeenCalledWith(
      expect.objectContaining({
        label: "updater/release-notes-error",
        source: "error",
      }),
    );
  });

  it("does not reopen post-update toast after dismissing during loading", async () => {
    window.localStorage.setItem(
      STORAGE_KEY_PENDING_POST_UPDATE_VERSION,
      __APP_VERSION__,
    );

    let resolveFetch: ((value: Response) => void) | null = null;
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve as (value: Response) => void;
        }),
    );

    const { result } = renderHook(() => useUpdater({}));

    await waitFor(() =>
      expect(result.current.postUpdateNotice?.stage).toBe("loading"),
    );

    await act(async () => {
      result.current.dismissPostUpdateNotice();
    });

    expect(result.current.postUpdateNotice).toBeNull();
    expect(
      window.localStorage.getItem(STORAGE_KEY_PENDING_POST_UPDATE_VERSION),
    ).toBeNull();

    await act(async () => {
      resolveFetch?.({
        ok: true,
        status: 200,
        json: async () => ({
          tag_name: `v${__APP_VERSION__}`,
          html_url: `https://github.com/aagzamov-dev/CodexMonitor/releases/tag/v${__APP_VERSION__}`,
          body: "## Notes",
        }),
      } as Response);
      await Promise.resolve();
    });

    expect(result.current.postUpdateNotice).toBeNull();
  });

  it("clears stale post-update marker when version does not match current app", async () => {
    window.localStorage.setItem(
      STORAGE_KEY_PENDING_POST_UPDATE_VERSION,
      "0.0.1",
    );

    const { result } = renderHook(() => useUpdater({}));

    await waitFor(() =>
      expect(
        window.localStorage.getItem(STORAGE_KEY_PENDING_POST_UPDATE_VERSION),
      ).toBeNull(),
    );
    expect(result.current.postUpdateNotice).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
