import { useCallback, useEffect, useMemo, useState } from "react";
import { getGitSummaries } from "@/services/tauri";
import { validRoot } from "../chatRepositories";

type Summary = { branch: string; changes: number };
const freshForMs = 30_000;
const batchSize = 12;
const maxRows = 256;

function readRows(key: string, checked: Map<string, number>) {
  const rows = new Map<string, Summary>();
  try {
    const entries: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(entries)) {
      for (const entry of entries.slice(-maxRows)) {
        if (!Array.isArray(entry)) continue;
        const [path, row, timestamp] = entry;
        if (typeof path === "string" && validRoot(path) && typeof row?.branch === "string" &&
            row.branch && Number.isSafeInteger(row.changes) && row.changes >= 0) {
          rows.set(path, { branch: row.branch, changes: row.changes });
          if (Number.isSafeInteger(timestamp) && timestamp > 0 && timestamp <= Date.now()) {
            checked.set(path, timestamp);
          }
        }
      }
    }
  } catch { /* The next successful check replaces invalid saved data. */ }
  return rows;
}

export function useRepositorySummaries(
  key: string, id: string | undefined, paths: string[],
  current: string, enabled: boolean, updated: number,
) {
  const cache = useMemo(() => {
    const storageKey = key + ".summaries";
    const checked = new Map<string, number>();
    return { storageKey, rows: readRows(storageKey, checked), checked, retryAfter: 0 };
  }, [key]);
  const [snapshot, setSnapshot] = useState({ cache, rows: cache.rows });

  const merge = useCallback((results: Array<Summary & {path:string}>) => {
    let changed = false;
    for (const {path, branch, changes} of results) {
      cache.checked.set(path, Date.now());
      const previous = cache.rows.get(path);
      if (!branch || (previous?.branch === branch && previous.changes === changes)) continue;
      if (!changed) cache.rows = new Map(cache.rows);
      changed = true;
      cache.rows.set(path, {branch, changes});
      if (cache.rows.size > maxRows) {
        const oldest = cache.rows.keys().next().value;
        if (oldest) {
          cache.rows.delete(oldest);
          cache.checked.delete(oldest);
        }
      }
    }
    if (changed) setSnapshot({cache, rows:cache.rows});
    if (!results.length) return;
    try {
      const saved = [...cache.rows].map(([path, row]) => [path, row, cache.checked.get(path)]);
      localStorage.setItem(cache.storageKey, JSON.stringify(saved));
    }
    catch { /* Keep the in-memory rows if storage is full. */ }
  }, [cache]);

  const rememberSummary = useCallback((path: string, summary: Summary) => {
    merge([{path, ...summary}]);
  }, [merge]);

  useEffect(() => {
    if (!enabled || !id || paths.length < 2) return;
    let cancelled = false;
    let retry: number | undefined;
    async function load(workspace: string, canRetry = true) {
      let incomplete = false;
      const pending = paths.filter(path => {
        const checked = cache.checked.get(path) ?? 0;
        return path !== current && (checked < updated || Date.now() - checked >= freshForMs);
      });
      for (let i = 0; i < pending.length; i += batchSize) {
        const batch = pending.slice(i, i + batchSize);
        const results = await getGitSummaries(workspace, batch).catch(() => []);
        if (cancelled) return;
        const rows = results.filter(row => batch.includes(row.path) && row.branch);
        if (rows.length < batch.length) incomplete = true;
        merge(rows);
      }
      cache.retryAfter = incomplete ? Date.now() + 1000 : 0;
      if (incomplete && canRetry) {
        retry = window.setTimeout(() => void load(workspace, false), 1000);
      }
    }
    // Start the selected checkout's full status request before background batches.
    const timer = window.setTimeout(() => void load(id), Math.max(180, cache.retryAfter - Date.now()));
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.clearTimeout(retry);
    };
  }, [cache, id, paths, current, enabled, updated, merge]);

  return { summaries: snapshot.cache === cache ? snapshot.rows : cache.rows, rememberSummary };
}
