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
  onSelect: (tab: DesktopChatTab) => void;
};

type ChatCycle = { items: ActiveChatItem[]; index: number };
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
      if (current && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancel();
        return;
      }
      if (
        event.key !== "Tab" ||
        !event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.isComposing ||
        event.defaultPrevented ||
        !latest.current.machineActive() ||
        anotherModalIsOpen()
      ) return;

      const items = current?.items ?? latest.current.items;
      if (!items.length) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;

      const currentIndex = current?.index ?? items.findIndex(item => item.id === latest.current.activeId);
      const step = event.shiftKey ? -1 : 1;
      const index = currentIndex < 0
        ? event.shiftKey ? items.length - 1 : 0
        : (currentIndex + step + items.length) % items.length;
      const next = { items, index };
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
      if (event.key !== "Control" || event.ctrlKey || !cycle.current) return;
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
  const { items, index } = view.cycle;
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
          aria-activedescendant={`${id}-${index}`}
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
        <div className="active-chat-switcher-hint">Release Ctrl to switch · Esc to cancel</div>
      </ModalShell>
    </div>
  );
}
