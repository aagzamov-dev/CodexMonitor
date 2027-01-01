import { useCallback, useEffect, useState } from "react";

export function useTransparencyPreference(storageKey = "reduceTransparency") {
  const [reduceTransparency, setValue] = useState(() => localStorage.getItem(storageKey) === "true");

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) {
        setValue(localStorage.getItem(storageKey) === "true");
      }
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [storageKey]);

  const setReduceTransparency = useCallback((value: boolean) => {
    localStorage.setItem(storageKey, String(value));
    setValue(value);
  }, [storageKey]);

  return { reduceTransparency, setReduceTransparency };
}
