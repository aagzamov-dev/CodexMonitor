import { useEffect, useLayoutEffect, useRef } from "react";
import { pairedHost } from "@services/pairedHost";
import { subscribeUpdateRestart } from "@services/events";
import { acknowledgeUpdateRestart, paired, type UpdateWindow } from "@services/tauri";
import { pushErrorToast } from "@services/toasts";

const KEY = "codexmonitor.updateWindows";

export function rememberUpdateWindows(version: string, windows: UpdateWindow[]) {
  if (windows.length) localStorage.setItem(KEY, JSON.stringify({ version, windows }));
  else localStorage.removeItem(KEY);
}

export function takeUpdateWindows(scope: string): UpdateWindow[] {
  try {
    const record = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!record) return [];
    localStorage.removeItem(KEY);
    if (record.version !== __APP_VERSION__ || !Array.isArray(record.windows)) return [];
    return record.windows.filter((host: Partial<UpdateWindow> | null) =>
      host?.scope === scope && typeof host.environmentId === "string" &&
      typeof host.name === "string" && typeof host.online === "boolean" && typeof host.hidden === "boolean");
  } catch {
    return [];
  }
}

export function useRestoreUpdateWindows(scope: string | null) {
  useEffect(() => {
    if (pairedHost || !scope) return;
    for (const host of takeUpdateWindows(scope)) {
      void paired.window(host, true, scope, host.hidden).catch(() => {
        pushErrorToast({ title: "Couldn’t reconnect to " + host.name,
          message: "Select this PC in the machine menu to reconnect. Your saved chats and drafts are still available." });
      });
    }
  }, [scope]);
}

export function usePairedUpdateRestart(prepare: (version: string) => string | null) {
  const current = useRef(prepare);
  useLayoutEffect(() => { current.current = prepare; });
  useEffect(() => {
    const host = pairedHost;
    if (!host) return;
    let pending: string | null = null;
    const release = (id: string) => {
      if (id !== pending) return;
      pending = null;
      window.dispatchEvent(new Event("monitor-cancel-restart"));
      document.body.inert = false;
    };
    const unsubscribe = subscribeUpdateRestart(({ id, version }) => {
      pending = id;
      document.body.inert = true;
      let blocker: string | null;
      try {
        blocker = current.current(version);
      } catch {
        blocker = "Unable to save this window.";
      }
      if (blocker) release(id);
      void acknowledgeUpdateRestart(id, blocker ? `${host.name} — ${blocker}` : null, host).catch(() => release(id));
    }, release);
    return () => {
      unsubscribe();
      if (pending) release(pending);
    };
  }, []);
}
