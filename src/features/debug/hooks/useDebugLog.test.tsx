// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useDebugLog } from "./useDebugLog";

it("keeps startup timing without capturing unrelated payloads while the panel is closed", () => {
  const { result } = renderHook(useDebugLog);
  const timing = { id: "start", source: "client" as const, timestamp: 1, label: "startup paired projects 480 ms" };
  act(() => {
    result.current.addDebugEntry(timing);
    result.current.addDebugEntry({ ...timing, id: "skip", payload: { data: "private" } });
  });
  expect(result.current.debugEntries.map(entry => entry.id)).toEqual(["start"]);
  expect(result.current.hasDebugAlerts).toBe(false);
});
