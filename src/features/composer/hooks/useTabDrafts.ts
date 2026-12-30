import { useEffect, useState } from "react";

function readDrafts<T>(storageKey: string, valid: (value: unknown) => value is T) {
  const drafts: Record<string, T> = {};
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    if (stored && typeof stored === "object") {
      for (const [key, value] of Object.entries(stored)) {
        if (key.startsWith("draft:") && valid(value)) {
          drafts[key] = value;
        }
      }
    }
  } catch {
    // Invalid or unavailable local storage should not prevent opening the composer.
  }
  return drafts;
}

// Existing thread composers and the project home remain session-only.
export function useTabDrafts<T extends string | unknown[]>(
  storageKey: string,
  valid: (value: unknown) => value is T,
) {
  const [drafts, setDrafts] = useState(() => readDrafts(storageKey, valid));
  useEffect(() => {
    const saved = Object.entries(drafts).filter(([key, value]) =>
      key.startsWith("draft:") && value.length > 0,
    );
    try {
      if (saved.length) {
        localStorage.setItem(storageKey, JSON.stringify(Object.fromEntries(saved)));
      } else {
        localStorage.removeItem(storageKey);
      }
    } catch {
      // Keep editing in memory when storage is full or disabled.
    }
  }, [drafts, storageKey]);
  return [drafts, setDrafts] as const;
}
