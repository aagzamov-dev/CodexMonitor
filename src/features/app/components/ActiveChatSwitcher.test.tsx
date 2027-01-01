// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MachineGuard } from "@app/hooks/machineSession";
import { ActiveChatSwitcher, type ActiveChatItem } from "./ActiveChatSwitcher";

const chats: ActiveChatItem[] = [
  { id: "first", workspaceId: "one", workspaceName: "Project one", threadId: "first", title: "First chat", kind: "chat", activity: "running" },
  { id: "second", workspaceId: "two", workspaceName: "Project two", threadId: "second", title: "Second chat", kind: "chat", activity: "unread" },
  { id: "draft:third", workspaceId: "one", workspaceName: "Project one", threadId: null, draftId: "third", title: "Draft chat", kind: "draft", activity: "draft" },
];

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function tab(shiftKey = false) {
  fireEvent.keyDown(window, { key: "Tab", ctrlKey: true, shiftKey });
}

function releaseControl() {
  fireEvent.keyUp(window, { key: "Control" });
}

function waitForPopup() {
  act(() => vi.advanceTimersByTime(180));
  return screen.getByRole("dialog", { name: "Active chats" });
}

it("activates the previous chat on Ctrl release without flashing a popup", () => {
  const select = vi.fn();
  render(<ActiveChatSwitcher items={chats} activeId="first" onSelect={select} />);
  tab();
  expect(select).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  releaseControl();
  expect(select).toHaveBeenCalledExactlyOnceWith(chats[1]);
  act(() => vi.runAllTimers());
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("keeps its original order while Control is held and cycles both ways", () => {
  const select = vi.fn();
  const props = { activeId: "first", onSelect: select };
  const view = render(<ActiveChatSwitcher items={chats} {...props} />);
  tab();
  const dialog = waitForPopup();
  expect(within(dialog).getByRole("option", { selected: true }).textContent).toContain("Second chat");
  view.rerender(<ActiveChatSwitcher items={[chats[2], chats[0], chats[1]]} {...props} />);
  tab();
  expect(within(dialog).getByRole("option", { selected: true }).textContent).toContain("Draft chat");
  tab(true);
  expect(within(dialog).getByRole("option", { selected: true }).textContent).toContain("Second chat");
  releaseControl();
  expect(select).toHaveBeenCalledExactlyOnceWith(chats[1]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("cancels on Escape or blur and lets the next switch start normally", () => {
  const select = vi.fn();
  render(<ActiveChatSwitcher items={chats} activeId={null} onSelect={select} />);
  tab();
  waitForPopup();
  fireEvent.keyDown(window, { key: "Escape", ctrlKey: true });
  releaseControl();
  expect(screen.queryByRole("dialog")).toBeNull();
  tab();
  fireEvent.blur(window);
  releaseControl();
  expect(select).not.toHaveBeenCalled();
  tab(true);
  releaseControl();
  expect(select).toHaveBeenCalledExactlyOnceWith(chats[2]);
});

it("keeps the current draft when its highlighted target disappears", () => {
  const select = vi.fn();
  const props = { activeId: "draft:third", onSelect: select };
  const view = render(<ActiveChatSwitcher items={chats} {...props} />);
  tab();
  view.rerender(<ActiveChatSwitcher items={chats.slice(1)} {...props} />);
  releaseControl();
  expect(select).not.toHaveBeenCalled();
});

it("ignores Control+Tab while a modal is open and cancels when the machine changes", () => {
  const select = vi.fn();
  const guard = { active: true };
  const view = render(<MachineGuard.Provider value={guard}>
    <ActiveChatSwitcher items={chats} activeId="first" onSelect={select} />
    <div role="dialog" aria-modal="true" aria-label="Settings" />
  </MachineGuard.Provider>);
  tab();
  releaseControl();
  view.rerender(<MachineGuard.Provider value={guard}>
    <ActiveChatSwitcher items={chats} activeId="first" onSelect={select} />
  </MachineGuard.Provider>);
  tab();
  waitForPopup();
  guard.active = false;
  releaseControl();
  expect(select).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("restores composer focus after cancelling with a visible popup", () => {
  const select = vi.fn();
  render(<>
    <textarea aria-label="Composer" defaultValue="Unsent text" />
    <ActiveChatSwitcher items={chats} activeId="first" onSelect={select} />
  </>);
  const composer = screen.getByRole("textbox", { name: "Composer" });
  composer.focus();
  tab();
  const popup = waitForPopup();
  expect(document.activeElement).toBe(within(popup).getByRole("listbox"));
  fireEvent.keyDown(document.activeElement!, { key: "Escape", ctrlKey: true });
  expect(document.activeElement).toBe(composer);
  expect(composer).toHaveProperty("value", "Unsent text");
  expect(select).not.toHaveBeenCalled();
});

it("keeps the menu open on modifier release, wraps with arrows and selects only on Enter", () => {
  const select = vi.fn();
  render(<ActiveChatSwitcher items={chats} activeId="first" onSelect={select} menuShortcut="ctrl+j" />);
  fireEvent.keyDown(window, { key: "j", ctrlKey: true });
  releaseControl();
  const menu = screen.getByRole("dialog");
  fireEvent.keyDown(window, { key: "ArrowUp" });
  expect(within(menu).getByRole("option", { selected: true }).textContent).toContain("Draft chat");
  fireEvent.keyDown(window, { key: "ArrowDown" });
  fireEvent.keyDown(window, { key: "ArrowDown", repeat: true });
  expect(select).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Enter" });
  expect(select).toHaveBeenCalledExactlyOnceWith(chats[1]);
});

it("allows clearing both cycle shortcuts and cancelling the standalone menu", () => {
  const select = vi.fn();
  render(<ActiveChatSwitcher items={chats} activeId="first" onSelect={select}
    nextShortcut={null} previousShortcut={null} menuShortcut="ctrl+j" />);
  tab();
  releaseControl();
  tab(true);
  releaseControl();
  fireEvent.keyDown(window, { key: "j", ctrlKey: true });
  expect(screen.getByRole("dialog")).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  act(() => vi.runAllTimers());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(select).not.toHaveBeenCalled();
});

it("commits a remapped shortcut on its primary modifier release", () => {
  const select = vi.fn();
  render(<ActiveChatSwitcher items={chats} activeId="first" onSelect={select}
    nextShortcut="alt+j" previousShortcut="alt+shift+j" />);
  tab();
  releaseControl();
  fireEvent.keyDown(window, { key: "j", altKey: true, shiftKey: true });
  fireEvent.keyUp(window, { key: "Shift", altKey: true });
  expect(select).not.toHaveBeenCalled();
  fireEvent.keyUp(window, { key: "Alt" });
  expect(select).toHaveBeenCalledExactlyOnceWith(chats[2]);
});

it.each(["Enter", "ArrowUp", "Escape"])("honors repeated Ctrl+%s before menu navigation", key => {
  const select = vi.fn();
  render(<ActiveChatSwitcher items={chats} activeId="first" onSelect={select}
    nextShortcut={`ctrl+${key.toLowerCase()}`} />);
  fireEvent.keyDown(window, { key, ctrlKey: true });
  waitForPopup();
  fireEvent.keyDown(window, { key, ctrlKey: true });
  expect(select).not.toHaveBeenCalled();
  releaseControl();
  expect(select).toHaveBeenCalledExactlyOnceWith(chats[2]);
});
