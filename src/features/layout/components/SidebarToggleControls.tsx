import { useState } from "react";
import PanelLeftClose from "lucide-react/dist/esm/icons/panel-left-close";
import PanelLeftOpen from "lucide-react/dist/esm/icons/panel-left-open";
import PanelRightClose from "lucide-react/dist/esm/icons/panel-right-close";
import PanelRightOpen from "lucide-react/dist/esm/icons/panel-right-open";

export type SidebarToggleProps = {
  isCompact: boolean;
  sidebarCollapsed: boolean;
  rightPanelCollapsed: boolean;
  onCollapseSidebar: () => void;
  onExpandSidebar: () => void;
  onCollapseRightPanel: () => void;
  onExpandRightPanel: () => void;
};

export function RightPanelCollapseButton({
  isCompact,
  rightPanelCollapsed,
  onCollapseRightPanel,
}: SidebarToggleProps) {
  if (isCompact || rightPanelCollapsed) {
    return null;
  }
  return (
    <button
      type="button"
      className="ghost main-header-action ds-tooltip-trigger"
      onClick={onCollapseRightPanel}
      data-tauri-drag-region="false"
      aria-label="Hide git sidebar"
      title="Hide git sidebar"
      data-tooltip="Hide git sidebar"
      data-tooltip-placement="bottom"
    >
      <PanelRightClose size={14} aria-hidden />
    </button>
  );
}

export function RightPanelExpandButton({
  isCompact,
  rightPanelCollapsed,
  onExpandRightPanel,
}: SidebarToggleProps) {
  if (isCompact || !rightPanelCollapsed) {
    return null;
  }
  return (
    <button
      type="button"
      className="ghost main-header-action ds-tooltip-trigger"
      onClick={onExpandRightPanel}
      data-tauri-drag-region="false"
      aria-label="Show git sidebar"
      title="Show git sidebar"
      data-tooltip="Show git sidebar"
      data-tooltip-placement="bottom"
    >
      <PanelRightOpen size={14} aria-hidden />
    </button>
  );
}

export function TitlebarSidebarToggle({
  isCompact,
  sidebarCollapsed,
  onCollapseSidebar,
  onExpandSidebar,
}: SidebarToggleProps) {
  const [tooltipDismissed, setTooltipDismissed] = useState(false);
  if (isCompact) {
    return null;
  }

  const label = sidebarCollapsed ? "Show threads sidebar" : "Hide threads sidebar";
  const Icon = sidebarCollapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <div className="titlebar-controls">
      <div className="titlebar-toggle">
        <button
          type="button"
          className="ghost main-header-action ds-tooltip-trigger"
          onClick={() => {
            setTooltipDismissed(true);
            if (sidebarCollapsed) {
              onExpandSidebar();
            } else {
              onCollapseSidebar();
            }
          }}
          onPointerLeave={() => setTooltipDismissed(false)}
          onBlur={() => setTooltipDismissed(false)}
          data-tauri-drag-region="false"
          aria-label={label}
          aria-expanded={!sidebarCollapsed}
          aria-controls="desktop-threads-sidebar"
          data-tooltip={tooltipDismissed ? undefined : label}
          data-tooltip-placement="bottom"
          data-tooltip-align="start"
        >
          <Icon size={14} aria-hidden />
        </button>
      </div>
    </div>
  );
}
