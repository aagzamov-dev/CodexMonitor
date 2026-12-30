import { useMachinePrefix } from "@app/hooks/machineSession";
import { useEffect, useState } from "react";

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
) {
  const prefix = useMachinePrefix();
  const storageKey = prefix + key;
  const [drafts, setDrafts] = useState(() => {
    const current = readDrafts(storageKey, valid);
    if (key !== "codexmonitor.tabText" || !prefix.startsWith("codexmonitor.paired.")) return current;
    return { ...readDrafts(prefix + "drafts", valid), ...current };
  });
  useEffect(() => {
    const saved = Object.entries(drafts).filter(([, value]) =>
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
    } catch {
      // Keep editing in memory when storage is full or disabled.
    }
  }, [drafts, storageKey, key, prefix]);
  return [drafts, setDrafts] as const;
}
