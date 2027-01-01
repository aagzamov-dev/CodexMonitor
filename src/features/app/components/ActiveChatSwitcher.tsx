import { matchesShortcut } from "@utils/shortcuts";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useMachineActive } from "@app/hooks/machineSession";
import type { DesktopChatTab } from "@app/hooks/useDesktopChatTabs";
import { ModalShell } from "@/features/design-system/components/modal/ModalShell";
import "@/styles/active-chat-switcher.css";

export type ActiveChatItem = DesktopChatTab & {
  activity: "running" | "waiting" | "unread" | "draft" | "recent" | "pinned";
};

type ActiveChatSwitcherProps = {
  items: ActiveChatItem[];
  activeId: string | null;
  nextShortcut?: string | null;
  previousShortcut?: string | null;
  menuShortcut?: string | null;
  onSelect: (tab: DesktopChatTab) => void;
};

type ChatCycle = {
  items: ActiveChatItem[];
  index: number;
  release: "Control" | "Meta" | "Alt" | null;
};
type SwitcherView = { cycle: ChatCycle; closing: boolean };

const SHOW_DELAY_MS = 130;
const CLOSE_DURATION_MS = 160;
const activityLabels: Record<ActiveChatItem["activity"], string> = {
  running: "Working",
  waiting: "Needs input",
  unread: "Unread",
  draft: "Draft",
  recent: "Completed",
  pinned: "Pinned",
};

function anotherModalIsOpen() {
  return Boolean(document.querySelector('[aria-modal="true"]:not(.active-chat-switcher)'));
}

export function ActiveChatSwitcher(props: ActiveChatSwitcherProps) {
  const machineActive = useMachineActive();
  const latest = useRef({ ...props, machineActive });
  const cycle = useRef<ChatCycle | null>(null);
  const showTimer = useRef<number | undefined>(undefined);
  const closeTimer = useRef<number | undefined>(undefined);
  const visible = useRef(false);
  const [view, setView] = useState<SwitcherView | null>(null);
  const id = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const currentRow = useRef<HTMLDivElement>(null);
  const open = Boolean(view && !view.closing);

  useLayoutEffect(() => {
    latest.current = { ...props, machineActive };
  });

  useLayoutEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    returnFocus.current = previous instanceof HTMLElement ? previous : null;
    listRef.current?.focus({ preventScroll: true });
  }, [open]);

  useLayoutEffect(() => {
    if (open) currentRow.current?.scrollIntoView?.({ block: "nearest" });
  }, [open, view?.cycle.index]);

  const finish = useCallback((idToSelect?: string) => {
    if (!cycle.current) return;
    cycle.current = null;
    window.clearTimeout(showTimer.current);
    if (visible.current) {
      visible.current = false;
      if (document.activeElement === listRef.current && returnFocus.current?.isConnected) {
        returnFocus.current.focus({ preventScroll: true });
      }
      returnFocus.current = null;
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
        setView(null);
      } else {
        setView(previous => previous && { ...previous, closing: true });
        closeTimer.current = window.setTimeout(() => setView(null), CLOSE_DURATION_MS);
      }
    }
    if (!idToSelect || !latest.current.machineActive() || anotherModalIsOpen()) return;
    const { items, activeId, onSelect } = latest.current;
    const selected = items.find(item => item.id === idToSelect);
    if (selected && selected.id !== activeId) onSelect(selected);
  }, []);

  // Chat updates can change the eventual destination without reordering an open popup.
  useEffect(() => {
    const cancel = () => finish();
    function keydown(event: KeyboardEvent) {
      const current = cycle.current;
      const { items: liveItems, activeId, machineActive, nextShortcut = "ctrl+tab",
        previousShortcut = "ctrl+shift+tab", menuShortcut } = latest.current;
      if (event.isComposing || event.defaultPrevented || !machineActive()) return;
      if (!current && !event.ctrlKey && !event.metaKey && !event.altKey) return;

      const items = current?.items ?? liveItems;
      const menu = matchesShortcut(event, menuShortcut);
      const forward = matchesShortcut(event, nextShortcut);
      const backward = matchesShortcut(event, previousShortcut);
      const navigate = current && !menu && !forward && !backward;
      const arrow = navigate && (event.key === "ArrowDown" || event.key === "ArrowUp");
      const command = navigate && ["Escape", "Enter", "Tab"].includes(event.key);
      if (!arrow && !command && !menu && !forward && !backward) return;
      if ((!items.length && !menu && !current) || anotherModalIsOpen()) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat && !arrow) return;
      if (navigate && event.key === "Escape") return cancel();
      if (navigate && event.key === "Enter") return finish(items[current.index]?.id);
      if (menu) {
        if (current?.release === null) return cancel();
        window.clearTimeout(showTimer.current);
        window.clearTimeout(closeTimer.current);
        const index = current?.index ?? Math.max(0, items.findIndex(item => item.id === activeId));
        cycle.current = { items, index, release: null };
        visible.current = true;
        setView({ cycle: cycle.current, closing: false });
        return;
      }
      if (!items.length || (!arrow && !forward && !backward)) return;
      const currentIndex = current?.index ?? items.findIndex(item => item.id === activeId);
      const step = arrow ? (event.key === "ArrowUp" ? -1 : 1) : backward ? -1 : 1;
      const index = currentIndex < 0
        ? step < 0 ? items.length - 1 : 0
        : (currentIndex + step + items.length) % items.length;
      const release = current ? current.release : event.ctrlKey ? "Control" : event.metaKey ? "Meta" : "Alt";
      const next: ChatCycle = { items, index, release };
      cycle.current = next;

      if (visible.current) {
        setView({ cycle: next, closing: false });
      } else if (!current) {
        window.clearTimeout(closeTimer.current);
        setView(null);
        showTimer.current = window.setTimeout(() => {
          if (!cycle.current) return;
          if (!latest.current.machineActive() || anotherModalIsOpen()) {
            cancel();
            return;
          }
          visible.current = true;
          setView({ cycle: cycle.current, closing: false });
        }, SHOW_DELAY_MS);
      }
    }
    function keyup(event: KeyboardEvent) {
      const release = cycle.current?.release;
      if (!cycle.current || !release || event.key !== release || event.getModifierState(release)) return;
      const { items, index } = cycle.current;
      finish(items[index]?.id);
    }
    function visibilityChanged() {
      if (document.hidden) cancel();
    }

    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", keyup, true);
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("keyup", keyup, true);
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.clearTimeout(showTimer.current);
      window.clearTimeout(closeTimer.current);
    };
  }, [finish]);

  if (!view) return null;
  const { items, index, release } = view.cycle;
  const modifier = release === "Control" ? "Ctrl" : release === "Meta" ? "Cmd" : "Alt";
  return (
    <div aria-hidden={view.closing || undefined}>
      <ModalShell
        ariaLabel="Active chats"
        className={`active-chat-switcher${view.closing ? " is-closing" : ""}`}
        onBackdropClick={() => finish()}
      >
        <div className="active-chat-switcher-header">
          <span className="ds-modal-title">Active chats</span>
          <span className="active-chat-switcher-count">{items.length}</span>
        </div>
        <div
          ref={listRef}
          className="active-chat-switcher-list"
          tabIndex={-1}
          role="listbox"
          aria-label="Chats"
          aria-activedescendant={items.length ? `${id}-${index}` : undefined}
        >
          {items.map((item, row) => (
            <div
              key={item.id}
              ref={row === index ? currentRow : undefined}
              id={`${id}-${row}`}
              className="active-chat-switcher-row"
              role="option"
              aria-selected={row === index}
              onClick={() => finish(item.id)}
            >
              <span className="active-chat-switcher-chat">
                <span className="active-chat-switcher-name">{item.title}</span>
                <span className="active-chat-switcher-project">{item.workspaceName}</span>
              </span>
              <span className={`active-chat-switcher-activity is-${item.activity}`}>
                {activityLabels[item.activity]}
              </span>
            </div>
          ))}
        </div>
        {!items.length && <div className="active-chat-switcher-empty">No active chats. Pin a chat or start a draft to see it here.</div>}
        <div className="active-chat-switcher-hint">
          {items.length > 0 && (release ? (
            <span>Release <kbd>{modifier}</kbd> to switch</span>
          ) : (
            <>
              <span><kbd>↑</kbd> <kbd>↓</kbd> Navigate</span>
              <span><kbd>Enter</kbd> Switch</span>
            </>
          ))}
          <span><kbd>Esc</kbd> Cancel</span>
        </div>
      </ModalShell>
    </div>
  );
}
