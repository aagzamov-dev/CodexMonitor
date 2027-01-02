import { showWorkspaceConnectionError } from "./workspaceConnectionError";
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
    options?: { preserveState?: boolean; maxPages?: number; knownWorkspaces?: WorkspaceInfo[] },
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
      let lastError: unknown;
      for (const workspace of targets) {
        if (!machineActive()) return;
        try {
          if (!workspace.connected) await connectWorkspace(workspace);
          connected.push({ ...workspace, connected: true });
        } catch (error) {
          lastError = error;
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
            } catch (error) {
              lastError = error;
            }
          }
        }
        if (requester) connected.push(requester);
      }
      if (!machineActive()) return;
      if (!connected.length) {
        if (!workspaces.some(entry => entry.connected)) showWorkspaceConnectionError(lastError);
      } else {
        await listThreadsForWorkspaces([
          ...connected,
          ...discovered.filter(entry => entry.id !== connected[0].id),
        ], { maxPages: INITIAL_THREAD_LIST_MAX_PAGES, knownWorkspaces: workspaces });
      }
    })();
  }, [connectWorkspace, deferred, hasLoaded, listThreadsForWorkspaces, machineActive, workspaces]);
}
