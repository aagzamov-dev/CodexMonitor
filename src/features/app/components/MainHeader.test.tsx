// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { WorkspaceLaunchScriptsState } from "../hooks/useWorkspaceLaunchScripts";
import { MainHeader } from "./MainHeader";

afterEach(cleanup);

it("copies context by default, supports full thread with Shift and exposes launch setup", async () => {
  const onCopyThread = vi.fn();
  const openEditor = vi.fn();
  render(<MainHeader
    workspace={{ id: "one", name: "Project", path: "/project", connected: true, settings: { sidebarCollapsed: false } }}
    openTargets={[]} openAppIconById={{}} selectedOpenAppId="" onSelectOpenAppId={vi.fn()}
    branchName="" branches={[]} onCheckoutBranch={vi.fn()} onCreateBranch={vi.fn()}
    onToggleTerminal={vi.fn()} isTerminalOpen={false} canCopyThread onCopyThread={onCopyThread}
    onRunLaunchScript={vi.fn()} onOpenLaunchScriptEditor={openEditor} onCloseLaunchScriptEditor={vi.fn()}
    onLaunchScriptDraftChange={vi.fn()} onSaveLaunchScript={vi.fn()}
  />);
  fireEvent.click(screen.getByRole("button", { name: "Set launch script" }));
  expect(openEditor).toHaveBeenCalledOnce();
  const copy = screen.getByRole("button", { name: "Copy context" });
  await act(async () => {
    fireEvent.click(copy);
    fireEvent.click(copy, { shiftKey: true });
  });
  expect(onCopyThread.mock.calls).toEqual([[false], [true]]);
});

it("keeps the full cached branch in the tooltip while checkout is disabled", () => {
  const branch = "feature/personal-message-hashtags";
  render(<MainHeader
    workspace={{ id: "one", name: "Project", path: "/project", connected: true, settings: { sidebarCollapsed: false } }}
    openTargets={[]} openAppIconById={{}} selectedOpenAppId="" onSelectOpenAppId={vi.fn()}
    branchName={branch} branchVerified={false} branches={[]} onCheckoutBranch={vi.fn()} onCreateBranch={vi.fn()}
    onToggleTerminal={vi.fn()} isTerminalOpen={false} canCopyThread onCopyThread={vi.fn()}
    onRunLaunchScript={vi.fn()} onOpenLaunchScriptEditor={vi.fn()} onCloseLaunchScriptEditor={vi.fn()}
    onLaunchScriptDraftChange={vi.fn()} onSaveLaunchScript={vi.fn()}
  />);
  const button = screen.getByRole("button", { name: branch });
  expect(button.getAttribute("title")).toBe(branch);
  expect(button.hasAttribute("disabled")).toBe(true);
});

it("runs the default script directly and opens its editor on right click", () => {
  const run = vi.fn();
  const edit = vi.fn();
  render(<MainHeader
    workspace={{ id: "one", name: "Project", path: "/project", connected: true, settings: { sidebarCollapsed: false } }}
    openTargets={[]} openAppIconById={{}} selectedOpenAppId="" onSelectOpenAppId={vi.fn()}
    branchName="" branches={[]} onCheckoutBranch={vi.fn()} onCreateBranch={vi.fn()}
    onToggleTerminal={vi.fn()} isTerminalOpen={false} launchScript="npm start"
    onRunLaunchScript={run} onOpenLaunchScriptEditor={edit} onCloseLaunchScriptEditor={vi.fn()}
    onLaunchScriptDraftChange={vi.fn()} onSaveLaunchScript={vi.fn()}
  />);
  const play = screen.getByRole("button", { name: "Run launch script" });
  fireEvent.click(play);
  fireEvent.contextMenu(play);
  expect(run).toHaveBeenCalledOnce();
  expect(edit).toHaveBeenCalledOnce();
});

it("offers additional scripts from Play and closes the chooser after running", () => {
  const run = vi.fn();
  const edit = vi.fn();
  const scripts: WorkspaceLaunchScriptsState = {
    launchScripts: [{ id: "test", script: "npm test", icon: "test", label: "Tests" }],
    editorOpenId: null, draftScript: "", draftIcon: "play", draftLabel: "",
    newEditorOpen: false, newDraftScript: "", newDraftIcon: "play", newDraftLabel: "",
    newError: null, isSaving: false, error: null, errorById: {},
    onRunScript: vi.fn(), onOpenEditor: vi.fn(), onCloseEditor: vi.fn(),
    onDraftScriptChange: vi.fn(), onDraftIconChange: vi.fn(), onDraftLabelChange: vi.fn(),
    onSaveScript: vi.fn(), onDeleteScript: vi.fn(), onOpenNew: vi.fn(), onCloseNew: vi.fn(),
    onNewDraftScriptChange: vi.fn(), onNewDraftIconChange: vi.fn(), onNewDraftLabelChange: vi.fn(),
    onCreateNew: vi.fn(),
  };
  render(<MainHeader
    workspace={{ id: "one", name: "Project", path: "/project", connected: true, settings: { sidebarCollapsed: false } }}
    openTargets={[]} openAppIconById={{}} selectedOpenAppId="" onSelectOpenAppId={vi.fn()}
    branchName="" branches={[]} onCheckoutBranch={vi.fn()} onCreateBranch={vi.fn()}
    onToggleTerminal={vi.fn()} isTerminalOpen={false} launchScript="npm start" launchScriptsState={scripts}
    onRunLaunchScript={run} onOpenLaunchScriptEditor={edit} onCloseLaunchScriptEditor={vi.fn()}
    onLaunchScriptDraftChange={vi.fn()} onSaveLaunchScript={vi.fn()}
  />);
  const play = screen.getByRole("button", { name: "Launch scripts" });
  fireEvent.click(play);
  fireEvent.click(screen.getByRole("button", { name: "Tests" }));
  expect(scripts.onRunScript).toHaveBeenCalledWith("test");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.contextMenu(play);
  expect(edit).toHaveBeenCalledOnce();
  expect(run).not.toHaveBeenCalled();
});
