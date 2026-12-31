// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatTabStrip } from "./ChatTabStrip";
import type { DesktopChatTab } from "@app/hooks/useDesktopChatTabs";

afterEach(cleanup);

const firstTab: DesktopChatTab = {
  kind: "chat",
  id: "first",
  workspaceId: "project",
  threadId: "first-thread",
  title: "Plan changes",
  workspaceName: "Project",
};
const secondTab = {
  ...firstTab,
  id: "second",
  threadId: "second-thread",
  title: "Review patch",
};

describe("ChatTabStrip", () => {
  it("distinguishes the current chat and routes select, close, and new chat separately", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const onNewChat = vi.fn();
    render(
      <ChatTabStrip
        tabs={[firstTab, secondTab]}
        activeTabId={firstTab.id}
        onSelect={onSelect}
        onClose={onClose}
        onNewChat={onNewChat}
      />,
    );

    const selectSecond = screen.getByRole("button", { name: secondTab.title });
    const closeFirst = screen.getByRole("button", { name: "Close Plan changes" });
    expect(screen.getByRole("button", { name: firstTab.title, current: true })).toBeTruthy();

    fireEvent.click(closeFirst);
    expect(onClose).toHaveBeenCalledWith(firstTab);
    expect(onSelect).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(selectSecond);

    fireEvent.click(selectSecond);
    fireEvent.click(screen.getByRole("button", { name: "New chat tab" }));
    expect(onSelect).toHaveBeenCalledWith(secondTab);
    expect(onNewChat).toHaveBeenCalledOnce();
  });
});

it("targets the clicked tab from the context menu and the current one from the toolbar", () => {
  const close = vi.fn();
  const select = vi.fn();
  const {container} = render(<ChatTabStrip tabs={[firstTab, secondTab]} activeTabId="first"
    onSelect={select} onClose={close} onNewChat={null} />);
  fireEvent.contextMenu(container.querySelectorAll(".chat-tab-select")[1]);
  fireEvent.click(screen.getByRole("menuitem", {name: "Close Other Tabs"}));
  expect(close).toHaveBeenCalledWith(secondTab, "others");
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Tab actions" }));
  fireEvent.click(screen.getByRole("menuitem", {name: "Close All Tabs"}));
  expect(close).toHaveBeenCalledWith(firstTab, "all");
});

it("chooses a project before creating a draft from the plus menu", () => {
  const onNewChat = vi.fn();
  const onChooseProject = vi.fn();
  render(<ChatTabStrip tabs={[]} activeTabId={null} onSelect={vi.fn()} onClose={vi.fn()}
    onNewChat={onNewChat} onChooseProject={onChooseProject} />);
  const button = screen.getByRole("button", { name: "New chat tab" });
  fireEvent.contextMenu(button);
  fireEvent.keyDown(window, { metaKey: true, altKey: true, code: "KeyT" });
  expect(onChooseProject).toHaveBeenCalledTimes(2);
  expect(onNewChat).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(onNewChat).toHaveBeenCalledTimes(1);
});
