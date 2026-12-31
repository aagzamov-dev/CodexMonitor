import { useMemo, useSyncExternalStore } from "react";
import { useMachinePrefix } from "./machineSession";
import type { WorkspaceGroupSection } from "../components/sidebarTypes";

const changed = "codexmonitor:project-order";
function subscribe(refresh: () => void) {
  window.addEventListener(changed, refresh);
  window.addEventListener("storage", refresh);
  return () => {
    window.removeEventListener(changed, refresh);
    window.removeEventListener("storage", refresh);
  };
}

function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function parse(value: string | null): Map<string | null, string[]> {
  const result = new Map<string | null, string[]>();
  try {
    const entries: unknown = JSON.parse(value ?? "[]");
    if (!Array.isArray(entries)) return result;
    for (const entry of entries) {
      if (!Array.isArray(entry)) continue;
      const [group, ids] = entry;
      if ((group === null || typeof group === "string") && Array.isArray(ids)) {
        result.set(group, ids.filter((id): id is string => typeof id === "string"));
      }
    }
  } catch {
    // Ignore invalid saved preferences.
  }
  return result;
}

export function useProjectOrder(groups: WorkspaceGroupSection[]) {
  const key = useMachinePrefix() + "codexmonitor.projectOrder";
  const saved = useSyncExternalStore(subscribe, () => read(key));
  const orders = useMemo(() => parse(saved), [saved]);
  const orderedGroups = useMemo(() => groups.map(group => {
    const ids = orders.get(group.id);
    if (!ids?.length) return group;
    const ranks = new Map(ids.map((id, index) => [id, index]));
    const rank = (id: string) => ranks.get(id) ?? Infinity;
    return {
      ...group,
      workspaces: group.workspaces.slice().sort((a, b) => rank(a.id) - rank(b.id)),
    };
  }), [groups, orders]);

  function save(next: Map<string | null, string[]>) {
    try {
      if (next.size) localStorage.setItem(key, JSON.stringify([...next]));
      else localStorage.removeItem(key);
      window.dispatchEvent(new Event(changed));
    } catch {
      // Some webviews restrict storage.
    }
  }

  function moveProject(groupId: string | null, source: number, destination: number) {
    const ids = orderedGroups.find(group => group.id === groupId)?.workspaces.map(project => project.id);
    if (!ids || source === destination || !ids[source] || !ids[destination]) return;
    ids.splice(destination, 0, ...ids.splice(source, 1));
    save(new Map(orders).set(groupId, ids));
  }

  return {
    orderedGroups,
    moveProject,
    resetOrder: () => save(new Map()),
    hasManualOrder: orders.size > 0,
    hasGroupOrder: (groupId: string | null) => orders.has(groupId),
  };
}
