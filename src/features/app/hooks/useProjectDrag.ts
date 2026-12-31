import { useEffect, useRef, useState } from "react";
import type { HTMLAttributes, PointerEvent } from "react";

type Drag = {
  button: HTMLButtonElement;
  pointer: number;
  startX: number;
  startY: number;
  groupId: string | null;
  count: number;
  y: number;
  active: boolean;
  frame?: number;
};

export function useProjectDrag(move?: (groupId: string | null, source: number, destination: number) => void) {
  const enabled = Boolean(move);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const [marker, setMarker] = useState<{ groupId: string | null; slot: number } | null>(null);

  function cancel() {
    const current = drag.current;
    if (current?.frame !== undefined) cancelAnimationFrame(current.frame);
    drag.current = null;
    setMarker(null);
  }

  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") cancel();
    }
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, [enabled]);

  function insertion(current: Drag) {
    const group = current.button.closest(".workspace-card")?.parentElement;
    if (!group) return null;
    const rows = group.querySelectorAll<HTMLElement>(":scope > .workspace-card > .workspace-row");
    if (rows.length !== current.count) return null;
    for (let index = 0; index < rows.length; index++) {
      const rect = rows[index].getBoundingClientRect();
      if (current.y < rect.top + rect.height / 2) return { groupId: current.groupId, slot: index };
    }
    return { groupId: current.groupId, slot: rows.length };
  }

  function showInsertion(current: Drag) {
    const next = insertion(current);
    setMarker(previous => previous?.groupId === next?.groupId && previous?.slot === next?.slot
      ? previous : next);
  }

  function scroll(current: Drag) {
    const body = current.button.closest<HTMLElement>(".sidebar-body");
    if (!body || drag.current !== current) return;
    const { top, bottom } = body.getBoundingClientRect();
    const speed = current.y < top + 32 ? -10 : current.y > bottom - 32 ? 10 : 0;
    if (speed) {
      body.scrollTop += speed;
      showInsertion(current);
    }
    current.frame = requestAnimationFrame(() => scroll(current));
  }

  function buttonProps(groupId: string | null, index: number, count: number): HTMLAttributes<HTMLButtonElement> | undefined {
    if (!move || count < 2) return;
    return {
      "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown",
      onKeyDown(event) {
        if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        event.preventDefault();
        move(groupId, index, index + (event.key === "ArrowUp" ? -1 : 1));
        event.currentTarget.focus();
      },
      onPointerDown(event) {
        suppressClick.current = false;
        if (event.button !== 0 || event.pointerType === "touch") return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          button: event.currentTarget, pointer: event.pointerId, groupId, count,
          startX: event.clientX, startY: event.clientY, y: event.clientY, active: false,
        };
      },
      onPointerMove(event: PointerEvent<HTMLButtonElement>) {
        const current = drag.current;
        if (!current || current.pointer !== event.pointerId) return;
        current.y = event.clientY;
        if (!current.active) {
          if (Math.hypot(event.clientX - current.startX, current.y - current.startY) < 5) return;
          current.active = true;
          suppressClick.current = true;
          scroll(current);
        }
        showInsertion(current);
      },
      onPointerUp(event) {
        const current = drag.current;
        if (!current || current.pointer !== event.pointerId) return;
        if (current.active) {
          current.y = event.clientY;
          const slot = insertion(current)?.slot;
          if (slot !== undefined) move(groupId, index, slot > index ? slot - 1 : slot);
        }
        cancel();
      },
      onLostPointerCapture: cancel,
      onPointerCancel: cancel,
      onClickCapture(event) {
        if (suppressClick.current && event.detail !== 0) {
          event.stopPropagation();
          suppressClick.current = false;
        }
      },
    };
  }

  return { marker, buttonProps };
}
