import { useEffect, useRef, useState } from "react";
import { accountChanged } from "./usePairedScope";
import { ask } from "@tauri-apps/plugin-dialog";
import {
  monitorAccounts,
  monitorAddAccount,
  monitorSwitchAccount,
  type MonitorAccounts,
} from "@services/tauri";

export type MonitorAccountMenu = MonitorAccounts & {
  busy: boolean;
  switching: boolean;
  change: (id?: string) => Promise<void>;
};

export function useMonitorAccounts(
  enabled: boolean,
  busy: boolean,
  refresh: () => Promise<void>,
  alertError: (error: unknown) => void,
): MonitorAccountMenu | undefined {
  const [profiles, setProfiles] = useState<MonitorAccounts | null>(null);
  const [switching, setSwitching] = useState(false);
  const pending = useRef(false);
  const current = useRef({ enabled, busy, refresh, alertError });
  useEffect(() => {
    current.current = { enabled, busy, refresh, alertError };
  });

  useEffect(() => {
    if (!enabled) {
      setProfiles(null);
      return;
    }
    let disposed = false;
    void monitorAccounts().then(
      (result) => {
        if (!disposed) setProfiles(result);
      },
      (error) => {
        if (!disposed) current.current.alertError(error);
      },
    );
    return () => {
      disposed = true;
    };
  }, [enabled]);

  async function change(id?: string) {
    if (!enabled || busy || pending.current || (id !== undefined && id === profiles?.activeId)) {
      return;
    }
    pending.current = true;
    setSwitching(true);
    try {
      const confirmed = await ask(
        "Projects and chat history are shared across accounts on this Mac. Continuing a chat sends its context to the selected account.",
        { title: id ? "Switch account?" : "Add and switch account?", kind: "warning" },
      );
      if (!confirmed || current.current.busy || !current.current.enabled) return;
      const result = id ? await monitorSwitchAccount(id) : await monitorAddAccount();
      window.dispatchEvent(new Event(accountChanged));
      if (current.current.enabled) {
        setProfiles(result);
        await current.current.refresh();
      }
    } catch (error) {
      if (!id && current.current.enabled) {
        // Browser sign-in can succeed even if a turn blocked activation.
        const saved = await monitorAccounts().catch(() => null);
        if (saved && current.current.enabled) {
          setProfiles(saved);
          if (profiles && saved.accounts.length > profiles.accounts.length) {
            current.current.alertError("Account added. Select it after the current turn finishes.");
            return;
          }
        }
      }
      current.current.alertError(error);
    } finally {
      pending.current = false;
      setSwitching(false);
    }
  }

  if (!enabled) return undefined;
  return {
    activeId: profiles?.activeId ?? "",
    accounts: profiles?.accounts ?? [],
    switching,
    busy,
    change,
  };
}
