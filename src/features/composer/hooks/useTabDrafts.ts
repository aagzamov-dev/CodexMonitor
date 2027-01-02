import { useMachinePrefix } from "@app/hooks/machineSession";
import { useCallback, useLayoutEffect, useRef, useState, type SetStateAction } from "react";

function readDrafts<T>(storageKey: string, valid: (value: unknown) => value is T) {
  const drafts: Record<string, T> = {};
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    if (stored && typeof stored === "object") {
      for (const [key, value] of Object.entries(stored)) {
        if (valid(value)) {
          drafts[key] = value;
        }
      }
    }
  } catch {
    // Invalid or unavailable local storage should not prevent opening the composer.
  }
  return drafts;
}

export function useTabDrafts<T extends string | unknown[]>(
  key: string,
  valid: (value: unknown) => value is T,
  activeKey?: string | null,
) {
  const prefix = useMachinePrefix();
  const storageKey = prefix + key;
  const [initialDrafts] = useState(() => {
    const current = readDrafts(storageKey, valid);
    if (key !== "codexmonitor.tabText" || !prefix.startsWith("codexmonitor.paired.")) return current;
    return { ...readDrafts(prefix + "drafts", valid), ...current };
  });
  const drafts = useRef(initialDrafts);
  const [, publish] = useState(initialDrafts);
  const timer = useRef<number | undefined>(undefined);
  const maxWaitTimer = useRef<number | undefined>(undefined);
  const pendingTitle = useRef(false);
  const persist = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
    window.clearTimeout(maxWaitTimer.current);
    maxWaitTimer.current = undefined;
    if (pendingTitle.current) {
      pendingTitle.current = false;
      publish(drafts.current);
    }
    const saved = Object.entries(drafts.current).filter(([, value]) =>
      value.length > 0,
    );
    try {
      if (saved.length) {
        localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(saved)));
      } else {
        localStorage.removeItem(storageKey);
      }
      if (key === "codexmonitor.tabText" && prefix.startsWith("codexmonitor.paired.")) {
        localStorage.removeItem(prefix + "drafts");
      }
      return true;
    } catch {
      // Keep editing in memory when storage is full or disabled.
      return false;
    }
  }, [storageKey, key, prefix]);

  useLayoutEffect(() => {
    if (key !== "codexmonitor.tabText") return;
    if (prefix.startsWith("codexmonitor.paired.")) persist();
  }, [key, persist, prefix]);

  useLayoutEffect(() => {
    if (key !== "codexmonitor.tabText") return;
    const flush = () => {
      if (timer.current !== undefined) persist();
    };
    window.addEventListener("blur", flush);
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      flush();
      window.removeEventListener("blur", flush);
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
    };
  }, [activeKey, key, persist]);

  const setDrafts = useCallback((
    update: SetStateAction<Record<string, T>>,
    { notify = true, immediate = true } = {},
  ) => {
    const next = typeof update === "function" ? update(drafts.current) : update;
    if (next === drafts.current) return;
    drafts.current = next;
    pendingTitle.current = notify && !immediate;
    if (notify && immediate) publish(next);
    if (key === "codexmonitor.tabText" && !immediate) {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(persist, 250);
      maxWaitTimer.current ??= window.setTimeout(persist, 2000);
    } else {
      persist();
    }
  }, [key, persist]);
  return [drafts.current, setDrafts, persist] as const;
}
