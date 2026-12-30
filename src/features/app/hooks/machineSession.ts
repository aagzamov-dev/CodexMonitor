import { createContext, useCallback, useContext, useLayoutEffect, useRef } from "react";
import type { AppSettings } from "@/types";

type Connection = Pick<AppSettings, "backendMode" | "remoteBackends" | "activeRemoteBackendId"
  | "remoteBackendHost" | "remoteBackendToken" | "remoteBackendProvider">;

export function selectMachine<T extends Connection>(settings: T, id: string | null) {
  if (id === null) return { ...settings, backendMode: "local" as const };
  const target = settings.remoteBackends.find(entry => entry.id === id);
  if (!target) throw new Error("This connection is no longer saved.");
  return {
    ...settings,
    backendMode: "remote" as const,
    activeRemoteBackendId: target.id,
    remoteBackendHost: target.host,
    remoteBackendProvider: target.provider,
    remoteBackendToken: target.token,
  };
}

export function machineId(settings: Pick<Connection, "backendMode" | "activeRemoteBackendId" | "remoteBackendHost">) {
  if (settings.backendMode === "local") return "local";
  return JSON.stringify([settings.activeRemoteBackendId, settings.remoteBackendHost.trim().toLowerCase()]);
}

// The pre-selector session belongs to the machine in use on the first upgrade.
export function storagePrefix(id: string) {
  const key = "codexmonitor.legacyMachine";
  let owner = "local";
  try {
    const saved = localStorage.getItem(key);
    if (saved === null) {
      owner = localStorage.getItem("codexmonitor.openChatTabs") === null ? "local" : id;
      localStorage.setItem(key, owner);
    } else {
      owner = saved;
    }
  } catch {
    // Keep the local namespace when persistence is unavailable.
  }
  return id === owner ? "" : "codexmonitor.machine." + id + ".";
}

export const MachinePrefix = createContext("");
export function useMachinePrefix() {
  return useContext(MachinePrefix);
}

export const MachineGuard = createContext<{ active: boolean } | null>(null);

export function useMachineActive() {
  const guard = useContext(MachineGuard);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  return useCallback(() => mounted.current && guard?.active !== false, [guard]);
}

export const ShowPairDialog = createContext<(() => void) | null>(null);
