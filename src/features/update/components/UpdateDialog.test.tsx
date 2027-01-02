// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DownloadEvent } from "@tauri-apps/plugin-updater";
import {
  checkAppUpdate,
  downloadAppUpdate,
  getAppUpdateInstallBlocker,
  installAppUpdate,
  relaunchApp,
} from "@services/tauri";
import { UpdateButton } from "./UpdateButton";
import { UpdateDialog } from "./UpdateDialog";
import { UpdaterContext } from "../hooks/UpdaterContext";
import { useUpdater } from "../hooks/useUpdater";

vi.mock("@services/tauri", () => ({
  checkAppUpdate: vi.fn(),
  downloadAppUpdate: vi.fn(),
  getAppUpdateInstallBlocker: vi.fn(),
  prepareUpdateRestart: vi.fn(async () => []),
  cancelUpdateRestart: vi.fn(async () => {}),
  installAppUpdate: vi.fn(),
  relaunchApp: vi.fn(),
}));

function TestApp({ restartBlocker = null }: { restartBlocker?: string | null }) {
  const updater = useUpdater({ automaticChecks: false });
  return (
    <UpdaterContext.Provider value={updater}>
      <button onClick={() => void updater.checkForUpdates({ announceNoUpdate: false })}>
        Check for updates
      </button>
      <UpdateButton />
      {updater.dialogOpen && (
        <UpdateDialog
          updater={updater}
          restartBlocker={restartBlocker}
          prepareRestart={() => restartBlocker}
        />
      )}
    </UpdaterContext.Provider>
  );
}

afterEach(() => { vi.unstubAllEnvs(); });

beforeEach(() => {
  vi.stubEnv("VITE_MANUAL_UPDATES", "false");
  vi.clearAllMocks();
  localStorage.clear();
  vi.mocked(checkAppUpdate).mockResolvedValue({
    rid: 17,
    version: "1.2.3",
    body: "Improved chat tabs",
  } as NonNullable<Awaited<ReturnType<typeof checkAppUpdate>>>);
  vi.mocked(getAppUpdateInstallBlocker).mockResolvedValue(null);
});

it("shares the sidebar progress and supports deferring a blocked restart", async () => {
  let onProgress!: (event: DownloadEvent) => void;
  let finishDownload!: (bytesId: number) => void;
  vi.mocked(downloadAppUpdate).mockImplementation((_id, onEvent) => {
    onProgress = onEvent;
    return new Promise((resolve) => { finishDownload = resolve; });
  });
  const view = render(<TestApp restartBlocker="Finish active chats before restarting." />);
  fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
  const sidebar = await screen.findByRole("button", { name: "App update available" });
  expect(screen.queryByRole("dialog")).toBeNull();
  sidebar.focus();
  fireEvent.click(sidebar);
  expect(screen.getByRole("dialog", { name: "App update" })).toBeTruthy();
  expect(screen.getByText("CodexMonitor v1.2.3")).toBeTruthy();
  expect(screen.getByText("Improved chat tabs")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Download" }));
  act(() => {
    onProgress({ event: "Started", data: { contentLength: 100 } });
    onProgress({ event: "Progress", data: { chunkLength: 40 } });
  });
  expect(screen.getByRole("progressbar").getAttribute("value")).toBe("40");
  expect(screen.getByRole("button", { name: "Downloading update, 40%" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Cancel download" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Hide" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(sidebar);
  await act(async () => finishDownload(23));
  expect(installAppUpdate).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Update ready to install" }));
  expect(screen.getByText("Finish active chats before restarting.")).toBeTruthy();
  const install = screen.getByRole<HTMLButtonElement>("button", { name: "Install and restart" });
  expect(install.disabled).toBe(true);

  view.rerender(<TestApp />);
  await waitFor(() => expect(install.disabled).toBe(false));
  fireEvent.click(install);
  await waitFor(() => expect(relaunchApp).toHaveBeenCalledTimes(1));
  expect(installAppUpdate).toHaveBeenCalledWith(17, 23);
});
