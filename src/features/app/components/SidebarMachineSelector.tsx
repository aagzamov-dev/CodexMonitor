import { pairedPrefix } from "@services/pairedStorage";
import { readPreview } from "./SidebarPreview";
import { pairedHost } from "@services/pairedHost";
import { paired, type PairedHost } from "@services/tauri";
import { PairedScope } from "../hooks/usePairedScope";
import { usePairedComputers } from "../hooks/usePairedComputers";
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
  const tcp = remoteMachines.find(entry => entry.id === activeMachineId);
  const scope = useContext(PairedScope);
  const { computers, mainName } = usePairedComputers(Boolean(showPairDialog && isMacPlatform()), tcp?.name, scope);
  const machines: { id: string | null; name: string; host: string | null; pc?: PairedHost }[] = [
    { id: null, name: mainName || localMachineName, host: mainName ? "TCP" : null },
    ...remoteMachines,
    ...computers.map(pc => ({ id: pc.environmentId, name: pc.name, host: "Codex Remote", pc })),
  ];
  const activeName = pairedHost?.name ?? (activeMachineId === null ? localMachineName : tcp?.name ?? "Remote machine");
  const ActiveIcon = !pairedHost && activeMachineId === null ? Laptop : Server;
  const menu = useMenuController();
  const menuId = useId();
  const popoverRef = useRef<HTMLDivElement>(null);
  const [destination, setDestination] = useState<PairedHost | null>(null);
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

  const selectMachine = async (targetId: string | null, current: boolean, pc?: PairedHost) => {
    closeAndFocusTrigger();
    if (switching || current) {
      return;
    }
    setError(null);
    setDestination(pc ?? null);
    setSwitching(true);
    try {
      if (pc && scope) await paired.window(pc, false, scope);
      else if (pairedHost) await paired.returnToMain(false);
      else await onSwitchMachine(targetId);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
      setError(message || "Unable to switch machines.");
    } finally {
      setDestination(null);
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
      {destination && scope && (
        <div className="machine-preview" role="status">
          <strong>Connecting to {destination.name}…</strong>
          {readPreview(pairedPrefix(scope, destination.environmentId) + "codexmonitor.sidebarPreview.v1")
            .slice(0, 4).map(project => (
              <div key={project.id}>
                <span>{project.name}</span>
                {project.titles.slice(0, 2).map((title, index) => <small key={index}>{title}</small>)}
              </div>
            ))}
        </div>
      )}
      {menu.isOpen && (
        <PopoverSurface
          ref={popoverRef}
          className="sidebar-machine-menu"
          id={menuId}
          role="menu"
          aria-label="Machines"
          onKeyDown={handleMenuKeyDown}
        >
          {machines.map(({ id, name, host, pc }) => {
            const current = pc ? pc.environmentId === pairedHost?.environmentId : !pairedHost && id === activeMachineId;
            return (
              <PopoverMenuItem
                key={pc ? `paired:${id}` : id === null ? "local" : `remote:${id}`}
                role="menuitemradio"
                aria-checked={current}
                active={current}
                icon={id === null && !mainName ? <Laptop /> : <Server />}
                tabIndex={-1}
                onClick={() => void selectMachine(id, current, pc)}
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
          {pairedHost ?
            <PopoverMenuItem role="menuitem" icon={<Server />} tabIndex={-1}
              onClick={() => { closeAndFocusTrigger(); void paired.returnToMain(true); }}>
              Disconnect
            </PopoverMenuItem>
          : <PopoverMenuItem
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
