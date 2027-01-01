import { useMachineActive } from "../hooks/machineSession";
import { useEffect, useRef, useState } from "react";
import CircleDot from "lucide-react/dist/esm/icons/circle-dot";
import Folder from "lucide-react/dist/esm/icons/folder";
import MessageSquare from "lucide-react/dist/esm/icons/message-square";
import Plus from "lucide-react/dist/esm/icons/plus";
import X from "lucide-react/dist/esm/icons/x";
import Ellipsis from "lucide-react/dist/esm/icons/ellipsis";
import { useDismissibleMenu } from "@app/hooks/useDismissibleMenu";
import type { DesktopChatTab, TabCloseMode } from "@app/hooks/useDesktopChatTabs";

type ChatTabStripProps = {
  hidden?: boolean;
  tabs: DesktopChatTab[];
  activeTabId: string | null;
  onSelect: (tab: DesktopChatTab) => void;
  onClose: (tab: DesktopChatTab, mode?: TabCloseMode) => void;
  onForkThread?: (workspaceId: string, threadId: string) => void;
  onChooseProject?: (button: HTMLButtonElement | null) => void;
  onNewChat: (() => void) | null;
};

export function ChatTabStrip({
  hidden,
  tabs,
  activeTabId,
  onSelect,
  onClose,
  onForkThread,
  onChooseProject,
  onNewChat,
}: ChatTabStripProps) {
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const target = menu && tabs.find(tab => tab.id === menu.id);
  const current = tabs.find(tab => tab.id === activeTabId) ?? tabs[0];
  useDismissibleMenu({ isOpen: !!menu, containerRef: menuRef, onClose: () => setMenu(null) });
  const activeTabRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const isActiveMachine = useMachineActive();
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      const button = addButtonRef.current;
      if (!isActiveMachine() || event.defaultPrevented || event.repeat ||
          !(event.metaKey || event.ctrlKey) || event.shiftKey || event.code !== "KeyT" ||
          document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      if (event.altKey || !onNewChat) onChooseProject?.(button);
      else onNewChat();
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [isActiveMachine, onChooseProject, onNewChat]);
  const visibleActiveTabId = tabs.find((tab) => tab.id === activeTabId)?.id;

  useEffect(() => {
    activeTabRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [visibleActiveTabId]);

  if (hidden) return null;

  return (
    <div className="chat-tabs" role="group" aria-label="Open chats" data-tauri-drag-region>
      <div className="chat-tabs-list" ref={listRef} data-tauri-drag-region="false">
        {tabs.map((tab, index) => {
          const isActive = tab.id === activeTabId;
          const Icon = tab.isRunning ? CircleDot : tab.kind === "workspace" ? Folder : MessageSquare;
          return (
            <div
              key={tab.id}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenu({ id: tab.id, x: event.clientX, y: event.clientY });
              }}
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
        title={onNewChat ? "New chat · Right-click to choose project" : "Select a project to start a chat"}
        disabled={!onNewChat && !onChooseProject}
        onClick={event => {
          if (onNewChat && !event.shiftKey) onNewChat();
          else onChooseProject?.(event.currentTarget);
        }}
        onContextMenu={event => {
          if (!onChooseProject) return;
          event.preventDefault();
          onChooseProject(event.currentTarget);
        }}
      >
        <Plus size={16} aria-hidden />
      </button>
      <div ref={menuRef} className="chat-tab-actions" data-tauri-drag-region="false">
        <button type="button" className="chat-tabs-add" aria-label="Tab actions"
          aria-haspopup="menu" aria-expanded={!!target}
          disabled={!tabs.some(tab => tab.kind !== "workspace")}
          onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect();
            setMenu(menu || !current ? null : { id: current.id, x: rect.right - 178, y: rect.bottom + 4 });
          }}>
          <Ellipsis size={16} aria-hidden />
        </button>
        {target && menu && (
          <div role="menu" aria-label="Tab actions" className="chat-tab-popup"
            style={{ left: Math.max(6, Math.min(menu.x, window.innerWidth - 184)), top: menu.y }}>
            {target.threadId && onForkThread && (
              <button type="button" role="menuitem" onClick={() => {
                setMenu(null);
                if (target.threadId) onForkThread(target.workspaceId, target.threadId);
              }}>Fork</button>
            )}
            {(["current", "others", "all"] as const).map((mode, index) => (
              <button key={mode} type="button" role="menuitem"
                disabled={mode === "current" ? target.kind === "workspace" :
                  !tabs.some(tab => tab.kind !== "workspace" && (mode === "all" || tab.id !== target.id))}
                onClick={() => {
                  setMenu(null);
                  onClose(target, mode);
                }}>
                {["Close Tab", "Close Other Tabs", "Close All Tabs"][index]}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
