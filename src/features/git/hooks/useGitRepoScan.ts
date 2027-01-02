import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { WorkspaceInfo } from "@/types";
import { listGitRoots } from "@/services/tauri";
import { useMachinePrefix } from "@app/hooks/machineSession";
import { panelKey, validRoot } from "../chatRepositories";

export function absoluteRoots(base: string, roots: string[]) {
  const separator = base.includes("\\") ? "\\" : "/";
  const paths = roots.flatMap(root => {
    if (root === ".") return [base];
    if (root.split(/[/\\]/).some(part => !part || part === "." || part === "..")) return [];
    const path = base.replace(/[/\\]+$/, "") + separator + root.split("/").join(separator);
    return validRoot(path) ? [path] : [];
  });
  return [...new Set(paths)];
}

function readCache(key: string): { paths: string[]; checked: number } | null {
  try {
    const paths: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Array.isArray(paths) && paths.every(path => typeof path === "string")) {
      const checked = Number(localStorage.getItem(key + ".checked"));
      return { paths, checked: paths.length > 0 && checked > 0 && checked <= Date.now() ? checked : 0 };
    }
  } catch { /* A fresh scan can recover a damaged cache. */ }
  return null;
}

export function useGitRepoScan(project: WorkspaceInfo | null, enabled: boolean) {
  const id = project?.id;
  const base = project?.path ?? "";
  const key = useMachinePrefix() + panelKey(id ?? "", "") + ".roots." + base;
  const initial = useMemo(() => {
    const saved = readCache(key);
    return { key, roots: saved?.paths ?? null, isLoading: false,
      error: null as string | null, depth: 2, updated: saved?.checked ?? 0 };
  }, [key]);
  const [snapshot, setSnapshot] = useState(initial);
  const state = snapshot.key === key ? snapshot : initial;
  const request = useRef({key, number:0});
  useLayoutEffect(() => {
    const session = {key, number:0};
    request.current = session;
    setSnapshot(initial);
    return () => { session.key = ""; };
  }, [initial,key]);

  const scan = useCallback(async () => {
    const session = request.current;
    if (!id || session.key !== key) return;
    const ticket = ++session.number;
    setSnapshot(prev => ({...prev, isLoading:true, error:null}));
    try {
      const roots = await listGitRoots(id, state.depth);
      if (session.key !== key || ticket !== session.number) return;
      const updated = Date.now();
      if (state.depth === 2) {
        try {
          localStorage.setItem(key, JSON.stringify(roots));
          localStorage.setItem(key + ".checked", String(updated));
        } catch { /* Memory only. */ }
      }
      setSnapshot(prev => ({...prev, roots, updated, isLoading:false}));
    } catch (error) {
      if (session.key !== key || ticket !== session.number) return;
      setSnapshot(prev => ({...prev, isLoading:false,
        error:error instanceof Error ? error.message : String(error)}));
    }
  }, [id, key, state.depth]);

  useEffect(() => {
    if (!enabled || !id || state.depth !== 2 || Date.now() - state.updated < 60000) return;
    const timer = window.setTimeout(() => void scan(), 80);
    return () => window.clearTimeout(timer);
  }, [enabled, id, scan, state.depth, state.updated, project?.connected]);

  const paths = useMemo(() => absoluteRoots(base, state.roots ?? []), [base, state.roots]);
  const setDepth = useCallback((depth:number) =>
    setSnapshot(prev => ({...prev, depth:Math.min(6,Math.max(1,depth))})), []);
  return {key, paths, repos:state.roots ?? [], hasScanned:state.roots !== null,
    depth:state.depth, isLoading:state.isLoading, error:state.error, updated:state.updated,
    scan, clear:scan, setDepth};
}
