// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ask } from "@tauri-apps/plugin-dialog";
import { monitorAccounts, monitorAddAccount, monitorShowAccount } from "@services/tauri";
import { useMonitorAccounts } from "./useMonitorAccounts";

vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn() }));
vi.mock("@services/tauri", () => ({
  monitorAccounts: vi.fn(),
  monitorAddAccount: vi.fn(),
  monitorShowAccount: vi.fn(),
}));

const accounts = [{ id: "official", label: "Official" }, { id: "other", label: "Other" }];
const profiles = { activeId: "official", accounts };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(monitorAccounts).mockResolvedValue(profiles);
});

it("opens saved accounts during active turns without changing the source account", async () => {
  const { result } = renderHook(() => useMonitorAccounts(true, true, vi.fn()));
  await waitFor(() => expect(result.current?.activeId).toBe("official"));

  await act(() => result.current?.change("official"));
  expect(monitorShowAccount).not.toHaveBeenCalled();
  await act(() => result.current?.change("other"));
  expect(monitorShowAccount).toHaveBeenLastCalledWith("other", false);
  await act(() => result.current?.change("other", true));
  expect(monitorShowAccount).toHaveBeenLastCalledWith("other", true);
  expect(ask).not.toHaveBeenCalled();
  expect(result.current?.activeId).toBe("official");
});

it("skips desktop accounts for remote sessions", () => {
  const { result } = renderHook(() => useMonitorAccounts(false, false, vi.fn()));
  expect(result.current).toBeUndefined();
  expect(monitorAccounts).not.toHaveBeenCalled();
});

it("keeps the selected account after failed sign-in and switches after retry", async () => {
  const newAccount = { id: "new", label: "New" };
  vi.mocked(monitorAddAccount)
    .mockRejectedValueOnce("Browser sign-in timed out")
    .mockResolvedValueOnce({ ...profiles, accounts: [...accounts, newAccount] });
  vi.mocked(ask).mockResolvedValue(true);
  const alert = vi.fn();
  const { result } = renderHook(() => useMonitorAccounts(true, false, alert));
  await waitFor(() => expect(result.current?.activeId).toBe("official"));

  await act(() => result.current?.change());
  expect(alert).toHaveBeenCalledWith("Browser sign-in timed out");
  expect(monitorShowAccount).not.toHaveBeenCalled();
  await act(() => result.current?.change());
  expect(result.current?.accounts).toContainEqual(newAccount);
  expect(result.current?.activeId).toBe("official");
  expect(monitorShowAccount).toHaveBeenCalledWith("new", false);
});

it("does not start a browser sign-in when the confirmation is dismissed", async () => {
  vi.mocked(ask).mockResolvedValue(false);
  const { result } = renderHook(() => useMonitorAccounts(true, false, vi.fn()));
  await waitFor(() => expect(result.current?.activeId).toBe("official"));
  await act(() => result.current?.change());
  expect(monitorAddAccount).not.toHaveBeenCalled();
});

it("refreshes the list to show accounts added from another view", async () => {
  const { result } = renderHook(() => useMonitorAccounts(true, false, vi.fn()));
  await waitFor(() => expect(result.current?.activeId).toBe("official"));

  const newAccount = { id: "new", label: "New" };
  vi.mocked(monitorAccounts).mockResolvedValueOnce({ ...profiles, accounts: [...accounts, newAccount] });
  await act(() => result.current?.refreshProfiles());
  expect(result.current?.accounts).toContainEqual(newAccount);
});
