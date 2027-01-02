// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { acknowledgeUpdateRestart, paired } from "@services/tauri";
import { rememberUpdateWindows, usePairedUpdateRestart, useRestoreUpdateWindows } from "./useUpdateWindows";

const test = vi.hoisted(() => ({
  host: { scope: "account", environmentId: "pc", name: "PC", online: true },
  remote: false,
  prepare: vi.fn(),
  cancel: vi.fn(),
}));

vi.mock("@services/pairedHost", () => ({
  get pairedHost() { return test.remote ? test.host : undefined; },
}));
vi.mock("@services/events", () => ({
  subscribeUpdateRestart: (prepare: typeof test.prepare, cancel: typeof test.cancel) => {
    test.prepare = prepare;
    test.cancel = cancel;
    return vi.fn();
  },
}));
vi.mock("@services/tauri", () => ({
  paired: { window: vi.fn(async () => {}) },
  acknowledgeUpdateRestart: vi.fn(async () => {}),
}));

afterEach(() => {
  test.remote = false;
  localStorage.clear();
  vi.clearAllMocks();
});

it("reconnects only this account's windows once and keeps hidden PCs hidden", async () => {
  const hidden = { ...test.host, hidden: true };
  const visible = { ...hidden, environmentId: "other", hidden: false };
  rememberUpdateWindows(__APP_VERSION__, [hidden, visible, { ...hidden, scope: "other" }]);
  const view = renderHook((scope: string | null) => useRestoreUpdateWindows(scope), {
    initialProps: null as string | null,
  });
  expect(paired.window).not.toHaveBeenCalled();
  view.rerender("account");
  await waitFor(() => expect(paired.window).toHaveBeenCalledTimes(2));
  expect(paired.window).toHaveBeenCalledWith(hidden, true, "account", true);
  expect(paired.window).toHaveBeenCalledWith(visible, true, "account", false);
  view.unmount();
  renderHook(() => useRestoreUpdateWindows("account"));
  expect(paired.window).toHaveBeenCalledTimes(2);
});

it("does not restore a stale update on an unrelated launch", () => {
  rememberUpdateWindows("0.0.0", [{ ...test.host, hidden: true }]);
  renderHook(() => useRestoreUpdateWindows("account"));
  expect(paired.window).not.toHaveBeenCalled();
});

it("checks the latest activity, then freezes only until the matching cancellation", () => {
  test.remote = true;
  const view = renderHook((reason: string | null) => usePairedUpdateRestart(() => reason),
    { initialProps: null as string | null });
  view.rerender("Running");
  act(() => test.prepare({ id: "first", version: "1" }));
  expect(acknowledgeUpdateRestart).toHaveBeenCalledWith("first", "PC — Running", test.host);
  expect(document.body.inert).toBe(false);
  view.rerender(null);
  act(() => test.prepare({ id: "second", version: "1" }));
  expect(acknowledgeUpdateRestart).toHaveBeenCalledWith("second", null, test.host);
  act(() => test.cancel("first"));
  expect(document.body.inert).toBe(true);
  act(() => test.cancel("second"));
  expect(document.body.inert).toBe(false);
  view.unmount();
});
