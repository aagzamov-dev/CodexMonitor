// @vitest-environment jsdom

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ChatTabStrip } from "./ChatTabStrip";
import type { DesktopChatTab } from "@app/hooks/useDesktopChatTabs";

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
