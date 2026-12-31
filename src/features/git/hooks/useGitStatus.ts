import { useCallback, useEffect, useRef, useState } from "react";
import type { GitFileStatus, WorkspaceInfo } from "../../../types";
import { isMissingRepo } from "../utils/repoErrors";
import { getGitStatus } from "../../../services/tauri";

type GitStatusState = {
  diffVersion?: string;
  branchName: string;
  files: GitFileStatus[];
  stagedFiles: GitFileStatus[];
  unstagedFiles: GitFileStatus[];
  totalAdditions: number;
  totalDeletions: number;
  isRepository: boolean;
  error: string | null;
};

const emptyStatus: GitStatusState = {
  branchName: "",
  files: [],
  stagedFiles: [],
  unstagedFiles: [],
  totalAdditions: 0,
  totalDeletions: 0,
  isRepository: false,
  error: null,
};

function sameFiles(previous: GitFileStatus[], next: GitFileStatus[]) {
  if (previous === next) return true;
  return previous.length === next.length && previous.every((file, i) => {
    const other = next[i];
    return file.path === other.path && file.status === other.status &&
      file.additions === other.additions && file.deletions === other.deletions &&
      file.isBinary === other.isBinary;
  });
}

const REFRESH_INTERVAL_MS = 3000;
const MISSING_REPO_INTERVAL_MS = 30000;
export function useGitStatus(activeWorkspace: WorkspaceInfo | null, enabled: boolean | "once" | "verify" = true) {
  const [status, setStatus] = useState<GitStatusState>(emptyStatus);
  const requestIdRef = useRef(0);
  const pendingRequestIdsRef = useRef(new Set<number>());
  const key = activeWorkspace
    ? JSON.stringify([activeWorkspace.id, activeWorkspace.path, activeWorkspace.settings.gitRoot])
    : null;
  const keyRef = useRef(key);
  const [verifiedKey, setVerifiedKey] = useState<string | null>(null);
  const cachedStatusRef = useRef<Map<string, GitStatusState>>(new Map());
  const workspaceId = activeWorkspace?.id ?? null;

  const refresh = useCallback(() => {
    if (keyRef.current !== key) {
      return;
    }
    if (!workspaceId || !key) {
      setStatus(emptyStatus);
      return;
    }
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    pendingRequestIdsRef.current.add(requestId);
    return getGitStatus(workspaceId)
      .then((data) => {
        if (
          requestIdRef.current !== requestId ||
          keyRef.current !== key
        ) {
          return;
        }
        setVerifiedKey(key);
        const cached = cachedStatusRef.current.get(key);
        const resolvedBranchName = data.branchName?.trim() || cached?.branchName || "";
        if (
          cached && !cached.error && cached.diffVersion === data.diffVersion && cached.branchName === resolvedBranchName &&
          cached.totalAdditions === data.totalAdditions && cached.totalDeletions === data.totalDeletions &&
          sameFiles(cached.files, data.files) && sameFiles(cached.stagedFiles, data.stagedFiles) &&
          sameFiles(cached.unstagedFiles, data.unstagedFiles)
        ) {
          setStatus(cached);
          return;
        }
        const nextStatus = {
          ...data,
          branchName: resolvedBranchName,
          isRepository: true,
          error: null,
        };
        setStatus(nextStatus);
        const cache = cachedStatusRef.current;
        cache.set(key, nextStatus);
        if (cache.size > 32) cache.delete(cache.keys().next().value!);
      })
      .catch((err) => {
        if (
          requestIdRef.current !== requestId ||
          keyRef.current !== key
        ) {
          return;
        }
        setVerifiedKey(null);
        const message = err instanceof Error ? err.message : String(err);
        if (isMissingRepo(message)) {
          cachedStatusRef.current.delete(key);
          setStatus({ ...emptyStatus, error: message });
          return;
        }
        console.error("Failed to load git status", err);
        const cached = cachedStatusRef.current.get(key);
        const nextStatus = cached
          ? { ...cached, error: message }
          : { ...emptyStatus, error: message };
        setStatus(nextStatus);
      })
      .finally(() => {
        pendingRequestIdsRef.current.delete(requestId);
      });
  }, [key, workspaceId]);

  useEffect(() => {
    if (keyRef.current !== key) {
      keyRef.current = key;
      setVerifiedKey(null);
      requestIdRef.current += 1;
      pendingRequestIdsRef.current.clear();
      if (!workspaceId || !key) {
        setStatus(emptyStatus);
        return;
      }
      const cached = cachedStatusRef.current.get(key);
      if (cached) {
        cachedStatusRef.current.delete(key);
        cachedStatusRef.current.set(key, cached);
      }
      setStatus(cached ?? emptyStatus);
    }
  }, [key, workspaceId]);

  const visible = keyRef.current === key ? status : (key && cachedStatusRef.current.get(key)) || emptyStatus;
  const missingRepo = isMissingRepo(visible.error);
  const fetchStatus = useCallback(() => {
    if (pendingRequestIdsRef.current.size === 0) {
      refresh()?.catch(() => {});
    }
  }, [refresh]);

  const shouldFetch = enabled === true || (Boolean(enabled) && verifiedKey !== key);
  useEffect(() => {
    if (!workspaceId || !key || !shouldFetch) return;
    fetchStatus();
  }, [shouldFetch, key, fetchStatus, workspaceId]);

  const poll = enabled === true || (enabled === "verify" && !visible.isRepository);
  useEffect(() => {
    if (!workspaceId || !key || !poll) return;
    const interval = window.setInterval(
      fetchStatus,
      missingRepo ? MISSING_REPO_INTERVAL_MS : REFRESH_INTERVAL_MS,
    );
    return () => window.clearInterval(interval);
  }, [poll, key, fetchStatus, missingRepo, workspaceId]);

  return { status: visible, refresh, verified: key !== null && verifiedKey === key && !visible.error };
}
