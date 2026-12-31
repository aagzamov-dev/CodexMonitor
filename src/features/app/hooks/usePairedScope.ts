import { createContext, useEffect, useState } from "react";
import { pairedHost } from "@services/pairedHost";
import { paired } from "@services/tauri";

export const PairedScope = createContext<string | null>(null);
export const accountChanged = "codexmonitor:account-changed";

export function usePairedScope(enabled: boolean) {
  const [scope, setScope] = useState<string | null>(pairedHost?.scope ?? null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!enabled || pairedHost) return;
    let generation = 0;
    function refresh() {
      const request = ++generation;
      setScope(null);
      setFailed(false);
      void paired.scope().then(value => {
        if (request !== generation) return;
        if (value) setScope(value);
        else setFailed(true);
      }).catch(() => { if (request === generation) setFailed(true); });
    }
    window.addEventListener(accountChanged, refresh);
    refresh();
    return () => {
      generation++;
      window.removeEventListener(accountChanged, refresh);
    };
  }, [enabled]);
  return { scope, failed };
}
