import { describe, expect, it } from "vitest";
import { buildThreadSummaryFromThread } from "./threadSummary";

describe("Codex conversation titles", () => {
  it.each([
    [" Original ", undefined, "Original"],
    ["Fork", undefined, "Fork"],
    ["  ", undefined, "Shared prompt"],
    ["Fork", "My label", "My label"],
  ])("selects the title for %s with local label %s", (name, local, expected) => {
    const summary = buildThreadSummaryFromThread({
      workspaceId: "project",
      thread: { id: "chat", name, preview: "Shared prompt" },
      fallbackIndex: 0,
      getCustomName: () => local,
    });
    expect(summary?.name).toBe(expected);
  });
});
