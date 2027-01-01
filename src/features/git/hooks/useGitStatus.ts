import type { GitFileStatus, WorkspaceInfo } from "../../../types";
import { getGitStatus } from "../../../services/tauri";
import { useGitRefresh } from "./useGitRefresh";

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

const options = {
  name: "status",
  cacheLimit: 32,
  interval: 3000,
  maxInterval: 24000,
  missingRepoInterval: 30000,
  async load(workspaceId: string, cached: GitStatusState | null): Promise<GitStatusState> {
    const data = await getGitStatus(workspaceId);
    const branchName = data.branchName?.trim() || cached?.branchName || "";
    if (
      cached && cached.diffVersion === data.diffVersion && cached.branchName === branchName &&
      cached.totalAdditions === data.totalAdditions && cached.totalDeletions === data.totalDeletions &&
      sameFiles(cached.files, data.files) && sameFiles(cached.stagedFiles, data.stagedFiles) &&
      sameFiles(cached.unstagedFiles, data.unstagedFiles)
    ) {
      return cached;
    }
    return { ...data, branchName, isRepository: true, error: null };
  },
};

export function useGitStatus(activeWorkspace: WorkspaceInfo | null, enabled: boolean | "once" | "verify" = true) {
  const { data, error, verified, refresh } = useGitRefresh(activeWorkspace, enabled, options);
  const status = data ?? emptyStatus;
  return { status: error ? { ...status, error } : status, refresh, verified };
}
