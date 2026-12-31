import type { WorkspaceInfo } from "@/types";

export function isChatFolder(workspace: WorkspaceInfo) {
  return !workspace.codexProject && !workspace.parentId &&
    /\/Documents\/Codex\/\d{4}-\d{2}-\d{2}\/[^/]+\/?$/i.test(workspace.path.replace(/\\/g, "/"));
}
