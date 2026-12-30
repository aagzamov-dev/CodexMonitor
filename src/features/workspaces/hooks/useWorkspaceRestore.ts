import { useMachineActive } from "@app/hooks/machineSession";
import { useEffect, useRef } from "react";
import type { WorkspaceInfo } from "../../../types";

const INITIAL_THREAD_LIST_MAX_PAGES = 6;

type WorkspaceRestoreOptions = {
  workspaces: WorkspaceInfo[];
  hasLoaded: boolean;
  deferred?: boolean;
  connectWorkspace: (workspace: WorkspaceInfo) => Promise<void>;
  listThreadsForWorkspaces: (
    workspaces: WorkspaceInfo[],
    options?: { preserveState?: boolean; maxPages?: number },
  ) => Promise<void>;
};

export function useWorkspaceRestore({
  workspaces,
  hasLoaded,
  deferred = false,
  connectWorkspace,
  listThreadsForWorkspaces,
}: WorkspaceRestoreOptions) {
  const machineActive = useMachineActive();
  const restoredWorkspaces = useRef(new Set<string>());

  useEffect(() => {
    if (!hasLoaded || deferred) {
      return;
    }
    const pending = workspaces.filter(
      (workspace) => !restoredWorkspaces.current.has(workspace.id),
    );
    if (pending.length === 0) {
      return;
    }
    pending.forEach((workspace) => {
      restoredWorkspaces.current.add(workspace.id);
    });
    void (async () => {
      // thread/list covers the entire Codex home. Only open one session for
      // discovered projects until the user chooses a particular conversation.
      const discovered = pending.filter(entry => entry.codexProject?.discovered);
      const targets = pending.filter(entry => !entry.codexProject?.discovered);
      const connected: WorkspaceInfo[] = [];
      for (const workspace of targets) {
        if (!machineActive()) return;
        try {
          if (!workspace.connected) await connectWorkspace(workspace);
          connected.push({ ...workspace, connected: true });
        } catch {
          // Manual connections can be retried from the sidebar.
        }
      }
      if (discovered.length && !connected.length) {
        let requester = workspaces.find(entry => entry.connected);
        if (!requester) {
          for (const entry of discovered) {
            if (!machineActive()) return;
            try {
              await connectWorkspace(entry);
              requester = { ...entry, connected: true };
              break;
            } catch {
              // A saved folder may be temporarily unavailable.
            }
          }
        }
        if (!requester) return;
        connected.push(requester);
      }
      if (connected.length && machineActive()) {
        await listThreadsForWorkspaces([
          ...connected,
          ...discovered.filter(entry => entry.id !== connected[0].id),
        ], { maxPages: INITIAL_THREAD_LIST_MAX_PAGES });
      }
    })();
  }, [connectWorkspace, deferred, hasLoaded, listThreadsForWorkspaces, machineActive, workspaces]);
}
