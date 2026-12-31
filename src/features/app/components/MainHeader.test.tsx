// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MainHeader } from "./MainHeader";

afterEach(cleanup);

it("copies context by default, supports full thread with Shift and tucks launch scripts away", async () => {
  const onCopyThread = vi.fn();
  render(<MainHeader
    workspace={{ id: "one", name: "Project", path: "/project", connected: true, settings: { sidebarCollapsed: false } }}
    openTargets={[]} openAppIconById={{}} selectedOpenAppId="" onSelectOpenAppId={vi.fn()}
    branchName="" branches={[]} onCheckoutBranch={vi.fn()} onCreateBranch={vi.fn()}
    onToggleTerminal={vi.fn()} isTerminalOpen={false} canCopyThread onCopyThread={onCopyThread}
    onRunLaunchScript={vi.fn()} onOpenLaunchScriptEditor={vi.fn()} onCloseLaunchScriptEditor={vi.fn()}
    onLaunchScriptDraftChange={vi.fn()} onSaveLaunchScript={vi.fn()}
  />);
  expect(screen.queryByRole("button", { name: "Set launch script" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Launch scripts" }));
  expect(screen.getByRole("button", { name: "Set launch script" })).toBeTruthy();
  const copy = screen.getByRole("button", { name: "Copy context" });
  await act(async () => {
    fireEvent.click(copy);
    fireEvent.click(copy, { shiftKey: true });
  });
  expect(onCopyThread.mock.calls).toEqual([[false], [true]]);
});
