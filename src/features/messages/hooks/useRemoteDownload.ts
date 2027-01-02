import { createContext, useCallback, useContext, useSyncExternalStore } from "react";
import { saveRemoteFile, type RemoteFileTarget, type RemoteSaveOptions } from "@services/pairedFiles";

export const DownloadChat = createContext<Pick<RemoteSaveOptions, "threadId" | "chatTitle">>({
  threadId: null,
  chatTitle: null,
});

type Transfer = {
  controller: AbortController;
  progress: { percent: number; done: number; total: number } | null;
};

// One webview belongs to one paired account and machine. Keep a save alive
// when the message scrolls out of the transcript or the user changes chats.
const transfers = new Map<string, Transfer>();
const listeners = new Map<string, Set<() => void>>();

export function hasActiveRemoteDownload() {
  return transfers.size > 0;
}

function report(key: string) {
  listeners.get(key)?.forEach(listener => listener());
}

export function useRemoteDownload(file: RemoteFileTarget) {
  const chat = useContext(DownloadChat);
  const key = JSON.stringify([file.root, file.path, chat.threadId ?? chat.chatTitle]);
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

  async function download(saveAs: boolean) {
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
      }, controller.signal, { ...chat, saveAs });
    } finally {
      transfers.delete(key);
      report(key);
    }
  }

  return { transfer, download };
}
