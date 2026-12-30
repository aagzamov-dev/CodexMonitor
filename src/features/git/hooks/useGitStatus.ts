import { useCallback, useEffect, useRef, useState } from "react";
import type { GitFileStatus, WorkspaceInfo } from "../../../types";
import { isMissingRepo } from "../utils/repoErrors";
import { getGitStatus } from "../../../services/tauri";

type GitStatusState = {
  branchName: string;
  files: GitFileStatus[];
  stagedFiles: GitFileStatus[];
  unstagedFiles: GitFileStatus[];
  totalAdditions: number;
  totalDeletions: number;
  error: string | null;
};

const emptyStatus: GitStatusState = {
  branchName: "",
  files: [],
  stagedFiles: [],
  unstagedFiles: [],
  totalAdditions: 0,
  totalDeletions: 0,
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
export function useGitStatus(activeWorkspace: WorkspaceInfo | null) {
  const [status, setStatus] = useState<GitStatusState>(emptyStatus);
  const requestIdRef = useRef(0);
  const pendingRequestIdsRef = useRef(new Set<number>());
  const workspaceIdRef = useRef<string | null>(activeWorkspace?.id ?? null);
  const cachedStatusRef = useRef<Map<string, GitStatusState>>(new Map());
  const workspaceId = activeWorkspace?.id ?? null;

  const refresh = useCallback(() => {
    if (workspaceIdRef.current !== workspaceId) {
      return;
    }
    if (!workspaceId) {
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
          workspaceIdRef.current !== workspaceId
        ) {
          return;
        }
        const cached = cachedStatusRef.current.get(workspaceId);
        const resolvedBranchName = data.branchName?.trim() || cached?.branchName || "";
        if (
          cached && !cached.error && cached.branchName === resolvedBranchName &&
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
          error: null,
        };
        setStatus(nextStatus);
        cachedStatusRef.current.set(workspaceId, nextStatus);
      })
      .catch((err) => {
        if (
          requestIdRef.current !== requestId ||
          workspaceIdRef.current !== workspaceId
        ) {
          return;
        }
        const message = err instanceof Error ? err.message : String(err);
        if (isMissingRepo(message)) {
          cachedStatusRef.current.delete(workspaceId);
          setStatus({ ...emptyStatus, error: message });
          return;
        }
        console.error("Failed to load git status", err);
        const cached = cachedStatusRef.current.get(workspaceId);
        const nextStatus = cached
          ? { ...cached, error: message }
          : { ...emptyStatus, branchName: "unknown", error: message };
        setStatus(nextStatus);
      })
      .finally(() => {
        pendingRequestIdsRef.current.delete(requestId);
      });
  }, [workspaceId]);

  useEffect(() => {
    if (workspaceIdRef.current !== workspaceId) {
      workspaceIdRef.current = workspaceId;
      requestIdRef.current += 1;
      pendingRequestIdsRef.current.clear();
      if (!workspaceId) {
        setStatus(emptyStatus);
        return;
      }
      const cached = cachedStatusRef.current.get(workspaceId);
      setStatus(cached ?? emptyStatus);
    }
  }, [workspaceId]);

  useEffect(() => {
    if (!workspaceId) {
      setStatus(emptyStatus);
      return;
    }

    const fetchStatus = () => {
      if (pendingRequestIdsRef.current.size === 0) {
        refresh()?.catch(() => {});
      }
    };

    fetchStatus();
    const interval = window.setInterval(fetchStatus, REFRESH_INTERVAL_MS);

    return () => {
      window.clearInterval(interval);
    };
  }, [refresh, workspaceId]);

  return { status, refresh };
}
