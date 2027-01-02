import { UpdateButton } from "@/features/update/components/UpdateButton";
import { monitorAccountHistoryNotice, type MonitorAccountMenu } from "../hooks/useMonitorAccounts";
import { useState } from "react";
import AppWindow from "lucide-react/dist/esm/icons/app-window";
import ChevronUp from "lucide-react/dist/esm/icons/chevron-up";
import CircleHelp from "lucide-react/dist/esm/icons/circle-help";
import ChartPie from "lucide-react/dist/esm/icons/chart-pie";
import Keyboard from "lucide-react/dist/esm/icons/keyboard";
import LogOut from "lucide-react/dist/esm/icons/log-out";
import ScrollText from "lucide-react/dist/esm/icons/scroll-text";
import Settings from "lucide-react/dist/esm/icons/settings";
import User from "lucide-react/dist/esm/icons/user";
import type { RateLimitWindow } from "@/types";
import { pairedHost } from "@services/pairedHost";
import { paired } from "@services/tauri";
import { PopoverSurface } from "../../design-system/components/popover/PopoverPrimitives";
import { useMenuController } from "../hooks/useMenuController";

type SidebarBottomRailProps = {
  sessionPercent: number | null;
  weeklyPercent: number | null;
  primary?: RateLimitWindow | null;
  secondary?: RateLimitWindow | null;
  plan?: string | null;
  displayName?: string;
  creditsLabel: string | null;
  showWeekly: boolean;
  onOpenSettings: (section?: "shortcuts" | "about") => void;
  onOpenDebug: () => void;
  showDebugButton: boolean;
  showAccountSwitcher: boolean;
  accountLabel: string;
  accountActionLabel: string;
  accountDisabled: boolean;
  monitorAccountMenu?: MonitorAccountMenu;
  accountSwitching: boolean;
  accountCancelDisabled: boolean;
  onSwitchAccount: () => void;
  onCancelSwitchAccount: () => void;
};

function Ring({ percent }: { percent: number | null }) {
  return <svg className="quota-ring" viewBox="0 0 24 24" aria-hidden>
    <circle cx="12" cy="12" r="10" stroke="currentColor" opacity=".2" />
    {percent !== null && <circle cx="12" cy="12" r="10" pathLength="100"
      stroke={percent <= 10 ? "var(--status-warning, #e9ae55)" : "var(--quota-color)"}
      strokeDasharray={`${percent} 100`} transform="rotate(-90 12 12)" />}
  </svg>;
}

function UsageRow({ label, limit, percent }: {
  label: string; limit?: RateLimitWindow | null; percent: number | null;
}) {
  const timestamp = limit?.resetsAt;
  const date = timestamp && timestamp > 0
    ? new Date(timestamp < 1e12 ? timestamp * 1000 : timestamp) : null;
  const minutes = limit?.windowDurationMins;
  const title = minutes === 10080 ? "Weekly limit" : minutes === 1440 ? "Daily limit"
    : minutes && minutes > 0 ? (minutes % 60 ? `${minutes}-minute limit` : `${minutes / 60}-hour limit`) : label;
  return <div className="quota-detail">
    <Ring percent={percent} />
    <span>{title}</span><strong>{percent === null ? "—" : `${percent}% left`}</strong>
    {date && Number.isFinite(date.getTime()) && <small>Resets {date.toLocaleString(undefined, {
      weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
    })}</small>}
  </div>;
}

export function SidebarBottomRail(props: SidebarBottomRailProps) {
  const { primary, secondary, sessionPercent, weeklyPercent, accountLabel, onOpenSettings } = props;
  const local = props.monitorAccountMenu;
  const menu = useMenuController();
  const [usage, setUsage] = useState(false);
  const percent = sessionPercent ?? weeklyPercent;
  const parts = accountLabel.split("@")[0].split(/[._+-]+/).filter(Boolean);
  const first = parts[0] ?? "";
  const name = props.displayName || (accountLabel.includes("@")
    ? first.charAt(0).toUpperCase() + first.slice(1) : accountLabel === "API key" ? accountLabel : "Account");
  const initials = (props.displayName?.split(/\s+/) ?? parts).slice(0, 2).map(part => part[0]).join("").toUpperCase();
  function openUsage() {
    setUsage(true);
    menu.open();
  }
  function action(run: () => void) {
    menu.close();
    run();
  }
  return <div className="sidebar-bottom-rail" ref={menu.containerRef}>
    <button type="button" className="profile-trigger" aria-label="Account" aria-haspopup="dialog"
      aria-expanded={menu.isOpen && !usage} onClick={() => {
        setUsage(false);
        const opening = usage || !menu.isOpen;
        menu.setOpen(opening);
        if (opening) void local?.refreshProfiles();
      }}>
      <span className="profile-avatar">{name === "Account" ? <User size={14} /> : initials}</span>
      <span className="profile-name">{name}</span><ChevronUp size={13} />
    </button>
    <UpdateButton />
    <button type="button" className="quota-trigger" aria-expanded={usage && menu.isOpen}
      aria-label={percent === null ? "Usage unavailable" : `Usage remaining, ${percent}% left`}
      onMouseEnter={() => { if (!menu.isOpen) openUsage(); }}
      onMouseLeave={() => { if (usage) menu.close(); }}
      onFocus={openUsage} onBlur={() => { if (usage) menu.close(); }} onClick={openUsage}>
      {percent === null ? "—" : `${percent}%`}
    </button>
    {menu.isOpen && (usage ? (
      <PopoverSurface className="rail-popup rail-usage" role="tooltip">
        <strong>Usage remaining</strong>
        {primary && <UsageRow label="Session" percent={sessionPercent} limit={primary} />}
        {props.showWeekly && <UsageRow label="Weekly limit" percent={weeklyPercent} limit={secondary} />}
        {!primary && !secondary && <small>Usage unavailable</small>}
        {props.creditsLabel && <small>{props.creditsLabel}</small>}
      </PopoverSurface>
    ) : (
      <PopoverSurface className="rail-popup" role="dialog" aria-label="Account">
        <div className="profile-details"><strong>{name}</strong>
          {props.plan && <span>{props.plan}</span>}
          <small>{accountLabel}</small>
        </div>
        <button onClick={() => action(() => onOpenSettings())}><Settings />Settings</button>
        <button onClick={openUsage}><ChartPie />Usage</button>
        {local && <>
          <hr />
          <small className="account-history-notice">{monitorAccountHistoryNotice}</small>
          {local.accounts.map(({ id, label }) => {
            const current = id === local.activeId;
            const openLabel = `Open ${label} in new window`;
            return (
              <div key={id} className="sidebar-switch-row">
                <button type="button" title={label}
                  aria-pressed={current}
                  disabled={local.switching || current}
                  onClick={() => action(() => void local.change(id))}>
                  <User aria-hidden /><span className="account-label">{label}</span>
                  {current && <small>Current</small>}
                </button>
                {!current && (
                  <button type="button" className="sidebar-new-window"
                    aria-label={openLabel} title={openLabel} disabled={local.switching}
                    onClick={() => action(() => void local.change(id, true))}>
                    <AppWindow size={18} aria-hidden />
                  </button>
                )}
              </div>
            );
          })}
          <button type="button" disabled={local.busy || local.switching}
            onClick={() => void local.change()}>
            <User />{local.switching ? "Switching account…" : "Add account"}
          </button>
          {local.busy && <small>Finish active turns to add an account</small>}
        </>}
        {!local && props.showAccountSwitcher && !pairedHost && <button disabled={props.accountDisabled}
          onClick={props.onSwitchAccount}><User />{props.accountActionLabel}</button>}
        {!local && props.accountSwitching && <button disabled={props.accountCancelDisabled}
          onClick={props.onCancelSwitchAccount}>Cancel account switch</button>}
        <hr />
        <button onClick={() => action(() => onOpenSettings("shortcuts"))}><Keyboard />Keyboard shortcuts</button>
        <button onClick={() => action(() => onOpenSettings("about"))}><CircleHelp />Help &amp; about</button>
        {props.showDebugButton && <button onClick={() => action(props.onOpenDebug)}><ScrollText />Debug log</button>}
        {pairedHost && <button onClick={() => action(() => void paired.returnToMain(true))}><LogOut />Disconnect</button>}
      </PopoverSurface>
    ))}
  </div>;
}
