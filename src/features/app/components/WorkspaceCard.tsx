import { ChevronRight, Folder, Plus } from "lucide-react";
import type { MouseEvent } from "react";

import type { WorkspaceInfo } from "../../../types";

type WorkspaceCardProps = {
  reorderProps?: React.HTMLAttributes<HTMLButtonElement>;
  insertion?: "before" | "after";
  workspace: WorkspaceInfo;
  workspaceName?: React.ReactNode;
  summary?: string | null;
  isActive: boolean;
  isCollapsed: boolean;
  addMenuOpen: boolean;
  addMenuWidth: number;
  onSelectWorkspace: (id: string) => void;
  onShowWorkspaceMenu: (event: MouseEvent, workspaceId: string) => void;
  onToggleWorkspaceCollapse: (workspaceId: string, collapsed: boolean) => void;
  onConnectWorkspace: (workspace: WorkspaceInfo) => void;
  onToggleAddMenu: (anchor: {
    workspaceId: string;
    top: number;
    left: number;
    width: number;
  } | null) => void;
  children?: React.ReactNode;
};

export function WorkspaceCard({
  workspace,
  reorderProps,
  insertion,
  workspaceName,
  summary = null,
  isActive,
  isCollapsed,
  addMenuOpen,
  addMenuWidth,
  onSelectWorkspace,
  onShowWorkspaceMenu,
  onToggleWorkspaceCollapse,
  onConnectWorkspace,
  onToggleAddMenu,
  children,
}: WorkspaceCardProps) {
  const contentCollapsedClass = isCollapsed ? " collapsed" : "";

  return (
    <div className="workspace-card" data-insertion={insertion}>
      <div
        className={`workspace-row ${isActive ? "active" : ""}`}
        onContextMenu={(event) => onShowWorkspaceMenu(event, workspace.id)}
      >
        <button
          className={`workspace-toggle ${isCollapsed ? "" : "expanded"}`}
          onClick={() => onToggleWorkspaceCollapse(workspace.id, !isCollapsed)}
          aria-label={isCollapsed ? "Show agents" : "Hide agents"}
          aria-expanded={!isCollapsed}
        >
          <ChevronRight size={14} className="workspace-toggle-icon" aria-hidden />
        </button>
        <button
          {...reorderProps}
          className="workspace-copy"
          onClick={() => onSelectWorkspace(workspace.id)}
          title={workspace.path}
          aria-label={workspace.name}
          aria-current={isActive ? "page" : undefined}
        >
          <span className="project-row-title">
            <Folder size={16} aria-hidden />
            <span className="workspace-name">{workspaceName ?? workspace.name}</span>
          </span>
          {summary && <span className="workspace-summary">{summary}</span>}
        </button>
        <div className="workspace-actions">
          <button
            className="ghost workspace-add"
            onClick={(event) => {
              event.stopPropagation();
              const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
              const left = Math.min(
                Math.max(rect.left, 12),
                window.innerWidth - addMenuWidth - 12,
              );
              const top = rect.bottom + 8;
              onToggleAddMenu(
                addMenuOpen
                  ? null
                  : {
                      workspaceId: workspace.id,
                      top,
                      left,
                      width: addMenuWidth,
                    },
              );
            }}
            data-tauri-drag-region="false"
            aria-label="Add agent options"
            aria-expanded={addMenuOpen}
          >
            <Plus size={15} aria-hidden />
          </button>
          {!workspace.connected && (!workspace.codexProject?.discovered || isActive) && (
            <button
              className="connect"
              title="Connect workspace context to the shared Codex server"
              onClick={(event) => {
                event.stopPropagation();
                onConnectWorkspace(workspace);
              }}
            >
              connect
            </button>
          )}
        </div>
      </div>
      <div
        className={`workspace-card-content${contentCollapsedClass}`}
        aria-hidden={isCollapsed}
        inert={isCollapsed ? true : undefined}
      >
        <div className="workspace-card-content-inner">{children}</div>
      </div>
    </div>
  );
}
