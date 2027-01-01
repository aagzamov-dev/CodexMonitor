import { useRef, useState, type CSSProperties } from "react";
import Check from "lucide-react/dist/esm/icons/check";
import Image from "lucide-react/dist/esm/icons/image";
import PaletteIcon from "lucide-react/dist/esm/icons/palette";
import type { AppSettings } from "@/types";
import {
  defaultAppearance,
  presets,
  useAppearance,
  type Palette,
} from "@app/hooks/useAppearance";
import { SettingsSection } from "@/features/design-system/components/settings/SettingsPrimitives";
import { SettingsAppearancePreview } from "./SettingsAppearancePreview";
import "@/styles/settings-appearance.css";

type SettingsAppearanceSectionProps = {
  appSettings: AppSettings;
  onUpdateAppSettings: (next: AppSettings) => Promise<void>;
  reduceTransparency: boolean;
  onToggleTransparency: (value: boolean) => void;
};

const paletteOptions = [
  ["default", "Default"],
  ["midnight", "Midnight"],
  ["graphite", "Graphite"],
  ["nord", "Nord"],
  ["forest", "Forest"],
  ["amethyst", "Amethyst"],
  ["custom", "Custom"],
] as const;

const colorFields = [
  ["accent", "Accent"],
  ["background", "Background"],
  ["sidebar", "Sidebar"],
  ["bubble", "User messages"],
  ["text", "Text"],
] as const;

const backgroundModes = ["Solid", "Glass", "Wallpaper"] as const;
type BackgroundMode = (typeof backgroundModes)[number];

function presetStyle(colors: Palette): CSSProperties {
  return {
    "--preset-background": colors.background,
    "--preset-sidebar": colors.sidebar,
    "--preset-accent": colors.accent,
  } as CSSProperties;
}

function ColorField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);

  return (
    <div className="appearance-color-field">
      <span className="settings-field-label">{label}</span>
      <div className="appearance-color-inputs">
        <input
          type="color"
          aria-label={`${label} color`}
          value={value}
          onChange={(event) => {
            setDraft(null);
            onChange(event.target.value);
          }}
        />
        <input
          type="text"
          className="settings-input settings-input--compact"
          aria-label={`${label} hex`}
          spellCheck={false}
          maxLength={7}
          value={draft ?? value}
          onChange={(event) => {
            const next = event.target.value;
            setDraft(next);
            if (/^#?[a-f\d]{6}$/i.test(next)) {
              onChange(`#${next.replace(/^#/, "").toLowerCase()}`);
            }
          }}
          onBlur={() => setDraft(null)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
      </div>
    </div>
  );
}

function AppearanceRange({
  label,
  value,
  min = 0,
  max = 100,
  unit = "%",
  displayValue,
  onChange,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  unit?: string;
  displayValue?: string;
  onChange: (value: number) => void;
}) {
  return (
    <label className="appearance-range">
      <span className="settings-field-label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        aria-label={label}
        aria-valuetext={displayValue ?? `${value}${unit}`}
        onChange={(event) => onChange(event.target.valueAsNumber)}
      />
      <span className="appearance-range-value">{displayValue ?? `${value}${unit}`}</span>
    </label>
  );
}

export function SettingsAppearanceSection({
  appSettings,
  onUpdateAppSettings,
  reduceTransparency,
  onToggleTransparency,
}: SettingsAppearanceSectionProps) {
  const { appearance, update, wallpaperUrl, importWallpaper, removeWallpaper, reset } =
    useAppearance();
  const wallpaperInput = useRef<HTMLInputElement>(null);
  const [wallpaperBusy, setWallpaperBusy] = useState(false);
  const [wallpaperError, setWallpaperError] = useState<string | null>(null);
  const backgroundMode = appearance.wallpaper ? "Wallpaper" : reduceTransparency ? "Solid" : "Glass";

  function selectBackground(mode: BackgroundMode) {
    setWallpaperError(null);
    update({ wallpaper: mode === "Wallpaper" });
    if (mode !== "Wallpaper") {
      onToggleTransparency(mode === "Solid");
    }
  }

  async function changeWallpaper(operation: () => Promise<void>, fallback: string) {
    setWallpaperError(null);
    setWallpaperBusy(true);
    try {
      await operation();
    } catch (error) {
      setWallpaperError(error instanceof Error ? error.message : fallback);
    } finally {
      setWallpaperBusy(false);
    }
  }

  return (
    <SettingsSection title="Appearance" className="settings-appearance">
      <SettingsAppearancePreview appearance={appearance} wallpaperUrl={wallpaperUrl} mode={backgroundMode} />

      <div className="appearance-group">
        <div className="appearance-group-heading">
          <span className="appearance-group-title" id="appearance-palette-label">Color palette</span>
          <label className="appearance-theme">
            <span className="settings-field-label">Theme</span>
            <select
              className="settings-select settings-select--compact"
              value={appearance.theme ?? appSettings.theme}
              aria-label="Theme"
              onChange={(event) => {
                const theme = event.target.value as AppSettings["theme"];
                update({ scheme: "default", theme });
                void onUpdateAppSettings({ ...appSettings, theme });
              }}
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
              <option value="dim">Dim</option>
            </select>
          </label>
        </div>
        <div className="appearance-palette-grid" role="group" aria-labelledby="appearance-palette-label">
          {paletteOptions.map(([scheme, label]) => {
            const selected = scheme === appearance.scheme;
            return (
              <button
                key={scheme}
                type="button"
                className="appearance-palette"
                aria-pressed={selected}
                onClick={() => update({ scheme })}
              >
                <span
                  className="appearance-palette-swatch"
                  aria-hidden="true"
                  style={scheme === "default" || scheme === "custom" ? undefined : presetStyle(presets[scheme])}
                >
                  {scheme === "custom" && <PaletteIcon />}
                </span>
                <span className="appearance-palette-label">
                  {label}
                  {selected && <Check aria-hidden="true" />}
                </span>
              </button>
            );
          })}
        </div>
        {appearance.scheme === "custom" && (
          <>
            <div className="appearance-color-grid">
              {colorFields.map(([key, label]) => (
                <ColorField
                  key={key}
                  label={label}
                  value={appearance.colors[key]}
                  onChange={(value) => update({ colors: { ...appearance.colors, [key]: value } })}
                />
              ))}
            </div>
            <div className="settings-help">
              Text contrast adjusts automatically when a color combination is hard to read.
            </div>
          </>
        )}
      </div>

      <div className="appearance-group">
        <div className="appearance-group-heading">
          <span className="appearance-group-title" id="appearance-background-label">Background</span>
          <div className="appearance-background-modes" role="group" aria-labelledby="appearance-background-label">
            {backgroundModes.map((mode) => (
              <button
                type="button"
                key={mode}
                aria-pressed={backgroundMode === mode}
                disabled={wallpaperBusy}
                onClick={() => selectBackground(mode)}
              >
                {mode}
              </button>
            ))}
          </div>
        </div>

        {backgroundMode === "Glass" && (
          <AppearanceRange
            label="Glass opacity"
            value={appearance.glassOpacity}
            min={20}
            displayValue={appearance.glassOpacity === defaultAppearance.glassOpacity ? "Theme default" : undefined}
            onChange={(glassOpacity) => update({ glassOpacity })}
          />
        )}

        {backgroundMode === "Wallpaper" && (
          <>
            <div className="appearance-wallpaper">
              <Image size={16} aria-hidden="true" />
              <div className="appearance-wallpaper-description">
                <div className="settings-field-label">{wallpaperUrl ? "Wallpaper image" : "Choose a wallpaper"}</div>
                <div className="settings-help">PNG, JPEG or WebP</div>
              </div>
              <input
                ref={wallpaperInput}
                type="file"
                aria-label="Wallpaper image file"
                hidden
                accept="image/png,image/jpeg,image/webp"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) {
                    void changeWallpaper(() => importWallpaper(file), "Could not load the wallpaper.");
                  }
                }}
              />
              <div className="appearance-wallpaper-actions">
                <button
                  type="button"
                  className="ghost settings-button-compact"
                  disabled={wallpaperBusy}
                  onClick={() => wallpaperInput.current?.click()}
                >
                  {wallpaperUrl ? "Replace image" : "Choose image"}
                </button>
                {wallpaperUrl && (
                  <button
                    type="button"
                    className="ghost settings-button-compact"
                    disabled={wallpaperBusy}
                    onClick={() => void changeWallpaper(removeWallpaper, "Could not remove the wallpaper.")}
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
            {wallpaperBusy && <div role="status" className="settings-help">Updating wallpaper…</div>}
            {wallpaperError && <div role="alert" className="settings-help settings-help-error">{wallpaperError}</div>}
            {wallpaperUrl && (
              <>
                <label className="appearance-scope">
                  <span className="settings-field-label">Apply wallpaper to</span>
                  <select
                    className="settings-select settings-select--compact"
                    value={appearance.scope}
                    onChange={(event) => update({ scope: event.target.value === "app" ? "app" : "chat" })}
                  >
                    <option value="chat">Chat only</option>
                    <option value="app">Entire app</option>
                  </select>
                </label>
                <AppearanceRange label="Wallpaper visibility" value={appearance.visibility} onChange={(visibility) => update({ visibility })} />
                <AppearanceRange label="Wallpaper blur" value={appearance.blur} max={32} unit="px" onChange={(blur) => update({ blur })} />
                <AppearanceRange label="Wallpaper overlay" value={appearance.overlay} onChange={(overlay) => update({ overlay })} />
              </>
            )}
          </>
        )}
      </div>

      <div className="appearance-group">
        <AppearanceRange
          label="Menu opacity"
          value={appearance.menuOpacity}
          min={80}
          onChange={(menuOpacity) => update({ menuOpacity })}
        />
      </div>

      <div className="appearance-footer">
        <button
          type="button"
          className="ghost settings-button-compact"
          disabled={wallpaperBusy}
          onClick={() => {
            setWallpaperError(null);
            reset();
          }}
        >
          Reset appearance
        </button>
      </div>
    </SettingsSection>
  );
}
