import { useCallback, useEffect, useMemo, useState } from "react";
import { useAppSettingsController } from "@app/hooks/useAppSettingsController";
import type { AppSettings } from "@/types";
import { MachineGuard, MachinePrefix, machineId, selectMachine, storagePrefix, ShowPairDialog } from "@app/hooks/machineSession";
import { paired } from "@services/tauri";
import { pairedHost } from "@services/pairedHost";
import { subscribePaired } from "@services/events";
import { PairDialog } from "./PairedRemote";
import MainApp from "./MainApp";

export default function MachineSession() {
  const [pairing, setPairing] = useState(false);
  const [declined, setDeclined] = useState(false);
  useEffect(() => {
    if (!pairedHost) return;
    return subscribePaired(event => {
      if (event.environmentId !== pairedHost?.environmentId) return;
      if (event.method === "approval/declined") setDeclined(true);
    });
  }, []);
  const showPairing = useCallback(() => setPairing(true), []);
  const settings = useAppSettingsController();
  const id = machineId(settings.appSettings);
  const guard = useMemo(() => ({ active: true, id }), [id]);
  const save = settings.queueSaveSettings;
  const queueSaveSettings = useCallback(async (next: AppSettings) => {
    if (!guard.active) throw new Error("Machine changed");
    const switching = machineId(next) !== guard.id;
    // Invalidate pending sends before native routing changes, even from Settings.
    if (switching) guard.active = false;
    try {
      return await save(next);
    } catch (error) {
      if (switching) guard.active = true;
      throw error;
    }
  }, [guard, save]);

  if (settings.appSettingsLoading) return null;
  const switchMachine = async (targetId: string | null) => {
    if (pairedHost) return paired.returnToMain(false);
    const next = selectMachine(settings.appSettings, targetId);
    if (machineId(next) !== id) await queueSaveSettings(next);
  };

  // A new tree drops the previous machine's reducers, subscriptions and pending UI updates.
  return (
    <MachineGuard.Provider key={id} value={guard}>
      <MachinePrefix.Provider value={pairedHost ? `codexmonitor.paired.${pairedHost.environmentId}.` : storagePrefix(id)}>
        <ShowPairDialog.Provider value={showPairing}>
          <MainApp settings={{ ...settings, queueSaveSettings }} onSwitchMachine={switchMachine} />
        </ShowPairDialog.Provider>
        {pairedHost && declined && <div role="alert" className="pair-status">
          Approval declined. Review the request on the host. <button className="secondary" onClick={() => setDeclined(false)}>Dismiss</button>
        </div>}
        {pairing && <PairDialog onClose={() => setPairing(false)} onConnect={async (target, newWindow) => {
          await paired.window(target, newWindow || !!pairedHost);
          setPairing(false);
        }} />}
      </MachinePrefix.Provider>
    </MachineGuard.Provider>
  );
}
