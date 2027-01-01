import { useEffect, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { AppSettings } from "@/types";
import { buildShortcutValue } from "@utils/shortcuts";
import type { ShortcutSettingKey } from "@settings/components/settingsTypes";
import { SHORTCUT_DRAFT_KEY_BY_SETTING } from "@settings/components/settingsViewConstants";
import { buildShortcutDrafts } from "@settings/components/settingsViewHelpers";

type UseSettingsShortcutDraftsParams = {
  appSettings: AppSettings;
  onUpdateAppSettings: (next: AppSettings) => Promise<void>;
};

export const useSettingsShortcutDrafts = ({
  appSettings,
  onUpdateAppSettings,
}: UseSettingsShortcutDraftsParams) => {
  const [shortcutDrafts, setShortcutDrafts] = useState(() =>
    buildShortcutDrafts(appSettings),
  );

  useEffect(() => {
    setShortcutDrafts(buildShortcutDrafts(appSettings));
  }, [appSettings]);

  const updateShortcut = async (key: ShortcutSettingKey, value: string | null) => {
    const draftKey = SHORTCUT_DRAFT_KEY_BY_SETTING[key];
    setShortcutDrafts((prev) => ({
      ...prev,
      [draftKey]: value ?? "",
    }));
    await onUpdateAppSettings({
      ...appSettings,
      [key]: value,
    });
  };

  const handleShortcutKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement>,
    key: ShortcutSettingKey,
  ) => {
    if (event.key === "Tab") {
      const modifiedTab = key.startsWith("activeChat") && (event.ctrlKey || event.altKey || event.metaKey);
      if (!modifiedTab && !(key === "composerCollaborationShortcut" && event.shiftKey)) return;
    }
    event.preventDefault();
    if (event.key === "Backspace" || event.key === "Delete") {
      void updateShortcut(key, null);
      return;
    }
    const value = buildShortcutValue(event.nativeEvent);
    if (!value) {
      return;
    }
    void updateShortcut(key, value);
  };

  const clearShortcut = (key: ShortcutSettingKey) => {
    void updateShortcut(key, null);
  };

  return {
    shortcutDrafts,
    handleShortcutKeyDown,
    clearShortcut,
  };
};
