import { Channel, invoke } from "@tauri-apps/api/core";
import { pairedHost } from "./pairedHost";

export type RemoteFileTarget = {
  root: string;
  path: string;
  name: string;
  image: boolean;
};

export function remoteFileTarget(href: string, cwd?: string | null): RemoteFileTarget | null {
  if (!pairedHost || !cwd?.startsWith("/")) return null;
  const root = cwd.replace(/\/+$/, "");
  let raw: string;
  try {
    raw = decodeURIComponent(href.split(/[?#]/, 1)[0]);
  } catch {
    return null;
  }
  if (!root || !raw || raw.startsWith("//") || /^[a-z][\w+.-]*:/i.test(raw) ||
      raw.includes("\\") || raw.includes("\0") || raw.split("/").includes("..")) return null;
  const path = raw.startsWith("/") ? raw : root + "/" + raw.replace(/^\.\//, "");
  const name = path.split("/").pop();
  if (!path.startsWith(root + "/") || !name || name === ".") return null;
  return { path, root, name, image: /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif)$/i.test(name) };
}

export type RemoteSaveOptions = {
  chatTitle: string | null;
  threadId: string | null;
  saveAs: boolean;
};

async function transfer(
  file: RemoteFileTarget, save: boolean, signal: AbortSignal,
  onProgress?: (done: number, total: number) => void,
  destination?: RemoteSaveOptions,
) {
  if (!pairedHost) throw new Error("No paired computer.");
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  const progress = new Channel<[number, number]>(([done, total]) => onProgress?.(done, total));
  const cancel = () => { void invoke("cancel_paired_file", { id }).catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const result = await invoke<ArrayBuffer>("paired_file", {
      environmentId: pairedHost.environmentId, path: file.path, root: file.root, id, progress, save,
      ...destination,
    });
    if (!save) signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

export async function saveRemoteFile(
  file: RemoteFileTarget, onProgress: (done: number, total: number) => void, signal: AbortSignal,
  destination: RemoteSaveOptions,
) {
  return new TextDecoder().decode(await transfer(file, true, signal, onProgress, destination));
}

function imageType(bytes: ArrayBuffer) {
  const header = String.fromCharCode(...new Uint8Array(bytes, 0, Math.min(12, bytes.byteLength)));
  if (header.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (header.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (header.startsWith("GIF8")) return "image/gif";
  if (header.startsWith("BM")) return "image/bmp";
  if (header.startsWith("RIFF") && header.endsWith("WEBP")) return "image/webp";
  if (header.slice(4, 8) === "ftyp" && /^(avif|heic|heif)$/.test(header.slice(8))) {
    return "image/" + header.slice(8);
  }
  throw new Error("Unsupported image. Save the original to view it.");
}

// A webview belongs to exactly one account and PC for its lifetime.
const previews = new Map<string, { blob: Blob; expires: number }>();
const maxBytes = 32 * 1024 * 1024;
export async function loadPreview(file: RemoteFileTarget, signal: AbortSignal, reload = false) {
  signal.throwIfAborted();
  const key = JSON.stringify([file.root, file.path]);
  const cached = previews.get(key);
  if (!reload && cached && cached.expires > Date.now()) return cached.blob;
  const bytes = await transfer(file, false, signal);
  const blob = new Blob([bytes], { type: imageType(bytes) });
  previews.delete(key);
  previews.set(key, { blob, expires: Date.now() + 60000 });
  let size = 0;
  let count = 0;
  for (const [id, entry] of [...previews].reverse()) {
    size += entry.blob.size;
    count++;
    if (size > maxBytes || count > 64) previews.delete(id);
  }
  return blob;
}

async function png(blob: Blob) {
  if (blob.type === "image/png") return blob;
  const image = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image conversion unavailable.");
    context.drawImage(image, 0, 0);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(value => value ? resolve(value) : reject(new Error("Could not copy image.")), "image/png"));
  } finally {
    image.close();
  }
}

export async function copyPreview(blob: Blob) {
  // WebKit requires the write to start within the original click gesture.
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png(blob) })]);
}
