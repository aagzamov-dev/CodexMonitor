// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { SettingsDownloadFolder } from "./SettingsDownloadFolder";

vi.mock("@services/pairedHost", () => ({ pairedHost: { environmentId: "pc", scope: "account" } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("remote downloads on this Mac", () => {
  it("loads, changes and resets the Mac folder even from a paired window", async () => {
    const original = "/Users/me/Downloads/CodexManitor";
    vi.mocked(invoke)
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce("/Volumes/Files")
      .mockResolvedValueOnce(original);
    render(<SettingsDownloadFolder />);
    expect(await screen.findByDisplayValue(original)).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith("paired_download_folder");
    fireEvent.click(screen.getByRole("button", { name: "Change…" }));
    expect(await screen.findByDisplayValue("/Volumes/Files")).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith("choose_paired_download_folder", { reset: false });
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(await screen.findByDisplayValue(original)).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith("choose_paired_download_folder", { reset: true });
  });

  it("keeps the current folder visible when the picker fails", async () => {
    vi.mocked(invoke).mockResolvedValueOnce("/Files").mockRejectedValueOnce("Folder unavailable");
    render(<SettingsDownloadFolder />);
    expect(await screen.findByDisplayValue("/Files")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change…" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Folder unavailable");
    expect(screen.getByDisplayValue("/Files")).toBeTruthy();
  });
});
