import { pairedPrefix } from "@services/pairedStorage";
import { useEffect, useMemo, useRef } from "react";
import { useMachinePrefix } from "../hooks/machineSession";
import type { ThreadSummary } from "@/types";
import type { WorkspaceGroupSection } from "./sidebarTypes";

type Preview = { id: string; name: string; titles: string[] };

function readPreview(key: string): Preview[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(rows)) return [];
    return rows.slice(0, 50).filter((row): row is Preview =>
      typeof row?.id === "string" && typeof row.name === "string" &&
      Array.isArray(row.titles) && row.titles.length <= 5 &&
      row.titles.every((title: unknown) => typeof title === "string")
    );
  } catch {
    return [];
  }
}

export function useSidebarPreview(
  loaded: boolean,
  groups: WorkspaceGroupSection[],
  collapsed: Set<string>,
  ungroupedId: string | null,
  threads: Record<string, ThreadSummary[]>,
  loading: Record<string, boolean>,
) {
  const key = useMachinePrefix() + "codexmonitor.sidebarPreview.v1";
  const saved = useMemo(() => readPreview(key), [key]);
  const titles = useMemo(() => new Map(saved.map(row => [row.id, row.titles])), [saved]);
  const previous = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!loaded) return;
    const rows: Preview[] = [];
    for (const group of groups) {
      const toggle = group.id ?? ungroupedId;
      if (toggle && collapsed.has(toggle)) continue;
      for (const workspace of group.workspaces) {
        if (rows.length >= 50) break;
        const { id, name, settings } = workspace;
        const chats = threads[id];
        let recent: string[] = [];
        if (!settings.sidebarCollapsed) {
          if (chats?.length) {
            recent = chats.slice(0, 5).map(chat => chat.name.slice(0, 160));
          } else if (loading[id] || (!chats && loading[id] === undefined)) {
            recent = titles.get(id) ?? [];
          }
        }
        rows.push({ id, name: name.slice(0, 160), titles: recent });
      }
    }
    const value = JSON.stringify(rows);
    if (previous.current === key + value) return;
    try {
      localStorage.setItem(key, value);
      previous.current = key + value;
    } catch {
      // Startup labels are optional when storage is unavailable.
    }
  }, [loaded, groups, collapsed, ungroupedId, threads, loading, titles, key]);
  return { saved, titles };
}

export function PreviewTitles({ titles }: { titles: string[] }) {
  return (
    <div className="thread-list" aria-busy="true">
      {titles.map((title, index) => (
        <div className="thread-row sidebar-preview" key={index}>
          <span className="thread-status" aria-hidden="true" />
          <span className="thread-name">{title}</span>
        </div>
      ))}
    </div>
  );
}

export function PairedStartupPreview({ scope, host }: {
  scope: string;
  host: { environmentId: string; name: string };
}) {
  const key = pairedPrefix(scope, host.environmentId) + "codexmonitor.sidebarPreview.v1";
  const projects = useMemo(() => readPreview(key).slice(0, 4), [key]);
  return (
    <div className="machine-preview" role="status">
      <strong>Connecting to {host.name}…</strong>
      {projects.map(project => (
        <div key={project.id}>
          <span>{project.name}</span>
          {project.titles.slice(0, 2).map((title, index) => <small key={index}>{title}</small>)}
        </div>
      ))}
    </div>
  );
}
