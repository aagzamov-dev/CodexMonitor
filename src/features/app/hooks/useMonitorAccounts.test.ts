// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ask } from "@tauri-apps/plugin-dialog";
import { monitorAccounts, monitorAddAccount, monitorSwitchAccount } from "@services/tauri";
import { useMonitorAccounts } from "./useMonitorAccounts";

vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn() }));
vi.mock("@services/tauri", () => ({
  monitorAccounts: vi.fn(),
  monitorAddAccount: vi.fn(),
  monitorSwitchAccount: vi.fn(),
}));

it("protects active work and refreshes after a confirmed account change", async () => {
  const accounts = [{ id: "official", label: "Official" }, { id: "other", label: "Other" }];
  vi.mocked(monitorAccounts).mockResolvedValue({ activeId: "official", accounts });
  vi.mocked(monitorSwitchAccount).mockResolvedValue({ activeId: "other", accounts });
  vi.mocked(ask).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const changed = vi.fn();
  window.addEventListener("codexmonitor:account-changed", changed, { once: true });
  const refresh = vi.fn();
  const { result, rerender } = renderHook((busy: boolean) =>
    useMonitorAccounts(true, busy, refresh, vi.fn()), { initialProps: true });
  await waitFor(() => expect(result.current?.activeId).toBe("official"));
  await act(() => result.current?.change("other"));
  expect(ask).not.toHaveBeenCalled();
  rerender(false);
  await act(() => result.current?.change());
  expect(monitorAddAccount).not.toHaveBeenCalled();
  await act(() => result.current?.change("other"));
  expect(monitorSwitchAccount).toHaveBeenCalledWith("other");
  expect(result.current?.activeId).toBe("other");
  expect(refresh).toHaveBeenCalledOnce();
  expect(changed).toHaveBeenCalledOnce();
});

it("skips desktop accounts for remote sessions", () => {
  vi.clearAllMocks();
  const { result } = renderHook(() => useMonitorAccounts(false, false, vi.fn(), vi.fn()));
  expect(result.current).toBeUndefined();
  expect(monitorAccounts).not.toHaveBeenCalled();
});

it("keeps the selected account after failed sign-in and permits retry", async () => {
  const accounts = [{ id: "official", label: "Official" }];
  vi.mocked(monitorAccounts).mockResolvedValue({ activeId: "official", accounts });
  vi.mocked(monitorAddAccount)
    .mockRejectedValueOnce("Browser sign-in timed out")
    .mockResolvedValueOnce({ activeId: "new", accounts: [...accounts, { id: "new", label: "New" }] });
  vi.mocked(ask).mockResolvedValue(true);
  const refresh = vi.fn();
  const alert = vi.fn();
  const { result } = renderHook(() => useMonitorAccounts(true, false, refresh, alert));
  await waitFor(() => expect(result.current?.activeId).toBe("official"));
  await act(() => result.current?.change());
  expect(alert).toHaveBeenCalledWith("Browser sign-in timed out");
  expect(result.current?.activeId).toBe("official");
  expect(refresh).not.toHaveBeenCalled();
  await act(() => result.current?.change());
  expect(result.current?.activeId).toBe("new");
  expect(refresh).toHaveBeenCalledOnce();
});

it("keeps a newly authorized account available when a turn delays activation", async () => {
  const accounts = [{ id: "official", label: "Official" }];
  vi.mocked(monitorAccounts)
    .mockResolvedValueOnce({ activeId: "official", accounts })
    .mockResolvedValueOnce({ activeId: "official", accounts: [...accounts, { id: "new", label: "New" }] });
  vi.mocked(monitorAddAccount).mockRejectedValueOnce("Finish active turns");
  vi.mocked(ask).mockResolvedValueOnce(true);
  const { result } = renderHook(() => useMonitorAccounts(true, false, vi.fn(), vi.fn()));
  await waitFor(() => expect(result.current?.activeId).toBe("official"));
  await act(() => result.current?.change());
  expect(result.current?.accounts.map(({ id }) => id)).toEqual(["official", "new"]);
  expect(result.current?.activeId).toBe("official");
});
