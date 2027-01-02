import type { UpdateState } from "../hooks/useUpdater";

export function downloadPercent(progress: UpdateState["progress"]) {
  if (!progress?.totalBytes || progress.totalBytes <= 0) return null;
  return Math.min(100, Math.floor((progress.downloadedBytes / progress.totalBytes) * 100));
}
