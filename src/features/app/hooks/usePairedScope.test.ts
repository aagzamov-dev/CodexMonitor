// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { accountChanged, usePairedScope } from "./usePairedScope";

const scope = vi.hoisted(() => vi.fn());
vi.mock("@services/tauri", () => ({ paired: { scope } }));

it("drops stale scope lookups, reports a failed profile and recovers on retry", async () => {
  let finish!: (id: string) => void;
  scope.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValueOnce("new");
  const view = renderHook(() => usePairedScope(true));
  act(() => { window.dispatchEvent(new Event(accountChanged)); });
  await waitFor(() => expect(view.result.current.failed).toBe(true));
  await act(async () => finish("legacy"));
  expect(view.result.current.scope).toBeNull();
  act(() => { window.dispatchEvent(new Event(accountChanged)); });
  await waitFor(() => expect(view.result.current.scope).toBe("new"));
  expect(view.result.current.failed).toBe(false);
  view.unmount();
});
