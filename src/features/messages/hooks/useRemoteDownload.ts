import { useCallback, useSyncExternalStore } from "react";
import { saveRemoteFile, type RemoteFileTarget } from "@services/pairedFiles";

type Transfer = {
  controller: AbortController;
  progress: { percent: number; done: number; total: number } | null;
};

// One webview belongs to one paired account and machine. Keep a save alive
// when the message scrolls out of the transcript or the user changes chats.
const transfers = new Map<string, Transfer>();
const listeners = new Map<string, Set<() => void>>();

function report(key: string) {
  listeners.get(key)?.forEach(listener => listener());
}

export function useRemoteDownload(file: RemoteFileTarget) {
  const key = JSON.stringify([file.root, file.path]);
  const subscribe = useCallback((listener: () => void) => {
    const group = listeners.get(key) ?? new Set();
    group.add(listener);
    listeners.set(key, group);
    return () => {
      group.delete(listener);
      if (!group.size) listeners.delete(key);
    };
  }, [key]);
  const transfer = useSyncExternalStore(subscribe, () => transfers.get(key));

  async function download() {
    if (transfers.has(key)) return;
    const controller = new AbortController();
    transfers.set(key, { controller, progress: null });
    report(key);
    try {
      return await saveRemoteFile(file, (done, total) => {
        const active = transfers.get(key);
        if (active?.controller !== controller || !total) return;
        const percent = Math.min(100, Math.floor((done / total) * 100));
        if (percent === active.progress?.percent) return;
        transfers.set(key, { controller, progress: { percent, done, total } });
        report(key);
      }, controller.signal);
    } finally {
      transfers.delete(key);
      report(key);
    }
  }

  return { transfer, download };
}
