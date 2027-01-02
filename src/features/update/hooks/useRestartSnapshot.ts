import { useLayoutEffect, useRef, useState } from "react";
import { useMachinePrefix } from "@app/hooks/machineSession";

// Save only on a coordinated restart, never on the scroll or typing path.
export function saveRestartSnapshots(version: string) {
  return window.dispatchEvent(new CustomEvent("monitor-save-restart", {
    detail: version, cancelable: true,
  }));
}

export function useRestartSnapshot<T>(name: string, read: (data: unknown) => T, capture: () => unknown) {
  const key = useMachinePrefix() + "codexmonitor.restart." + name;
  const latest = useRef(capture);
  const [initial] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? "null");
      if (saved?.version === __APP_VERSION__) return read(saved.data);
    } catch {
      // A corrupt snapshot must not prevent opening the app.
    }
    return read(null);
  });
  useLayoutEffect(() => { latest.current = capture; });
  useLayoutEffect(() => {
    function discard() {
      try { localStorage.removeItem(key); } catch { /* Storage unavailable. */ }
    }
    discard();
    function save(event: Event) {
      if (!(event instanceof CustomEvent)) return;
      try {
        localStorage.setItem(key, JSON.stringify({ version: event.detail, data: latest.current() }));
      } catch {
        event.preventDefault();
      }
    }
    window.addEventListener("monitor-save-restart", save);
    window.addEventListener("monitor-cancel-restart", discard);
    return () => {
      window.removeEventListener("monitor-save-restart", save);
      window.removeEventListener("monitor-cancel-restart", discard);
    };
  }, [key]);
  return initial;
}
