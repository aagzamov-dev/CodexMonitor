import { useEffect, useState } from "react";
import { paired } from "@services/tauri";

export function SettingsDownloadFolder() {
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let disposed = false;
    void paired.downloadFolder().then(
      path => { if (!disposed) setFolder(path); },
      reason => { if (!disposed) setError(String(reason)); },
    );
    return () => { disposed = true; };
  }, []);

  async function choose(reset: boolean) {
    setError(null);
    setBusy(true);
    try {
      setFolder(await paired.chooseDownloadFolder(reset));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="settings-field">
      <label className="settings-field-label" htmlFor="paired-download-folder">
        Codex Remote downloads
      </label>
      <div className="settings-field-row">
        <input
          className="settings-input settings-input--compact"
          id="paired-download-folder"
          readOnly
          value={folder}
          title={folder}
          placeholder={error ? "Unavailable" : "Loading…"}
        />
        <button
          type="button"
          className="button settings-button-compact"
          disabled={busy || (!folder && !error)}
          onClick={() => void choose(false)}
        >
          Change…
        </button>
        <button
          type="button"
          className="ghost settings-button-compact"
          disabled={busy || (!folder && !error)}
          onClick={() => void choose(true)}
        >
          Reset
        </button>
      </div>
      <div className="settings-help">
        Files save on this Mac in a folder named after each chat. Shift-click Save to choose a location once.
      </div>
      {error && <div className="settings-help settings-help-error" role="alert">{error}</div>}
    </div>
  );
}
