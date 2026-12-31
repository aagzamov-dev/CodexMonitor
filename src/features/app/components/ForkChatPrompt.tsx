import { useRef, useState } from "react";
import { RenameThreadPrompt } from "@threads/components/RenameThreadPrompt";
import { useMachineActive } from "../hooks/machineSession";

type Props = {
  sourceName: string;
  fork: () => Promise<string | null>;
  rename: (id: string, name: string) => void;
  select: (id: string) => void;
  close: () => void;
};

export function ForkChatPrompt({ sourceName, fork, rename, select, close }: Props) {
  const [name, setName] = useState(sourceName);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  const active = useMachineActive();

  async function confirm() {
    const title = name.trim();
    if (!title || inFlight.current || !active()) return;
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    const child = await fork().catch(() => null);
    if (!child) {
      inFlight.current = false;
      setBusy(false);
      setFailed(true);
      return;
    }
    rename(child, title);
    close();
    if (active()) select(child);
  }

  return (
    <RenameThreadPrompt
      mode="fork"
      currentName={sourceName}
      name={name}
      busy={busy}
      error={failed ? "Couldn’t branch this chat. Check the connection and try again." : undefined}
      onChange={setName}
      onCancel={() => { if (!inFlight.current) close(); }}
      onConfirm={confirm}
    />
  );
}
