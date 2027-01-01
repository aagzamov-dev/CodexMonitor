// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearWallpaper, readWallpaper, saveWallpaper } from "./wallpaper";

function imageFile(signature: number[], type: string) {
  const bytes = Uint8Array.from(signature);
  const file = new File([bytes], "wallpaper", { type });
  const header = file.slice();
  // jsdom's Blob does not implement arrayBuffer.
  Object.defineProperty(header, "arrayBuffer", {
    value: async () => bytes.buffer,
  });
  vi.spyOn(file, "slice").mockReturnValue(header);
  return file;
}

const jpeg = () => imageFile([0xff, 0xd8, 0xff], "image/jpeg");
const png = () => imageFile([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "image/png");
const webp = () => imageFile([
  0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50,
], "");

function mockIndexedDB() {
  let stored: Blob | undefined;
  let failWrite = false;
  const close = vi.fn();
  const open = vi.fn(() => {
    const request = {
      result: {
        close,
        createObjectStore: vi.fn(),
        transaction: vi.fn(() => {
          const transaction = {
            objectStore: () => ({
              get: () => {
                queueMicrotask(() => transaction.oncomplete());
                return { result: stored };
              },
              put: (image: Blob) => {
                const request = { result: "current", onsuccess: () => {} };
                // A request can succeed even if its transaction later aborts.
                queueMicrotask(() => request.onsuccess());
                queueMicrotask(() => {
                  if (failWrite) {
                    failWrite = false;
                    transaction.error = new DOMException("Storage quota exceeded.", "QuotaExceededError");
                    transaction.onabort();
                    return;
                  }
                  stored = image;
                  transaction.oncomplete();
                });
                return request;
              },
              delete: () => {
                queueMicrotask(() => {
                  stored = undefined;
                  transaction.oncomplete();
                });
                return { result: undefined };
              },
            }),
            error: null as DOMException | null,
            oncomplete: () => {},
            onabort: () => {},
          };
          return transaction;
        }),
      },
      onsuccess: () => {},
    };
    queueMicrotask(() => request.onsuccess());
    return request;
  });
  vi.stubGlobal("indexedDB", { open });
  return {
    open,
    close,
    failNextWrite: () => {
      failWrite = true;
    },
  };
}

function mockCanvas(width = 4000, height = 2000) {
  const bitmap = { width, height, close: vi.fn() };
  const decode = vi.fn().mockResolvedValue(bitmap);
  vi.stubGlobal("createImageBitmap", decode);
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    { drawImage } as unknown as CanvasRenderingContext2D,
  );
  const optimized = new Blob(["optimized"], { type: "image/webp" });
  const encode = vi.spyOn(HTMLCanvasElement.prototype, "toBlob")
    .mockImplementation((callback) => callback(optimized));
  return { bitmap, decode, drawImage, encode, optimized };
}

describe("wallpaper", () => {
  let storage: ReturnType<typeof mockIndexedDB>;
  let canvas: ReturnType<typeof mockCanvas>;

  beforeEach(() => {
    storage = mockIndexedDB();
    canvas = mockCanvas();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("stores a single resized copy and reads it without processing it again", async () => {
    expect(await readWallpaper()).toBeNull();
    await saveWallpaper(jpeg());
    expect(canvas.drawImage).toHaveBeenCalledWith(canvas.bitmap, 0, 0, 2560, 1280);
    expect(canvas.encode).toHaveBeenCalledTimes(1);
    expect(canvas.bitmap.close).toHaveBeenCalledOnce();
    expect(await readWallpaper()).toBe(canvas.optimized);
    expect(canvas.decode).toHaveBeenCalledTimes(1);
    expect(storage.close).toHaveBeenCalledTimes(3);
  });

  it.each([png, webp])("accepts supported image bytes without upscaling", async (file) => {
    canvas.bitmap.width = 400;
    canvas.bitmap.height = 800;
    await saveWallpaper(file());
    expect(canvas.drawImage).toHaveBeenCalledWith(canvas.bitmap, 0, 0, 400, 800);
    expect(await readWallpaper()).toBe(canvas.optimized);
  });

  it("rejects unsupported bytes and oversized files before decoding or storing", async () => {
    const spoofedImage = imageFile([0x3c, 0x73, 0x76, 0x67], "image/png");
    const oversized = jpeg();
    Object.defineProperty(oversized, "size", { value: 20 * 1024 * 1024 + 1 });
    await expect(saveWallpaper(spoofedImage)).rejects.toThrow(/JPEG, PNG, or WebP/);
    await expect(saveWallpaper(oversized)).rejects.toThrow(/20 MB/);
    expect(canvas.decode).not.toHaveBeenCalled();
    expect(storage.open).not.toHaveBeenCalled();
  });

  it("preserves the previous wallpaper when a replacement cannot be decoded or stored", async () => {
    await saveWallpaper(jpeg());
    canvas.decode.mockRejectedValueOnce(new Error("Invalid image"));
    await expect(saveWallpaper(png())).rejects.toThrow(/could not be opened/);
    expect(await readWallpaper()).toBe(canvas.optimized);

    const replacement = new Blob(["replacement"], { type: "image/webp" });
    canvas.encode.mockImplementationOnce((callback) => callback(replacement));
    storage.failNextWrite();
    await expect(saveWallpaper(png())).rejects.toThrow(/Storage quota exceeded/);
    expect(await readWallpaper()).toBe(canvas.optimized);
  });

  it("clears the saved wallpaper and can be called with no wallpaper present", async () => {
    await saveWallpaper(jpeg());
    await clearWallpaper();
    expect(await readWallpaper()).toBeNull();
    await clearWallpaper();
    expect(await readWallpaper()).toBeNull();
  });
});
