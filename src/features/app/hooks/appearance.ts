import type { ThemePreference } from "@/types";

export type Palette = Record<
  "accent" | "background" | "sidebar" | "bubble" | "text",
  string
>;

export const presets = {
  midnight: {
    accent: "#78afff",
    background: "#10141f",
    sidebar: "#0c101a",
    bubble: "#203657",
    text: "#e6edff",
  },
  graphite: {
    accent: "#c4cbd3",
    background: "#181818",
    sidebar: "#121212",
    bubble: "#343539",
    text: "#eeeeee",
  },
  nord: {
    accent: "#88c0d0",
    background: "#242933",
    sidebar: "#20242d",
    bubble: "#38485d",
    text: "#eceff4",
  },
  forest: {
    accent: "#69dbad",
    background: "#101d19",
    sidebar: "#0b1613",
    bubble: "#1b4235",
    text: "#e0f3ea",
  },
  amethyst: {
    accent: "#c3a1ff",
    background: "#191522",
    sidebar: "#14101c",
    bubble: "#392954",
    text: "#f1eaff",
  },
} satisfies Record<string, Palette>;

export type Appearance = {
  theme?: ThemePreference;
  scheme: "default" | "custom" | keyof typeof presets;
  colors: Palette;
  wallpaper: boolean;
  scope: "chat" | "app";
  visibility: number;
  overlay: number;
  blur: number;
  menuOpacity: number;
  glassOpacity: number;
};

export const defaultAppearance: Appearance = {
  theme: undefined,
  scheme: "default",
  colors: presets.midnight,
  wallpaper: false,
  scope: "chat",
  visibility: 25,
  overlay: 40,
  blur: 12,
  menuOpacity: 94,
  glassOpacity: 55,
};

export function resolvePalette({ scheme, colors }: Appearance) {
  return scheme === "default"
    ? null
    : scheme === "custom"
      ? colors
      : presets[scheme];
}

function luminance(hex: string) {
  const linear = (offset: number) => {
    const n = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5);
}

export function readableColor(foreground: string, background: string) {
  const a = luminance(foreground) + 0.05;
  const b = luminance(background) + 0.05;
  if (Math.max(a, b) / Math.min(a, b) >= 4.5) return foreground;
  return b * b > 0.05 * 1.05 ? "#000000" : "#ffffff";
}

export function paletteTheme(palette: Palette) {
  return luminance(palette.background) > 0.179 ? "light" : "dark";
}

export function validateAppearance(value: Partial<Appearance>): Appearance {
  const { scheme, colors, theme } = value;
  const safe = { ...defaultAppearance.colors };
  for (const key of Object.keys(safe) as (keyof Palette)[]) {
    const color = colors?.[key];
    if (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color))
      safe[key] = color;
  }
  const bound = (
    key: "visibility" | "blur" | "overlay" | "menuOpacity" | "glassOpacity",
    min = 0,
    max = 100,
  ) => {
    const n = value[key];
    return typeof n === "number" && Number.isFinite(n)
      ? Math.min(max, Math.max(min, n))
      : defaultAppearance[key];
  };
  return {
    theme:
      theme === "system" ||
      theme === "dark" ||
      theme === "light" ||
      theme === "dim"
        ? theme
        : undefined,
    scheme:
      typeof scheme === "string" &&
      (scheme === "custom" ||
        Object.prototype.hasOwnProperty.call(presets, scheme))
        ? scheme
        : "default",
    colors: safe,
    wallpaper: value.wallpaper === true,
    scope: value.scope === "app" ? "app" : "chat",
    visibility: bound("visibility"),
    overlay: bound("overlay"),
    blur: bound("blur", 0, 32),
    menuOpacity: bound("menuOpacity", 80),
    glassOpacity: bound("glassOpacity", 20),
  };
}
