import { useCallback, useRef } from "react";

// Connection events and the active workspace effect can request the same snapshot.
// A login or profile change must supersede any read started under the old account.
export function useAccountRead() {
  const pending = useRef(new Map<string, Promise<void>>());
  return useCallback((
    id: string, replace: boolean, read: (current: () => boolean) => Promise<void>,
  ) => {
    const requests = pending.current;
    const existing = requests.get(id);
    if (existing && !replace) return existing;
    const current = (): boolean => requests.get(id) === request;
    const request: Promise<void> = Promise.resolve().then(() => read(current)).finally(() => {
      if (current()) requests.delete(id);
    });
    requests.set(id, request);
    return request;
  }, []);
}
