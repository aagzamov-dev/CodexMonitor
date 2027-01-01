// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  AppearanceProvider,
  defaultAppearance,
  readableColor,
  useAppearance,
} from "./useAppearance";
import { readWallpaper, saveWallpaper } from "./wallpaper";

vi.mock("./wallpaper", () => ({
  saveWallpaper: vi.fn(),
  readWallpaper: vi.fn(),
  clearWallpaper: vi.fn(),
}));
const mount = () => renderHook(useAppearance, { wrapper: AppearanceProvider });
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps defaults unchanged, persists overrides and clears them on reset", () => {
  const first = mount();
  const root = document.documentElement;
  expect(first.result.current.appearance).toEqual(defaultAppearance);
  expect(root.dataset.palette).toBeUndefined();
  act(() => first.result.current.update({ scheme: "forest", blur: 80 }));
  expect(root.dataset.palette).toBe("forest");
  first.unmount();
  const next = mount();
  expect(next.result.current.appearance).toMatchObject({
    scheme: "forest",
    blur: 32,
  });
  act(() => next.result.current.reset());
  expect(root.dataset.palette).toBeUndefined();
  expect(root.style.getPropertyValue("--appearance-accent")).toBe("");
});

it("keeps readable colors and corrects low contrast", () => {
  expect(readableColor("#abcdef", "#000000")).toBe("#abcdef");
  expect(readableColor("#ffffff", "#eeeeee")).toBe("#000000");
  expect(readableColor("#222222", "#101010")).toBe("#ffffff");
});

it("shares validated preferences across windows", () => {
  const { result } = mount();
  act(() => result.current.update({ scheme: "nord" }));
  const key = localStorage.key(0)!;
  localStorage.setItem(
    key,
    JSON.stringify({
      scheme: "custom",
      colors: { text: "invalid" },
      scope: "bad",
    }),
  );
  act(() => window.dispatchEvent(new StorageEvent("storage", { key })));
  expect(result.current.appearance).toMatchObject({
    scheme: "custom",
    colors: defaultAppearance.colors,
    scope: "chat",
  });
});

it("keeps image data out of preferences, releases URLs and survives failed replacements", async () => {
  const file = new File(["private wallpaper"], "private.png");
  vi.mocked(readWallpaper).mockResolvedValue(file);
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn(() => "blob:preview"),
    revokeObjectURL: vi.fn(),
  });
  const { result } = mount();
  await act(() => result.current.importWallpaper(file));
  await waitFor(() => expect(result.current.wallpaperUrl).toBe("blob:preview"));
  expect(JSON.stringify(localStorage)).not.toContain("private");
  vi.mocked(saveWallpaper).mockRejectedValueOnce(new Error("full"));
  await expect(result.current.importWallpaper(file)).rejects.toThrow("full");
  expect(result.current.appearance.wallpaper).toBe(true);
  await act(() => result.current.removeWallpaper());
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
  expect(result.current.wallpaperUrl).toBeNull();
});

it("corrects opposite sidebar and bubble tones independently from the chat", () => {
  const { result } = mount();
  act(() =>
    result.current.update({
      scheme: "custom",
      colors: {
        ...defaultAppearance.colors,
        background: "#000000",
        sidebar: "#ffffff",
        text: "#ffffff",
        bubble: "#eeeeee",
        accent: "#ffffff",
      },
    }),
  );
  const style = document.documentElement.style;
  expect(style.getPropertyValue("--appearance-text")).toBe("#ffffff");
  for (const name of ["bubble-text", "bubble-link", "sidebar-text"]) {
    expect(style.getPropertyValue("--appearance-" + name)).toBe("#000000");
  }
});

it("ignores stale wallpaper reads when the image is removed during loading", async () => {
  let finish!: (blob: Blob) => void;
  vi.mocked(readWallpaper).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const { result } = mount();
  await act(() => result.current.importWallpaper(new File(["one"], "one.png")));
  await act(() => result.current.removeWallpaper());
  await act(async () => {
    finish(new Blob(["one"]));
  });
  expect(result.current.wallpaperUrl).toBeNull();
  expect(document.documentElement.dataset.wallpaper).toBeUndefined();
});

it("keeps the image dimmed independently of scrolling in either wallpaper scope", async () => {
  const file = new File(["wallpaper"], "image.png");
  vi.mocked(readWallpaper).mockResolvedValue(file);
  const createUrl = vi.fn(() => "blob:stationary");
  vi.stubGlobal("URL", {
    createObjectURL: createUrl,
    revokeObjectURL: vi.fn(),
  });
  const { result } = mount();
  await act(() => result.current.importWallpaper(file));
  await waitFor(() =>
    expect(result.current.wallpaperUrl).toBe("blob:stationary"),
  );
  const root = document.documentElement;
  const opacity = () =>
    Number(root.style.getPropertyValue("--appearance-visibility"));
  expect(opacity()).toBeCloseTo(0.15);
  act(() =>
    result.current.update({ scope: "app", visibility: 80, overlay: 25 }),
  );
  expect(opacity()).toBeCloseTo(0.8);
  expect(root.style.getPropertyValue("--appearance-overlay")).toBe("25%");
  act(() => result.current.update({ scope: "chat" }));
  expect(opacity()).toBeCloseTo(0.6);
  act(() => result.current.update({ overlay: 100 }));
  expect(opacity()).toBe(0);
  expect(createUrl).toHaveBeenCalledTimes(1);
});

it("keeps the wallpaper source attached across slider changes and skips invisible images", async () => {
  const file = new File(["wallpaper"], "image.png");
  vi.mocked(readWallpaper).mockResolvedValue(file);
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn(() => "blob:stable"),
    revokeObjectURL: vi.fn(),
  });
  const { result } = mount();
  await act(() => result.current.importWallpaper(file));
  const style = document.documentElement.style;
  const remove = vi.spyOn(style, "removeProperty");
  act(() => result.current.update({ blur: 7, menuOpacity: 74 }));
  expect(remove).not.toHaveBeenCalledWith("--appearance-image");
  act(() => result.current.update({ overlay: 100 }));
  expect(style.getPropertyValue("--appearance-image")).toBe("");
  act(() => result.current.update({ overlay: 25 }));
  expect(style.getPropertyValue("--appearance-image")).toContain("blob:stable");
  expect(URL.createObjectURL).toHaveBeenCalledOnce();
});
