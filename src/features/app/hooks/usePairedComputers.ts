import { useEffect, useState } from "react";
import { paired, type PairedHost } from "@services/tauri";
import { pairedHost } from "@services/pairedHost";

// Share only display metadata between the app's windows. A shortcut never
// authorizes a connection: the native broker still checks the environment.
function shortcutKey(scope: string) {
  return (scope === "legacy" || scope.startsWith("legacy-")) ? "codexmonitor.machineShortcuts" : `codexmonitor.machineShortcuts.${encodeURIComponent(scope)}`;
}
const mainKey = "codexmonitor.mainMachineName";
const changed = "codexmonitor:machines-changed";

function readHosts(hostsKey: string): PairedHost[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(hostsKey) ?? "[]");
    return Array.isArray(rows) ? rows.filter(row => typeof row?.environmentId === "string" &&
      typeof row.name === "string" && typeof row.online === "boolean") : [];
  } catch {
    return [];
  }
}

export function rememberPairedComputers(hosts: PairedHost[], scope: string) {
  const hostsKey = shortcutKey(scope);
  try {
    localStorage.setItem(hostsKey, JSON.stringify(hosts.map(({ environmentId, name, online }) =>
      ({ environmentId, name, online }))));
  } catch {
    // The current window can still use discovery without persistent storage.
  }
  window.dispatchEvent(new CustomEvent(changed, { detail: { hostsKey, hosts } }));
}

export function usePairedComputers(enabled: boolean, tcpName: string | undefined, scope: string | null) {
  const hostsKey = scope ? shortcutKey(scope) : null;
  const [cache, setCache] = useState(() => ({ hostsKey, hosts: hostsKey ? readHosts(hostsKey) : [] }));
  const hosts = cache.hostsKey === hostsKey ? cache.hosts : [];
  const [mainName, setMainName] = useState(() => {
    try {
      return pairedHost ? localStorage.getItem(mainKey) : null;
    } catch {
      return null;
    }
  });
  useEffect(() => {
    if (!enabled || pairedHost) return;
    try {
      if (tcpName) localStorage.setItem(mainKey, tcpName);
      else localStorage.removeItem(mainKey);
    } catch {
      // Switching windows still works if the name cannot be stored.
    }
  }, [enabled, tcpName]);

  useEffect(() => {
    if (!enabled || !hostsKey || !scope) return;
    setCache({ hostsKey, hosts: readHosts(hostsKey) });
    let acceptDiscovery = true;
    const update = (event: Event) => {
      const detail = (event as CustomEvent<typeof cache>).detail;
      if (detail.hostsKey !== hostsKey) return;
      acceptDiscovery = false;
      setCache(detail);
    };
    const sync = (event: StorageEvent) => {
      if (event.key === hostsKey) {
        acceptDiscovery = false;
        setCache({ hostsKey, hosts: readHosts(hostsKey) });
      }
      if (event.key === mainKey) setMainName(event.newValue);
    };
    window.addEventListener(changed, update);
    window.addEventListener("storage", sync);
    if (!pairedHost) {
      void paired.hosts(scope).then(list => {
        if (acceptDiscovery) rememberPairedComputers(list, scope);
      }).catch(() => { /* Keep shortcuts during a temporary outage. */ });
    }
    return () => {
      acceptDiscovery = false;
      window.removeEventListener(changed, update);
      window.removeEventListener("storage", sync);
    };
  }, [enabled, hostsKey, scope]);
  const current = pairedHost;
  return {
    mainName: current ? mainName : null,
    computers: !enabled ? [] : current
      ? [current, ...hosts.filter(host => host.environmentId !== current.environmentId)]
      : hosts,
  };
}
