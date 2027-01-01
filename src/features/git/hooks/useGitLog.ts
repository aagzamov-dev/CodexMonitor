import type { GitLogEntry, GitLogResponse, WorkspaceInfo } from "../../../types";
import { getGitLog } from "../../../services/tauri";
import { useGitRefresh } from "./useGitRefresh";

const emptyLog: GitLogResponse = {
  entries: [],
  total: 0,
  ahead: 0,
  behind: 0,
  aheadEntries: [],
  behindEntries: [],
  upstream: null,
};

function sameEntries(previous: GitLogEntry[], next: GitLogEntry[]) {
  return previous.length === next.length && previous.every((entry, index) => {
    const other = next[index];
    return entry.sha === other.sha && entry.summary === other.summary &&
      entry.author === other.author && entry.timestamp === other.timestamp;
  });
}

const options = {
  name: "log",
  cacheLimit: 24,
  interval: 10000,
  maxInterval: 60000,
  async load(workspaceId: string, cached: GitLogResponse | null): Promise<GitLogResponse> {
    const data = await getGitLog(workspaceId);
    if (
      cached && cached.total === data.total && cached.ahead === data.ahead && cached.behind === data.behind &&
      cached.upstream === data.upstream && sameEntries(cached.entries, data.entries) &&
      sameEntries(cached.aheadEntries, data.aheadEntries) && sameEntries(cached.behindEntries, data.behindEntries)
    ) {
      return cached;
    }
    return data;
  },
};

export function useGitLog(activeWorkspace: WorkspaceInfo | null, enabled: boolean) {
  const { data, isLoading, error, refresh } = useGitRefresh(activeWorkspace, enabled, options);
  return { ...(data ?? emptyLog), isLoading, error, refresh };
}
