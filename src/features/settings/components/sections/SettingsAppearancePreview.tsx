import type { CSSProperties } from "react";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down";
import Circle from "lucide-react/dist/esm/icons/circle";
import Folder from "lucide-react/dist/esm/icons/folder";
import Plus from "lucide-react/dist/esm/icons/plus";
import { defaultAppearance, readableColor, resolvePalette, type Appearance } from "@app/hooks/useAppearance";

type SettingsAppearancePreviewProps = {
  appearance: Appearance;
  wallpaperUrl: string | null;
  mode: "Solid" | "Glass" | "Wallpaper";
};

export function SettingsAppearancePreview({
  appearance,
  wallpaperUrl,
  mode,
}: SettingsAppearancePreviewProps) {
  const colors = resolvePalette(appearance);
  const wallpaper = mode === "Wallpaper" ? wallpaperUrl : null;
  const glassOpacity = appearance.glassOpacity === defaultAppearance.glassOpacity
    ? undefined
    : `${appearance.glassOpacity}%`;
  const previewStyle = {
    "--preview-background": colors?.background,
    "--preview-sidebar": colors?.sidebar,
    "--preview-accent": colors?.accent,
    "--preview-bubble": colors?.bubble,
    "--preview-text": colors && readableColor(colors.text, colors.background),
    "--preview-sidebar-text": colors && readableColor(colors.text, colors.sidebar),
    "--preview-bubble-text": colors && readableColor(colors.text, colors.bubble),
    "--preview-glass-opacity": glassOpacity,
    "--preview-menu-opacity": `${appearance.menuOpacity}%`,
    "--preview-wallpaper-visibility": appearance.visibility / 100,
    "--preview-wallpaper-blur": `${appearance.blur / 2}px`,
    "--preview-wallpaper-overlay": `${appearance.overlay}%`,
  } as CSSProperties;

  return (
    <div
      className="appearance-preview"
      role="group"
      aria-label="Appearance preview"
      data-mode={mode.toLowerCase()}
      data-wallpaper-scope={wallpaper ? appearance.scope : undefined}
      style={previewStyle}
    >
      <div className="appearance-preview-ui" aria-hidden="true">
        {wallpaper && (
          <div className="appearance-preview-wallpaper">
            <img src={wallpaper} alt="" />
          </div>
        )}
        <div className="appearance-preview-sidebar">
          <span className="appearance-preview-project"><Folder /> Workspace</span>
          <span className="appearance-preview-thread"><Circle /> Composer layout</span>
        </div>
        <div className="appearance-preview-chat">
          <span className="appearance-preview-prompt">Refine the composer layout</span>
          <span>I’ll check the spacing and responsive states.</span>
          <div className="appearance-preview-composer">
            <Plus />
            <span>Follow up</span>
            <span className="appearance-preview-model">Model <ChevronDown /></span>
          </div>
        </div>
      </div>
    </div>
  );
}
