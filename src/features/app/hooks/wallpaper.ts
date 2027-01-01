const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_WALLPAPER_EDGE = 2560;
const DATABASE_NAME = "codex-monitor-wallpaper";
const STORE_NAME = "wallpaper";
const WALLPAPER_KEY = "current";

async function imageType(file: File): Promise<string> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error("Choose an image that is 20 MB or smaller.");
  }

  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return "image/jpeg";
  }
  const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (pngSignature.every((byte, index) => header[index] === byte)) {
    return "image/png";
  }
  const text = String.fromCharCode(...header);
  if (text.startsWith("RIFF") && text.slice(8) === "WEBP") {
    return "image/webp";
  }
  throw new Error("Choose a JPEG, PNG, or WebP image.");
}

async function optimizeWallpaper(file: File): Promise<Blob> {
  const type = await imageType(file);
  let image: ImageBitmap;
  try {
    image = await createImageBitmap(file.type === type ? file : new Blob([file], { type }));
  } catch {
    throw new Error("This wallpaper image could not be opened.");
  }

  const canvas = document.createElement("canvas");
  try {
    const scale = Math.min(1, MAX_WALLPAPER_EDGE / Math.max(image.width, image.height));
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Wallpaper image processing is unavailable.");
    }
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
  } finally {
    image.close();
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("This wallpaper image could not be prepared."));
      }
    }, "image/webp", 0.85);
  });
}

async function wallpaperRequest<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, mode);
      const request = operation(transaction.objectStore(STORE_NAME));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? new Error("Wallpaper storage was interrupted."));
    });
  } finally {
    database.close();
  }
}

export async function saveWallpaper(file: File): Promise<void> {
  const image = await optimizeWallpaper(file);
  await wallpaperRequest("readwrite", (store) => store.put(image, WALLPAPER_KEY));
}

export async function clearWallpaper(): Promise<void> {
  await wallpaperRequest("readwrite", (store) => store.delete(WALLPAPER_KEY));
}

export async function readWallpaper(): Promise<Blob | null> {
  const value = await wallpaperRequest<unknown>("readonly", (store) => store.get(WALLPAPER_KEY));
  return value instanceof Blob ? value : null;
}
