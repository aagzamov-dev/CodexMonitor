import { useContext, useEffect, useState } from "react";
import type { AppSettings } from "@/types";
import {
  getAppBuildType,
  type AppBuildType,
} from "@services/tauri";
import { UpdaterContext } from "@/features/update/hooks/UpdaterContext";
import { pairedHost } from "@services/pairedHost";
import {
  SettingsSection,
  SettingsToggleRow,
  SettingsToggleSwitch,
} from "@/features/design-system/components/settings/SettingsPrimitives";

type SettingsAboutSectionProps = {
  appSettings: AppSettings;
  onToggleAutomaticAppUpdateChecks?: () => void;
};

export function SettingsAboutSection({
  appSettings,
  onToggleAutomaticAppUpdateChecks,
}: SettingsAboutSectionProps) {
  const [appBuildType, setAppBuildType] = useState<AppBuildType | "unknown">("unknown");
  const updater = useContext(UpdaterContext);
  const state = updater?.state;
  const enabled = Boolean(updater?.enabled);
  const manualOnly = import.meta.env.VITE_MANUAL_UPDATES !== "false";
  const checking = state?.stage === "checking";

  useEffect(() => {
    let active = true;
    const loadBuildType = async () => {
      try {
        const value = await getAppBuildType();
        if (active) {
          setAppBuildType(value);
        }
      } catch {
        if (active) {
          setAppBuildType("unknown");
        }
      }
    };
    void loadBuildType();
    return () => {
      active = false;
    };
  }, []);

  const buildDateValue = __APP_BUILD_DATE__.trim();
  const parsedBuildDate = Date.parse(buildDateValue);
  const buildDateLabel = Number.isNaN(parsedBuildDate)
    ? buildDateValue || "unknown"
    : new Date(parsedBuildDate).toLocaleString();

  return (
    <SettingsSection title="About" subtitle="App version, build metadata, and update controls.">
      <div className="settings-field">
        <div className="settings-help">
          Version: <code>{__APP_VERSION__}</code>
        </div>
        <div className="settings-help">
          Build type: <code>{appBuildType}</code>
        </div>
        <div className="settings-help">
          Branch: <code>{__APP_GIT_BRANCH__ || "unknown"}</code>
        </div>
        <div className="settings-help">
          Commit: <code>{__APP_COMMIT_HASH__ || "unknown"}</code>
        </div>
        <div className="settings-help">
          Build date: <code>{buildDateLabel}</code>
        </div>
      </div>
      <div className="settings-field">
        <div className="settings-label">App Updates</div>
        <SettingsToggleRow
          title="Automatically check for app updates"
          subtitle="Checks on first launch and daily while the app is open."
        >
          <SettingsToggleSwitch
            aria-label="Automatically check for app updates"
            disabled={updater !== null && (!enabled || manualOnly)}
            pressed={appSettings.automaticAppUpdateChecksEnabled}
            onClick={() => {
              onToggleAutomaticAppUpdateChecks?.();
            }}
          />
        </SettingsToggleRow>
        <div className="settings-help">
          Currently running version <code>{__APP_VERSION__}</code>
        </div>
        {!enabled && (
          <div className="settings-help">
            {pairedHost ? "Manage app updates from the main window." : "Updates are unavailable in this runtime."}
          </div>
        )}
        {manualOnly && enabled && (
          <div className="settings-help">This build opens GitHub to check for releases.</div>
        )}
        {state?.stage === "error" && (
          <div className="settings-help ds-text-danger" role="status">{state.error}</div>
        )}
        {state?.stage === "latest" && (
          <div className="settings-help" role="status">You’re up to date.</div>
        )}
        {state?.version && <div className="settings-help">Update available: <code>v{state.version}</code></div>}
        <div className="settings-controls">
          <button
            type="button"
            className="ghost"
            disabled={!enabled || checking || Boolean(state?.version && state.stage !== "available")}
            onClick={() => void updater?.checkForUpdates()}
          >
            {checking ? "Checking…" : "Check for updates"}
          </button>
          {state?.version && (
            <button type="button" className="primary" onClick={() => updater?.setDialogOpen(true)}>
              View update
            </button>
          )}
        </div>
      </div>
    </SettingsSection>
  );
}
