// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { usePairedComputers } from "./usePairedComputers";

const hosts = vi.hoisted(() => vi.fn());
vi.mock("@services/tauri", () => ({ paired: { hosts } }));

it("ignores late discovery after an account switch and isolates cached shortcuts", async () => {
  const pc = { environmentId: "pc", name: "Office", online: true };
  localStorage.setItem("codexmonitor.machineShortcuts", JSON.stringify([pc]));
  let finish!: (list: typeof pc[]) => void;
  hosts.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValue([]);
  const view = renderHook(scope => usePairedComputers(true, undefined, scope), { initialProps: "legacy-" + "a".repeat(64) });
  expect(view.result.current.computers).toEqual([pc]);
  view.rerender("second");
  expect(view.result.current.computers).toEqual([]);
  await act(async () => finish([{ ...pc, name: "Late" }]));
  await waitFor(() => expect(hosts).toHaveBeenCalledWith("second"));
  expect(view.result.current.computers).toEqual([]);
  expect(localStorage.getItem("codexmonitor.machineShortcuts")).toBe(JSON.stringify([pc]));
  view.unmount();
  localStorage.clear();
});
