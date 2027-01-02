// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DebugPanel } from "./DebugPanel";

it("formats only newly visible events when the debug list grows", () => {
  const toJSON = vi.fn(() => "first payload");
  const first = { id: "a", source: "client" as const, timestamp: 1, label: "first", payload: { toJSON } };
  const props = { entries: [first], onClear: vi.fn(), onCopy: vi.fn() };
  const panel = render(<DebugPanel {...props} isOpen={false} />);
  expect(toJSON).not.toHaveBeenCalled();
  panel.rerender(<DebugPanel {...props} isOpen />);
  panel.rerender(<DebugPanel {...props} isOpen entries={[first, { ...first, id: "b", payload: "second" }]} />);
  expect(panel.getByText("second")).toBeTruthy();
  expect(toJSON).toHaveBeenCalledTimes(1);
});
