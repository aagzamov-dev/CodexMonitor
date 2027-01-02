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

it("keeps page and resume diagnostics without retaining or copying chat content", () => {
  const { result } = renderHook(useDebugLog);
  act(() => result.current.setDebugOpen(true));
  const item = { preview: "private message" };
  const event = { id: "list", source: "server" as const, timestamp: 1 };
  act(() => {
    result.current.addDebugEntry({ ...event, label: "thread/list response",
      payload: { result: { data: [item, item], nextCursor: "private cursor" } } });
    result.current.addDebugEntry({ ...event, id: "older", label: "thread/list older response",
      payload: { data: [item] } });
    result.current.addDebugEntry({ ...event, id: "resume", label: "thread/resume response",
      payload: { result: { thread: { turns: [item] } }, activeWriterElsewhere: true } });
  });
  expect(result.current.debugEntries.map(entry => entry.payload)).toEqual([
    { count: 2, hasMore: true },
    { count: 1, hasMore: false },
    { turns: 1, readOnly: true },
  ]);
});
