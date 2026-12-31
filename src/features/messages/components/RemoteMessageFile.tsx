import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import Download from "lucide-react/dist/esm/icons/download";
import Copy from "lucide-react/dist/esm/icons/copy";
import Check from "lucide-react/dist/esm/icons/check";
import Image from "lucide-react/dist/esm/icons/image";
import X from "lucide-react/dist/esm/icons/x";
import { copyPreview, loadPreview, type RemoteFileTarget } from "@services/pairedFiles";
import { formatDownloadSize } from "@utils/formatting";
import { useRemoteDownload } from "../hooks/useRemoteDownload";
import { ImageLightbox } from "./ImageLightbox";

function fileSize(bytes: number) {
  if (bytes >= 1024 * 1024) return formatDownloadSize(bytes);
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function SaveFile({ file, children }: { file: RemoteFileTarget; children?: ReactNode }) {
  const { transfer, download } = useRemoteDownload(file);
  const [error, setError] = useState<string | null>(null);
  const [savedPath, setSavedPath] = useState("");

  useEffect(() => {
    if (!savedPath) return;
    const timer = window.setTimeout(() => setSavedPath(""), 1800);
    return () => window.clearTimeout(timer);
  }, [savedPath]);

  const save = async (event: MouseEvent<HTMLButtonElement>) => {
    setError(null);
    setSavedPath("");
    try {
      setSavedPath(await download(event.shiftKey) ?? "");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  if (transfer) {
    const { progress } = transfer;
    return (
      <span className="remote-file-actions">
        {children}
        <span role="progressbar" aria-label={file.name} aria-valuenow={progress?.percent}>
          {progress
            ? `${progress.percent}% · ${fileSize(progress.done)} / ${fileSize(progress.total)}`
            : "Preparing…"}
        </span>
        <button type="button" className="ghost" aria-label={`Cancel download of ${file.name}`}
          title="Cancel download" onClick={() => transfer.controller.abort()}>
          <X size={14} aria-hidden />
        </button>
      </span>
    );
  }

  return (
    <span className="remote-file-actions">
      <button type="button" className="ghost" onClick={save} aria-label={`Save ${file.name}`}
        title={savedPath || `Save ${file.name} to this chat’s folder · Shift-click to Save As…`}>
        {children}
        {savedPath ? <Check size={14} aria-hidden /> : <Download size={14} aria-hidden />}
        {savedPath && <span role="status" title={savedPath}>Saved</span>}
      </button>
      {error && <span role="alert">{error} <button type="button" className="ghost" onClick={save}>Retry</button></span>}
    </span>
  );
}

export function RemoteFileLink({
  file, children, label,
}: { file: RemoteFileTarget; children: ReactNode; label: ReactNode }) {
  const saveLabel = file.image || /\.(?:zip|tar|gz|bz2|xz|zst|rar|7z|tgz|pdf|docx?|xlsx?|pptx?|csv|html?|mp[34]|mov|webm|apk|dmg|iso|ipa|exe|bin|pkg)$/i.test(file.name);
  return (
    <span className="remote-file-link">
      {!saveLabel && children}
      <SaveFile file={file}>{saveLabel ? label : null}</SaveFile>
    </span>
  );
}

export function RemoteImage({ file, alt }: { file: RemoteFileTarget; alt: string }) {
  const { path, root, name, image } = file;
  const container = useRef<HTMLSpanElement>(null);
  const [preview, setPreview] = useState<{ src: string; blob: Blob } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [enlarged, setEnlarged] = useState(false);
  const [copyState, setCopyState] = useState<"Copied" | "Copy failed" | null>(null);

  useEffect(() => {
    const target = container.current;
    if (!target) return;
    let request: AbortController | null = null;
    let src: string | undefined;
    const load = async (signal: AbortSignal) => {
      try {
        const blob = await loadPreview({ path, root, name, image }, signal, attempt > 0);
        if (signal.aborted) return;
        src = URL.createObjectURL(blob);
        setPreview({ src, blob });
      } catch (error) {
        if (signal.aborted) return;
        setFailure(error instanceof Error ? error.message : String(error));
      }
      observer.disconnect();
    };
    const observer = new window.IntersectionObserver(entries => {
      if (!entries[entries.length - 1]?.isIntersecting) {
        request?.abort();
        request = null;
      } else if (!request) {
        request = new AbortController();
        void load(request.signal);
      }
    }, { rootMargin: "200px" });
    observer.observe(target);
    return () => {
      observer.disconnect();
      request?.abort();
      if (src) URL.revokeObjectURL(src);
    };
  }, [path, root, name, image, attempt]);

  useEffect(() => {
    if (!copyState) return;
    const timer = window.setTimeout(() => setCopyState(null), 1800);
    return () => window.clearTimeout(timer);
  }, [copyState]);

  const copy = async () => {
    if (!preview) return;
    try {
      await copyPreview(preview.blob);
      setCopyState("Copied");
    } catch {
      setCopyState("Copy failed");
    }
  };
  const actions = (
    <span className="remote-file-actions">
      {preview && (
        <button type="button" className="ghost" onClick={copy} aria-label="Copy image" title="Copy image">
          {copyState === "Copied" ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
          {copyState && <span role="status">{copyState}</span>}
        </button>
      )}
      <SaveFile file={file} />
    </span>
  );
  return (
    <span ref={container} className="remote-image">
      {preview ? (
        <button type="button" className="remote-image-open" aria-label={`Open ${file.name}`} onClick={() => setEnlarged(true)}>
          <img src={preview.src} alt={alt || file.name} decoding="async" onError={() => {
            setPreview(null);
            setFailure("Cannot display this image.");
          }} />
        </button>
      ) : (
        <span className="remote-image-placeholder">
          <Image size={14} aria-hidden /> {alt || file.name}
          {failure && <span role="alert">{failure} <button type="button" className="ghost" onClick={() => {
            setFailure(null);
            setAttempt(value => value + 1);
          }}>Retry preview</button></span>}
        </span>
      )}
      {enlarged && preview ? (
        <ImageLightbox image={{ src: preview.src, label: alt || file.name }} actions={actions} onClose={() => setEnlarged(false)} />
      ) : actions}
    </span>
  );
}
