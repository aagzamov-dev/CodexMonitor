import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { getAppUpdateInstallBlocker, openExternalUrl } from "@services/tauri";
import { ModalShell } from "@/features/design-system/components/modal/ModalShell";
import type { useUpdater } from "../hooks/useUpdater";
import { downloadPercent } from "../utils/downloadProgress";
import { buildReleaseTagUrl } from "../utils/postUpdateRelease";

type Props = {
  updater: ReturnType<typeof useUpdater>;
  restartBlocker: string | null;
  prepareRestart: (version: string) => string | null;
};

export function UpdateDialog({ updater, restartBlocker, prepareRestart }: Props) {
  const { stage, version, notes, progress, error } = updater.state;
  const title = useRef<HTMLHeadingElement>(null);
  const cardContent = useRef<HTMLDivElement>(null);
  const ready = stage === "ready" || stage === "restart-required";
  const working = stage === "installing" || stage === "restarting";
  const downloading = stage === "downloading" || stage === "cancelling";
  const percent = downloadPercent(progress);
  const [nativeBlocker, setNativeBlocker] = useState<string | null | undefined>();
  const blocker = restartBlocker ?? nativeBlocker;

  useEffect(() => {
    const previous = document.activeElement;
    const keepFocusInDialog = (event: FocusEvent) => {
      if (event.target instanceof Node && !cardContent.current?.contains(event.target)) {
        title.current?.focus();
      }
    };
    title.current?.focus();
    document.addEventListener("focusin", keepFocusInDialog);
    return () => {
      document.removeEventListener("focusin", keepFocusInDialog);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    if (!cardContent.current?.contains(document.activeElement)) title.current?.focus();
  }, [stage]);

  useEffect(() => {
    if (!ready) return;
    let active = true;
    let timer: number | undefined;
    const refresh = async () => {
      let result: string | null;
      try {
        result = await getAppUpdateInstallBlocker();
      } catch {
        result = "Could not check whether it’s safe to restart.";
      }
      if (!active) return;
      setNativeBlocker(result);
      timer = window.setTimeout(refresh, 1000);
    };
    void refresh();
    return () => {
      active = false;
      window.clearTimeout(timer);
      setNativeBlocker(undefined);
    };
  }, [ready]);

  const dismiss = () => {
    if (!working) updater.setDialogOpen(false);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      dismiss();
    } else if (event.key === "Tab") {
      const focusable = cardContent.current?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href]");
      const first = focusable?.[0];
      const last = focusable?.[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === title.current)) {
        event.preventDefault();
        (last ?? title.current)?.focus();
      } else if (!event.shiftKey && (!first || document.activeElement === last)) {
        event.preventDefault();
        (first ?? title.current)?.focus();
      }
    }
  };

  return (
    <ModalShell
      className="update-dialog-overlay"
      cardClassName="update-dialog"
      ariaLabelledBy="update-dialog-title"
      onBackdropClick={dismiss}
    >
      <div className="update-dialog-content" ref={cardContent} onKeyDown={handleKeyDown}>
        <header>
          <h2 id="update-dialog-title" className="ds-modal-title" ref={title} tabIndex={-1}>
            {ready ? "Update ready to install" : "App update"}
          </h2>
          <div className="ds-modal-subtitle">CodexMonitor v{version}</div>
        </header>
        <section className="update-dialog-release" aria-labelledby="update-dialog-release-title">
          <h3 id="update-dialog-release-title">What’s new</h3>
          {notes?.trim() ? (
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              skipHtml
              components={{
                img: () => null,
                a: ({ href, children }) => href?.startsWith("https://") ? (
                  <a href={href} onClick={(event) => {
                    event.preventDefault();
                    void openExternalUrl(href);
                  }}>{children}</a>
                ) : <span>{children}</span>,
              }}
            >
              {notes}
            </ReactMarkdown>
          ) : version ? (
            <a href={buildReleaseTagUrl(version)} onClick={(event) => {
              event.preventDefault();
              void openExternalUrl(buildReleaseTagUrl(version));
            }}>View release notes</a>
          ) : null}
        </section>
        {downloading && (
          <div className="update-dialog-progress">
            <span>{stage === "cancelling" ? "Canceling download…" : "Downloading update…"}</span>
            {percent !== null && <span>{percent}%</span>}
            <progress aria-label="Update download" max={100} value={percent ?? undefined} />
          </div>
        )}
        {ready && (
          <div className="ds-modal-subtitle" role="status">
            {blocker ?? (nativeBlocker === undefined
              ? "Checking whether it’s safe to restart…"
              : "Install the update when you’re ready to restart.")}
          </div>
        )}
        {working && (
          <div className="ds-modal-subtitle" role="status">
            {stage === "installing" ? "Installing update…" : "Restarting…"}
          </div>
        )}
        {error && <div className="ds-modal-error" role="alert">{error}</div>}
        {!working && (
          <div className="ds-modal-actions">
            <button type="button" className="secondary" onClick={dismiss}>
              {downloading ? "Hide" : "Later"}
            </button>
            {stage === "available" && (
              <button type="button" className="primary" onClick={() => void updater.startUpdate()}>
                Download
              </button>
            )}
            {downloading && (
              <button type="button" className="secondary" disabled={stage === "cancelling"}
                onClick={() => void updater.cancelDownload()}>
                Cancel download
              </button>
            )}
            {ready && (
              <button
                type="button"
                className="primary"
                disabled={Boolean(blocker) || nativeBlocker === undefined}
                onClick={() => void updater.installAndRestart(prepareRestart)}
              >
                {stage === "restart-required" ? "Restart" : "Install and restart"}
              </button>
            )}
          </div>
        )}
      </div>
    </ModalShell>
  );
}
