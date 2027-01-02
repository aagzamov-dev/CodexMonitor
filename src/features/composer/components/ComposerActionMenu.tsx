import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { useMenuController } from "@app/hooks/useMenuController";
import { MenuTrigger, PopoverSurface } from "../../design-system/components/popover/PopoverPrimitives";

type ComposerActionMenuProps = {
  label: string;
  children: (close: () => void) => ReactNode;
  trigger: ReactNode;
  disabled: boolean;
  className?: string;
  popupRole?: "menu" | "dialog";
};

const menuItems = '[role^="menuitem"]:not(:disabled)';

export function ComposerActionMenu({
  label,
  children,
  trigger,
  disabled,
  className,
  popupRole = "menu",
}: ComposerActionMenuProps) {
  const { isOpen, containerRef, close, toggle } = useMenuController({ closeOnEscape: false });
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const visible = isOpen && !disabled;

  useEffect(() => {
    if (disabled) {
      close();
    }
  }, [disabled, close]);

  useEffect(() => {
    if (!visible) return;
    const surface = popoverRef.current;
    const target = popupRole === "dialog"
      ? surface?.querySelector("input") ?? surface?.querySelector("button")
      : surface?.querySelector<HTMLElement>(menuItems);
    target?.focus();
  }, [visible, popupRole]);

  const closeAndFocus = () => {
    close();
    triggerRef.current?.focus();
  };

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!visible) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeAndFocus();
      return;
    }
    if (popupRole === "dialog") return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(popoverRef.current?.querySelectorAll<HTMLButtonElement>(menuItems) ?? []);
    if (items.length === 0) return;
    event.preventDefault();
    const index = items.findIndex((item) => item === document.activeElement);
    let next = 0;
    if (event.key === "End") next = items.length - 1;
    if (event.key === "ArrowDown") next = (index + 1) % items.length;
    if (event.key === "ArrowUp") next = index <= 0 ? items.length - 1 : index - 1;
    items[next]?.focus();
  }

  return (
    <div
      className={`composer-menu ${className ?? ""}`}
      ref={containerRef}
      onKeyDown={handleKeyDown}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close();
      }}
    >
      <MenuTrigger
        className="composer-menu-trigger"
        popupRole={popupRole}
        isOpen={visible}
        onClick={(event) => {
          triggerRef.current = event.currentTarget;
          toggle();
        }}
        onKeyDown={(event) => {
          if (!visible && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            triggerRef.current = event.currentTarget;
            toggle();
          }
        }}
        disabled={disabled}
        aria-label={label}
        title={label}
      >
        {trigger}
      </MenuTrigger>
      {visible && (
        <PopoverSurface ref={popoverRef} className="composer-menu-popover" aria-label={label} role={popupRole}>
          {children(closeAndFocus)}
        </PopoverSurface>
      )}
    </div>
  );
}
