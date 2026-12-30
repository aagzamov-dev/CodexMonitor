import { pairedHost } from "@services/pairedHost";
import { paired } from "@services/tauri";
import { ShowPairDialog } from "../hooks/machineSession";
import { useContext, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronsUpDown, Laptop, Server, Settings2 } from "lucide-react";
import type { RemoteBackendTarget } from "@/types";
import { isMacPlatform } from "@utils/platformPaths";
import {
  MenuTrigger,
  PopoverMenuItem,
  PopoverSurface,
} from "@/features/design-system/components/popover/PopoverPrimitives";
import { useMenuController } from "../hooks/useMenuController";

export type SidebarMachineSelectorProps = {
  activeMachineId: string | null;
  remoteMachines: readonly Pick<RemoteBackendTarget, "id" | "name" | "host">[];
  onSwitchMachine: (targetId: string | null) => Promise<void>;
  onManageConnections: () => void;
};

export function SidebarMachineSelector({
  activeMachineId,
  remoteMachines,
  onSwitchMachine,
  onManageConnections,
}: SidebarMachineSelectorProps) {
  const showPairDialog = useContext(ShowPairDialog);
  const localMachineName = isMacPlatform() ? "This Mac" : "This computer";
  const machines = pairedHost
    ? [{id: pairedHost.environmentId, name: pairedHost.name, host: "Codex Remote"}]
    : [{ id: null, name: localMachineName, host: null }, ...remoteMachines];
  if (pairedHost) activeMachineId = pairedHost.environmentId;
  const activeMachine = machines.find((machine) => machine.id === activeMachineId);
  const activeName = activeMachine?.name ?? "Remote machine";
  const ActiveIcon = activeMachineId === null ? Laptop : Server;
  const menu = useMenuController();
  const menuId = useId();
  const popoverRef = useRef<HTMLDivElement>(null);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!menu.isOpen) {
      return;
    }
    const popover = popoverRef.current;
    const initialItem = popover?.querySelector<HTMLButtonElement>("[aria-checked=true]") ??
      popover?.querySelector("button");
    initialItem?.focus();
  }, [menu.isOpen]);

  const closeAndFocusTrigger = () => {
    menu.containerRef.current?.querySelector("button")?.focus();
    menu.close();
  };

  const selectMachine = async (targetId: string | null) => {
    closeAndFocusTrigger();
    if (switching || targetId === activeMachineId) {
      return;
    }
    setError(null);
    setSwitching(true);
    try {
      await onSwitchMachine(targetId);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
      setError(message || "Unable to switch machines.");
    } finally {
      setSwitching(false);
    }
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeAndFocusTrigger();
      return;
    }
    const items = Array.from(event.currentTarget.querySelectorAll("button"));
    const index = items.findIndex((item) => item === document.activeElement);
    let nextIndex: number;
    switch (event.key) {
      case "ArrowDown":
        nextIndex = (index + 1) % items.length;
        break;
      case "ArrowUp":
        nextIndex = (index - 1 + items.length) % items.length;
        break;
      case "Home":
        nextIndex = 0;
        break;
      case "End":
        nextIndex = items.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    items[nextIndex]?.focus();
  };

  return (
    <div
      ref={menu.containerRef}
      className="sidebar-machine-selector"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          menu.close();
        }
      }}
    >
      <MenuTrigger
        isOpen={menu.isOpen}
        className="sidebar-machine-trigger"
        aria-label={`Switch machine, current: ${activeName}`}
        aria-controls={menu.isOpen ? menuId : undefined}
        aria-busy={switching}
        aria-disabled={switching}
        title={activeName}
        onClick={() => {
          if (!switching) menu.toggle();
        }}
        onKeyDown={(event) => {
          if (!switching && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            menu.open();
          }
        }}
      >
        <ActiveIcon size={16} aria-hidden />
        <span className="sidebar-machine-name">{switching ? "Switching machine…" : activeName}</span>
        <ChevronsUpDown size={14} aria-hidden />
      </MenuTrigger>
      {menu.isOpen && (
        <PopoverSurface
          ref={popoverRef}
          className="sidebar-machine-menu"
          id={menuId}
          role="menu"
          aria-label="Machines"
          onKeyDown={handleMenuKeyDown}
        >
          {machines.map(({ id, name, host }) => {
            const current = id === activeMachineId;
            return (
              <PopoverMenuItem
                key={id === null ? "local" : `remote:${id}`}
                role="menuitemradio"
                aria-checked={current}
                active={current}
                icon={id === null ? <Laptop /> : <Server />}
                tabIndex={-1}
                onClick={() => void selectMachine(id)}
              >
                <span className="sidebar-machine-option">
                  <span className="sidebar-machine-name" title={name}>{name}</span>
                  {current && <Check size={14} aria-hidden />}
                  {host && <span className="sidebar-machine-host" title={host}>{host}</span>}
                </span>
              </PopoverMenuItem>
            );
          })}
          <div className="sidebar-machine-menu-divider" role="separator" />
          {showPairDialog && isMacPlatform() && (
            <PopoverMenuItem role="menuitem" icon={<Laptop />} tabIndex={-1}
              onClick={() => { closeAndFocusTrigger(); showPairDialog(); }}>
              Codex Remote…
            </PopoverMenuItem>
          )}
          {pairedHost ? <>
            <PopoverMenuItem role="menuitem" icon={<Laptop />} tabIndex={-1}
              onClick={() => { closeAndFocusTrigger(); void paired.returnToMain(false); }}>
              Show Main Window
            </PopoverMenuItem>
            <PopoverMenuItem role="menuitem" icon={<Server />} tabIndex={-1}
              onClick={() => { closeAndFocusTrigger(); void paired.returnToMain(true); }}>
              Disconnect
            </PopoverMenuItem>
          </> : <PopoverMenuItem
            role="menuitem"
            icon={<Settings2 />}
            tabIndex={-1}
            onClick={() => {
              closeAndFocusTrigger();
              onManageConnections();
            }}
          >
            Manage connections
          </PopoverMenuItem>}
        </PopoverSurface>
      )}
      {error && <div className="sidebar-machine-error" role="alert">{error}</div>}
    </div>
  );
}
