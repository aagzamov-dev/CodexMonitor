import { useCallback, useEffect, useRef, useState } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import {
  monitorAccounts,
  monitorAddAccount,
  monitorShowAccount,
  type MonitorAccounts,
} from "@services/tauri";

export const monitorAccountHistoryNotice =
  "Projects and chat history are shared across accounts on this Mac. Continuing a chat sends its context to the selected account.";

export type MonitorAccountMenu = MonitorAccounts & {
  busy: boolean;
  switching: boolean;
  refreshProfiles: () => Promise<void>;
  change: (id?: string, newWindow?: boolean) => Promise<void>;
};

export function useMonitorAccounts(
  enabled: boolean,
  busy: boolean,
  alertError: (error: unknown) => void,
): MonitorAccountMenu | undefined {
  const [profiles, setProfiles] = useState<MonitorAccounts | null>(null);
  const [switching, setSwitching] = useState(false);
  const pending = useRef(false);
  const requestVersion = useRef(0);
  const current = useRef({ enabled, busy, alertError });
  useEffect(() => {
    current.current = { enabled, busy, alertError };
  });

  const refreshProfiles = useCallback(async () => {
    if (!enabled || pending.current) return;
    const version = ++requestVersion.current;
    try {
      const result = await monitorAccounts();
      if (version === requestVersion.current) setProfiles(result);
    } catch (error) {
      if (version === requestVersion.current) current.current.alertError(error);
    }
  }, [enabled]);

  useEffect(() => {
    if (enabled) void refreshProfiles();
    else setProfiles(null);
    return () => {
      requestVersion.current += 1;
    };
  }, [enabled, refreshProfiles]);

  async function change(id?: string, newWindow = false) {
    if (!enabled || pending.current || (id === undefined ? busy : id === profiles?.activeId)) {
      return;
    }
    pending.current = true;
    setSwitching(true);
    try {
      if (id !== undefined) {
        await monitorShowAccount(id, newWindow);
        return;
      }
      const confirmed = await ask(monitorAccountHistoryNotice, {
        title: "Add and switch account?",
        kind: "warning",
      });
      if (!confirmed || current.current.busy || !current.current.enabled) return;
      const result = await monitorAddAccount();
      if (!current.current.enabled) return;
      requestVersion.current += 1;
      setProfiles(result);
      // The native sign-in appends the profile and leaves the source account selected.
      const added = result.accounts[result.accounts.length - 1];
      if (!added || added.id === result.activeId) throw new Error("New account is unavailable.");
      await monitorShowAccount(added.id, false);
    } catch (error) {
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
    refreshProfiles,
    change,
  };
}
