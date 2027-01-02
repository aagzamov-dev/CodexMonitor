import { useRestoreUpdateWindows } from "@/features/update/hooks/useUpdateWindows";
import { PairedStartupPreview } from "./SidebarPreview";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppSettingsController } from "@app/hooks/useAppSettingsController";
import type { AppSettings } from "@/types";
import { MachineGuard, MachinePrefix, accountPrefix, machineId, preserveMachine, selectMachine, storagePrefix, ShowPairDialog } from "@app/hooks/machineSession";
import { listWorkspaces, monitorAccounts, monitorShowMachine, monitorViewReady, paired } from "@services/tauri";
import { pairedHost } from "@services/pairedHost";
import { subscribePaired } from "@services/events";
import { pairedPrefix } from "@services/pairedStorage";
import { isMacPlatform, isMobilePlatform } from "@utils/platformPaths";
import { UpdaterContext } from "@/features/update/hooks/UpdaterContext";
import { useUpdater } from "@/features/update/hooks/useUpdater";
import { accountChanged, PairedScope, usePairedScope } from "../hooks/usePairedScope";
import { PairDialog } from "./PairedRemote";
import MainApp from "./MainApp";

export default function MachineSession() {
  const startup = useRef((pairedHost ? pairedHost.startupMs : window.__MONITOR_LAUNCH_MS__) ?? performance.timeOrigin);
  const session = window.__MONITOR_SESSION__;
  const [account, setAccount] = useState<string | null>(
    session?.account ?? (isMacPlatform() && !pairedHost ? null : ""),
  );
  useEffect(() => {
    if (account !== null) return;
    void monitorAccounts().then(({ activeId }) => setAccount(activeId), () => setAccount("unavailable"));
  }, [account]);
  const [pairing, setPairing] = useState(false);
  const [declined, setDeclined] = useState(false);
  useEffect(() => {
    if (!pairedHost) return;
    // The paired adapter shares this in-flight lookup with the first workspace render.
    // Normal workspace loading owns retries and connection errors.
    void listWorkspaces().catch(() => {});
    return subscribePaired(event => {
      if (event.environmentId !== pairedHost?.environmentId) return;
      if (event.method === "approval/declined") setDeclined(true);
    });
  }, []);
  const showPairing = useCallback(() => setPairing(true), []);
  const { scope, failed } = usePairedScope(isMacPlatform());
  const settings = useAppSettingsController();
  useEffect(() => {
    if (!settings.appSettingsLoading && (session || pairedHost)) {
      void monitorViewReady().catch(() => {});
    }
  }, [settings.appSettingsLoading, session]);
  useRestoreUpdateWindows(settings.appSettingsLoading || window.__MONITOR_SESSION__ ? null : scope);
  const updater = useUpdater({
    enabled: !pairedHost && !window.__MONITOR_SESSION__ && !isMobilePlatform(),
    automaticChecks: !settings.appSettingsLoading && settings.appSettings.automaticAppUpdateChecksEnabled,
  });
  const id = machineId(settings.appSettings);
  const guard = useMemo(() => ({ active: true, id }), [id]);
  const save = settings.queueSaveSettings;
  const queueSaveSettings = useCallback(async (next: AppSettings) => {
    if (!guard.active) throw new Error("Machine changed");
    const switching = machineId(next) !== guard.id;
    if (switching && isMacPlatform() && !pairedHost) {
      const target = next.backendMode === "remote"
        ? next.activeRemoteBackendId ?? next.remoteBackends[0]?.id
        : null;
      if (target === undefined) throw new Error("Save a remote connection first.");
      const saved = await save(preserveMachine(settings.appSettings, next));
      await monitorShowMachine(target, false);
      return saved;
    }
    // Invalidate pending sends before native routing changes, even from Settings.
    if (switching) {
      startup.current = Date.now();
      guard.active = false;
    }
    try {
      return await save(next);
    } catch (error) {
      if (switching) guard.active = true;
      throw error;
    }
  }, [guard, save, settings.appSettings]);

  if (settings.appSettingsLoading || account === null) {
    return pairedHost ? (
      <div className="paired-startup">
        <PairedStartupPreview scope={pairedHost.scope} host={pairedHost} />
      </div>
    ) : null;
  }
  const switchMachine = async (targetId: string | null) => {
    if (pairedHost) return paired.returnToMain(false);
    const next = selectMachine(settings.appSettings, targetId);
    if (machineId(next) !== id) await queueSaveSettings(next);
  };

  const pairedWindow = pairedHost?.owner && pairedHost.owner !== "main"
    ? `codexmonitor.window.${pairedHost.owner}.`
    : "";
  const prefix = pairedHost
    ? pairedWindow + pairedPrefix(pairedHost.scope, pairedHost.environmentId)
    : (account ? accountPrefix(account, session?.owner ?? "main") : "") + storagePrefix(id);

  // A new tree drops the previous machine's reducers, subscriptions and pending UI updates.
  return (
    <MachineGuard.Provider key={id} value={guard}>
      <MachinePrefix.Provider value={prefix}>
        <PairedScope.Provider value={scope}>
          <ShowPairDialog.Provider value={showPairing}>
            <UpdaterContext.Provider value={updater}>
              <MainApp startupMs={startup.current} settings={{ ...settings, queueSaveSettings }} onSwitchMachine={switchMachine} />
            </UpdaterContext.Provider>
          </ShowPairDialog.Provider>
        </PairedScope.Provider>
        {pairedHost && declined && <div role="alert" className="pair-status">
          Approval declined. Review the request on the host. <button className="secondary" onClick={() => setDeclined(false)}>Dismiss</button>
        </div>}
        {pairing && !scope && <div className="pair-status" role="status">
          {failed ? "Check your Codex sign-in and retry." : "Checking Codex Remote…"}
          {failed && <button className="secondary" onClick={() => window.dispatchEvent(new Event(accountChanged))}>Retry</button>}
          <button className="secondary" onClick={() => setPairing(false)}>Close</button>
        </div>}
        {pairing && scope && <PairDialog key={scope} scope={scope} onClose={() => setPairing(false)} onConnect={async (target, newWindow) => {
          await paired.window(target, newWindow, scope);
          setPairing(false);
        }} />}
      </MachinePrefix.Provider>
    </MachineGuard.Provider>
  );
}
