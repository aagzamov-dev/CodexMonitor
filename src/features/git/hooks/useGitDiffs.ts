import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getGitDiffs } from "../../../services/tauri";
import type { GitFileDiff, GitFileStatus, WorkspaceInfo } from "../../../types";

type GitDiffState = {
  diffs: GitFileDiff[];
  isLoading: boolean;
  error: string | null;
};

const emptyState: GitDiffState = {
  diffs: [],
  isLoading: false,
  error: null,
};

export function useGitDiffs(
  activeWorkspace: WorkspaceInfo | null,
  files: GitFileStatus[],
  enabled: boolean,
  ignoreWhitespaceChanges: boolean,
  path?: string,
  section?: string,
  diffVersion?: string,
) {
  const [state, setState] = useState<GitDiffState>(emptyState);
  const requestIdRef = useRef(0);
  const cacheKeyRef = useRef<string | null>(null);
  const cachedDiffsRef = useRef<Map<string, GitFileDiff[]>>(new Map());

  const fileKey = useMemo(
    () =>
      files
        .map(
          (file) =>
            `${file.path}:${file.status}:${file.additions}:${file.deletions}`,
        )
        .sort()
        .join("|"),
    [files],
  );

  const workspaceId = activeWorkspace?.id;
  const scope = JSON.stringify([activeWorkspace?.path, activeWorkspace?.settings.gitRoot, ignoreWhitespaceChanges, path, section]);
  const cacheKey = workspaceId ? JSON.stringify([workspaceId, scope]) : null;
  const refresh = useCallback(async () => {
    if (!enabled || !workspaceId || !cacheKey || cacheKeyRef.current !== cacheKey) {
      return;
    }
    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    setState((prev) => ({ ...prev, isLoading: true, error: null }));
    try {
      const diffs = path ? await getGitDiffs(workspaceId, path, section) : await getGitDiffs(workspaceId);
      if (
        requestIdRef.current !== requestId ||
        cacheKeyRef.current !== cacheKey
      ) {
        return;
      }
      setState({ diffs, isLoading: false, error: null });
      if (!path) cachedDiffsRef.current.set(cacheKey, diffs);
    } catch (error) {
      console.error("Failed to load git diffs", error);
      if (
        requestIdRef.current !== requestId ||
        cacheKeyRef.current !== cacheKey
      ) {
        return;
      }
      setState({
        diffs: [],
        isLoading: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }, [enabled, workspaceId, path, section, cacheKey]);

  useEffect(() => {
    if (cacheKeyRef.current !== cacheKey) {
      cacheKeyRef.current = cacheKey;
      requestIdRef.current += 1;
      if (!cacheKey) {
        setState(emptyState);
        return;
      }
      const cached = cachedDiffsRef.current.get(cacheKey);
      setState({
        diffs: cached ?? [],
        isLoading: false,
        error: null,
      });
    }
  }, [cacheKey]);

  useEffect(() => {
    if (!enabled) {
      return;
    }
    void refresh();
  }, [enabled, fileKey, refresh, diffVersion]);

  const visible = cacheKeyRef.current === cacheKey ? state : emptyState;
  const orderedDiffs = useMemo(() => {
    const diffByPath = new Map(
      visible.diffs.map((entry) => [entry.path, entry]),
    );
    return files.map((file) => {
      const entry = diffByPath.get(file.path);
      return {
        path: file.path,
        status: file.status,
        diff: entry?.diff ?? "",
        oldLines: entry?.oldLines,
        newLines: entry?.newLines,
        isImage: entry?.isImage,
        oldImageData: entry?.oldImageData,
        newImageData: entry?.newImageData,
        oldImageMime: entry?.oldImageMime,
        newImageMime: entry?.newImageMime,
      };
    });
  }, [files, visible.diffs]);

  return {
    diffs: orderedDiffs,
    isLoading: visible.isLoading,
    error: visible.error,
    refresh,
  };
}
