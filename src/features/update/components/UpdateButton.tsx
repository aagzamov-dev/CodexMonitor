import { useContext } from "react";
import Download from "lucide-react/dist/esm/icons/download";
import { UpdaterContext } from "../hooks/UpdaterContext";
import { downloadPercent } from "../utils/downloadProgress";

export function UpdateButton() {
  const updater = useContext(UpdaterContext);
  if (!updater?.state.version || !updater.enabled) return null;

  const { stage, progress } = updater.state;
  const downloading = stage === "downloading" || stage === "cancelling";
  const percent = downloadPercent(progress);
  const label = downloading
    ? percent === null ? "Downloading update" : `Downloading update, ${percent}%`
    : stage === "ready" || stage === "restart-required"
      ? "Update ready to install"
      : "App update available";

  return (
    <button
      type="button"
      className={`sidebar-update-button${downloading ? " sidebar-update-button--downloading" : ""}`}
      aria-haspopup="dialog"
      aria-label={label}
      title={label}
      onClick={() => updater.setDialogOpen(true)}
    >
      {downloading ? (
        <svg className="sidebar-update-ring" viewBox="0 0 24 24" aria-hidden="true">
          <circle className="sidebar-update-track" cx="12" cy="12" r="9" />
          <circle
            className={percent === null ? "sidebar-update-arc sidebar-update-arc--indeterminate" : "sidebar-update-arc"}
            cx="12"
            cy="12"
            r="9"
            pathLength="100"
            strokeDasharray={`${percent ?? 25} 100`}
          />
        </svg>
      ) : (
        <Download size={14} aria-hidden="true" />
      )}
    </button>
  );
}
