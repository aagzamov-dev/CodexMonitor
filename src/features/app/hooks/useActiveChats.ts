import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ActiveChatItem } from "../components/ActiveChatSwitcher";
import type { DesktopChatTab } from "./useDesktopChatTabs";
import { useMachinePrefix } from "./machineSession";

export const defaultPreferences = {
  showTabs: false, retentionMinutes: 30, includeDrafts: true, includePinned: true, restore: true,
};
type Preferences = typeof defaultPreferences;
export const ChatPreferencesContext = createContext({
  preferences: defaultPreferences,
  update: (_patch: Partial<Preferences>) => {},
});
export const ActiveChatsContext = createContext<{
  ids: ReadonlySet<string>; remove: (id: string) => void;
}>({ ids: new Set(), remove: () => {} });

function read(key: string) {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") as unknown; }
  catch { return null; }
}
function save(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Session only. */ }
}

export function useChatPreferences() {
  const key = useMachinePrefix() + "codexmonitor.chatPreferences";
  const [preferences, set] = useState(() => {
    const value = read(key);
    const result = { ...defaultPreferences };
    if (value && typeof value === "object") {
      for (const name of ["showTabs", "includeDrafts", "includePinned", "restore"] as const) {
        const field: unknown = Reflect.get(value, name);
        if (typeof field === "boolean") result[name] = field;
      }
      if ("retentionMinutes" in value && typeof value.retentionMinutes === "number" &&
          [5, 15, 30, 60, 120].includes(value.retentionMinutes)) result.retentionMinutes = value.retentionMinutes;
    }
    return result;
  });
  const update = useCallback((patch: Partial<Preferences>) => set(prev => ({ ...prev, ...patch })), []);
  useEffect(() => save(key, preferences), [key, preferences]);
  return { preferences, update };
}

type Entry = {
  id: string; finished?: number; unread?: boolean; running?: boolean; removed?: boolean;
};
type Options = {
  tabs: DesktopChatTab[];
  activeId: string | null;
  preferences: Preferences;
  statuses: Record<string, { isProcessing: boolean; hasUnread: boolean } | undefined>;
  pinned: Set<string>; waiting: Set<string>; drafts: Set<string>;
};

function restoreEntries(key: string): Entry[] {
  const value = read(key);
  if (!Array.isArray(value)) return [];
  return value.filter((row): row is Entry => typeof row?.id === "string" &&
    (row.finished === undefined || Number.isFinite(row.finished)));
}

export function useActiveChats({ tabs, activeId, preferences, statuses, pinned, waiting, drafts }: Options) {
  const key = useMachinePrefix() + "codexmonitor.activeChats";
  const [history, setHistory] = useState(() => preferences.restore ? restoreEntries(key) : []);
  const [, setNow] = useState(Date.now);
  const now = Date.now();
  const byId = new Map(history.map(entry => [entry.id, entry]));
  const items: ActiveChatItem[] = [];
  let nextExpiry = Infinity;
  const duration = preferences.retentionMinutes * 60000;
  for (const tab of tabs) {
    const { id, threadId } = tab;
    const status = threadId ? statuses[threadId] : undefined;
    const previous = byId.get(id);
    const running = Boolean(status?.isProcessing || tab.isRunning || waiting.has(id));
    const unread = id !== activeId && Boolean(status?.hasUnread || previous?.unread);
    const finished = running ? undefined : previous?.running || (previous?.unread && !unread)
      ? now : previous?.finished;
    const recent = finished !== undefined && finished + duration > now;
    const activity = waiting.has(id) ? "waiting" : running ? "running" : unread ? "unread" :
      preferences.includeDrafts && drafts.has(id) ? "draft" :
      preferences.includePinned && pinned.has(id) ? "pinned" : recent ? "recent" : null;
    if (!activity) {
      byId.delete(id);
      continue;
    }
    const removed = previous?.removed && !(running && !previous.running);
    if (!removed) items.push({ ...tab, activity });
    if (recent) nextExpiry = Math.min(nextExpiry, finished + duration);
    if (!previous || !!previous.running !== running || !!previous.unread !== unread || previous.removed !== removed) {
      byId.set(id, { id, running, unread, finished, removed });
    }
  }
  // Only persist activity metadata. Draft contents and scroll anchors have their own stores.
  const ordered = Array.from(byId.values());
  // Existing-chat edits intentionally skip React renders until navigation.
  const previousId = useRef(activeId);
  useLayoutEffect(() => { previousId.current = activeId; }, [activeId]);
  for (const id of [previousId.current, activeId]) {
    const index = ordered.findIndex(entry => entry.id === id);
    if (index > 0) ordered.unshift(...ordered.splice(index, 1));
  }
  if (ordered.length !== history.length || ordered.some((entry, i) => entry !== history[i])) {
    setHistory(ordered);
  }
  const rank = new Map(ordered.map((entry, i) => [entry.id, i]));
  items.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
  useEffect(() => save(key, preferences.restore ? history.slice(0, 200) : []), [history, preferences.restore, key]);
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, nextExpiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [nextExpiry]);
  const remove = useCallback((id: string) => {
    setHistory(prev => prev.map(entry => entry.id === id ? { ...entry, removed: true } : entry));
  }, []);
  return { items, remove };
}
