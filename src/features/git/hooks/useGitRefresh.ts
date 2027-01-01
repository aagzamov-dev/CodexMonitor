import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { WorkspaceInfo } from "../../../types";
import { isMissingRepo } from "../utils/repoErrors";

type RefreshMode = boolean | "once" | "verify";

type Snapshot<T> = {
  data: T | null;
  error: string | null;
  isLoading: boolean;
  verified: boolean;
};

type Selection<T> = {
  key: string;
  snapshot: Snapshot<T>;
  delay: number;
};

type Request<T> = {
  selection: Selection<T>;
  done: Promise<void>;
  queued?: { selection: Selection<T>; done: Promise<void> };
};

type Options<T> = {
  load: (workspaceId: string, cached: T | null) => Promise<T>;
  name: string;
  cacheLimit: number;
  interval: number;
  maxInterval: number;
  missingRepoInterval?: number;
};

function cachedSnapshot<T>(data: T | null): Snapshot<T> {
  return { data, error: null, isLoading: false, verified: false };
}

export function useGitRefresh<T>(
  workspace: WorkspaceInfo | null,
  enabled: RefreshMode,
  options: Options<T>,
) {
  const workspaceId = workspace?.id;
  const key = workspace ? JSON.stringify([workspace.id, workspace.path, workspace.settings.gitRoot]) : null;
  const cache = useRef(new Map<string, T>());
  const requests = useRef(new Map<string, Request<T>>());
  const active = useRef<Selection<T> | null>(null);
  const timer = useRef<number | null>(null);
  const schedulePoll = useRef<(() => void) | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot<T>>(() => cachedSnapshot<T>(null));

  const clearPoll = useCallback(() => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  useLayoutEffect(() => {
    const cached = key ? cache.current.get(key) ?? null : null;
    if (key && cached !== null) {
      cache.current.delete(key);
      cache.current.set(key, cached);
    }
    const next = cachedSnapshot(cached);
    active.current = key ? { key, snapshot: next, delay: options.interval } : null;
    setSnapshot(next);
    return () => {
      active.current = null;
    };
  }, [key, options.interval]);

  const read = useCallback(async function read(explicit: boolean): Promise<void> {
    const selection = active.current;
    if (!workspaceId || !key || selection?.key !== key) return;

    const request = requests.current.get(key);
    if (request) {
      if (!explicit && request.selection === selection) return request.done;
      // Explicit refreshes must read after the active request, which may predate a Git change.
      if (request.queued?.selection !== selection) {
        request.queued = {
          selection,
          done: request.done.then(() => {
            if (active.current === selection) return read(explicit);
          }),
        };
      }
      return request.queued.done;
    }

    clearPoll();
    const previous = selection.snapshot;
    if (previous.data === null) {
      selection.snapshot = { ...previous, isLoading: true };
      setSnapshot(selection.snapshot);
    }

    const superseded = () =>
      active.current !== selection || requests.current.get(key)?.queued !== undefined;
    const done = (async () => {
      const cached = cache.current.get(key) ?? null;
      let next: Snapshot<T>;
      try {
        const data = await options.load(workspaceId, cached);
        if (superseded()) return;
        selection.delay = !explicit && previous.verified && data === cached
          ? Math.min(selection.delay * 2, options.maxInterval)
          : options.interval;
        cache.current.delete(key);
        cache.current.set(key, data);
        if (cache.current.size > options.cacheLimit) {
          const oldest = cache.current.keys().next().value;
          if (oldest !== undefined) cache.current.delete(oldest);
        }
        if (previous.verified && previous.data === data) return;
        next = { data, error: null, isLoading: false, verified: true };
      } catch (cause) {
        if (superseded()) return;
        const error = cause instanceof Error ? cause.message : String(cause);
        const missingDelay = isMissingRepo(error) ? options.missingRepoInterval : undefined;
        if (missingDelay !== undefined) cache.current.delete(key);
        else console.error(`Failed to load git ${options.name}`, cause);
        selection.delay = missingDelay ?? options.interval;
        next = { data: missingDelay === undefined ? cached : null, error, isLoading: false, verified: false };
      }
      selection.snapshot = next;
      setSnapshot(next);
    })().finally(() => {
      requests.current.delete(key);
      if (active.current === selection) schedulePoll.current?.();
    });

    requests.current.set(key, { selection, done });
    return done;
  }, [clearPoll, key, options, workspaceId]);

  useEffect(() => {
    const selection = active.current;
    if (!selection || !enabled) return;
    schedulePoll.current = () => {
      clearPoll();
      if (enabled === true || (enabled === "verify" && selection.snapshot.data === null)) {
        timer.current = window.setTimeout(() => void read(false), selection.delay);
      }
    };
    if (enabled === true || !selection.snapshot.verified) void read(false);
    return () => {
      schedulePoll.current = null;
      clearPoll();
    };
  }, [clearPoll, enabled, read]);

  const refresh = useCallback(() => read(true), [read]);
  const visible = (active.current?.key ?? null) === key
    ? snapshot
    : cachedSnapshot(key ? cache.current.get(key) ?? null : null);
  return { ...visible, refresh };
}
