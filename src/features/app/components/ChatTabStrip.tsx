import { useEffect, useRef } from "react";
import CircleDot from "lucide-react/dist/esm/icons/circle-dot";
import Folder from "lucide-react/dist/esm/icons/folder";
import MessageSquare from "lucide-react/dist/esm/icons/message-square";
import Plus from "lucide-react/dist/esm/icons/plus";
import X from "lucide-react/dist/esm/icons/x";
import type { DesktopChatTab } from "@app/hooks/useDesktopChatTabs";

type ChatTabStripProps = {
  tabs: DesktopChatTab[];
  activeTabId: string | null;
  onSelect: (tab: DesktopChatTab) => void;
  onClose: (tab: DesktopChatTab) => void;
  onNewChat: (() => void) | null;
};

export function ChatTabStrip({
  tabs,
  activeTabId,
  onSelect,
  onClose,
  onNewChat,
}: ChatTabStripProps) {
  const activeTabRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const visibleActiveTabId = tabs.find((tab) => tab.id === activeTabId)?.id;

  useEffect(() => {
    activeTabRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [visibleActiveTabId]);

  return (
    <div className="chat-tabs" role="group" aria-label="Open chats" data-tauri-drag-region>
      <div className="chat-tabs-list" ref={listRef} data-tauri-drag-region="false">
        {tabs.map((tab, index) => {
          const isActive = tab.id === activeTabId;
          const Icon = tab.isRunning ? CircleDot : tab.kind === "workspace" ? Folder : MessageSquare;
          return (
            <div
              key={tab.id}
              ref={isActive ? activeTabRef : undefined}
              className={`chat-tab${isActive ? " is-active" : ""}`}
            >
              <button
                type="button"
                className="chat-tab-select"
                aria-current={isActive || undefined}
                aria-label={tab.isRunning ? `${tab.title} (running)` : undefined}
                title={tab.kind === "workspace" ? tab.title : `${tab.title} · ${tab.workspaceName}`}
                onClick={() => onSelect(tab)}
              >
                <Icon size={13} className={tab.isRunning ? "chat-tab-running" : undefined} aria-hidden />
                <span>{tab.title}</span>
              </button>
              {tab.kind !== "workspace" && (
                <button
                  type="button"
                  className="chat-tab-close"
                  aria-label={`Close ${tab.title}`}
                  title={`Close ${tab.title}`}
                  onClick={(event) => {
                    if (event.detail === 0) {
                      const selectors = listRef.current?.querySelectorAll<HTMLButtonElement>(
                        ".chat-tab-select",
                      );
                      (selectors?.[index + 1] ?? selectors?.[index - 1] ?? addButtonRef.current)
                        ?.focus();
                    }
                    onClose(tab);
                  }}
                >
                  <X size={12} aria-hidden />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <button
        ref={addButtonRef}
        type="button"
        className="chat-tabs-add"
        aria-label="New chat tab"
        title={onNewChat ? "New chat" : "Select a project to start a chat"}
        disabled={!onNewChat}
        onClick={onNewChat ?? undefined}
      >
        <Plus size={16} aria-hidden />
      </button>
    </div>
  );
}
