import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  defaultAppearance,
  paletteTheme,
  readableColor,
  resolvePalette,
  validateAppearance,
  type Appearance,
} from "./appearance";
import { clearWallpaper, readWallpaper, saveWallpaper } from "./wallpaper";
export {
  defaultAppearance,
  presets,
  readableColor,
  resolvePalette,
  type Appearance,
  type Palette,
} from "./appearance";

// These preferences belong to the viewing device, including its paired windows.
const key = "codexmonitor.appearance.v1";
function load(): { appearance: Appearance; image: string } {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "{}");
    return {
      appearance: validateAppearance(saved),
      image: typeof saved.image === "string" ? saved.image : "",
    };
  } catch {
    return { appearance: defaultAppearance, image: "" };
  }
}

function apply(appearance: Appearance, url: string | null) {
  const root = document.documentElement;
  const palette = resolvePalette(appearance);
  const vars: Record<string, string> = {};
  if (palette) {
    root.dataset.palette = appearance.scheme;
    const { text, background, sidebar, accent, bubble } = palette;
    Object.assign(vars, {
      background,
      sidebar,
      accent,
      bubble,
      text: readableColor(text, background),
      link: readableColor(accent, background),
      "sidebar-text": readableColor(text, sidebar),
      "bubble-text": readableColor(text, bubble),
      "bubble-link": readableColor(accent, bubble),
      "accent-text": readableColor("#ffffff", accent),
    });
  }
  if (appearance.wallpaper && url) {
    root.dataset.wallpaper = appearance.scope;
    vars.blur = appearance.blur + "px";
    // App-wide wallpaper has separate panel tints. Only chat can bake in the entire overlay.
    const overlay = appearance.scope === "chat" ? appearance.overlay : 0;
    vars.visibility = String((appearance.visibility * (100 - overlay)) / 10000);
    vars.overlay = appearance.overlay + "%";
  } else if (appearance.glassOpacity !== defaultAppearance.glassOpacity) {
    root.dataset.glass = "custom";
    vars.glass = appearance.glassOpacity + "%";
  }
  if (appearance.menuOpacity !== defaultAppearance.menuOpacity) {
    root.dataset.menuOpacity = "custom";
    vars["menu-opacity"] = appearance.menuOpacity + "%";
  }
  for (const [name, value] of Object.entries(vars))
    root.style.setProperty("--appearance-" + name, value);
  return () => {
    delete root.dataset.palette;
    delete root.dataset.wallpaper;
    delete root.dataset.glass;
    delete root.dataset.menuOpacity;
    for (const name of Object.keys(vars))
      root.style.removeProperty("--appearance-" + name);
  };
}

function usePreferences() {
  const [{ appearance, image }, setPreferences] = useState(load);
  const saving = useRef(false);
  const [resource, setResource] = useState<{
    image: string;
    url: string;
  } | null>(null);
  const wallpaperUrl = resource?.image === image ? resource.url : null;
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setPreferences(load());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  useEffect(() => {
    if (!image) return;
    let active = true;
    let url: string | null = null;
    void readWallpaper()
      .then((blob) => {
        if (!active || !blob) return;
        url = URL.createObjectURL(blob);
        setResource({ image, url });
      })
      .catch(() => {
        if (active) setResource(null);
      });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [image]);
  // Keep the image attached when unrelated preferences or blur sliders change.
  const visibleImage = appearance.wallpaper && appearance.visibility > 0 &&
    (appearance.scope === "app" || appearance.overlay < 100) ? wallpaperUrl : null;
  useLayoutEffect(() => {
    if (!visibleImage) return;
    const root = document.documentElement;
    root.style.setProperty("--appearance-image", `url("${visibleImage}")`);
    root.dataset.wallpaperVisible = "";
    return () => {
      root.style.removeProperty("--appearance-image");
      delete root.dataset.wallpaperVisible;
    };
  }, [visibleImage]);
  useLayoutEffect(
    () => apply(appearance, wallpaperUrl),
    [appearance, wallpaperUrl],
  );

  function update(patch: Partial<Appearance>, revision?: string) {
    const current = load();
    const next = validateAppearance({ ...current.appearance, ...patch });
    const id = revision ?? current.image;
    localStorage.setItem(key, JSON.stringify({ ...next, image: id }));
    setPreferences({ appearance: next, image: id });
  }
  async function changeImage(file?: File) {
    if (saving.current)
      throw new Error("A wallpaper change is already in progress.");
    saving.current = true;
    try {
      if (file) await saveWallpaper(file);
      else await clearWallpaper();
      update({ wallpaper: !!file }, file ? crypto.randomUUID() : "");
    } finally {
      saving.current = false;
    }
  }
  return {
    appearance,
    update,
    wallpaperUrl,
    reset: () => update(defaultAppearance),
    importWallpaper: (file: File) => changeImage(file),
    removeWallpaper: () => changeImage(),
  };
}

const Context = createContext<ReturnType<typeof usePreferences>>({
  appearance: defaultAppearance,
  wallpaperUrl: null,
  reset() {},
  update() {},
  async importWallpaper() {},
  async removeWallpaper() {},
});
// Slider changes should only render the settings preview, not the entire chat.
const ThemeContext = createContext<Appearance["theme"]>(undefined);
export function useAppearanceTheme() {
  return useContext(ThemeContext);
}

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const preferences = usePreferences();
  const palette = resolvePalette(preferences.appearance);
  const theme = palette ? paletteTheme(palette) : preferences.appearance.theme;
  return (
    <ThemeContext.Provider value={theme}>
      <Context.Provider value={preferences}>{children}</Context.Provider>
    </ThemeContext.Provider>
  );
}
export function useAppearance() {
  return useContext(Context);
}
