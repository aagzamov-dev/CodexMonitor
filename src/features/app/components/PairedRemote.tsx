import { useCallback, useEffect, useRef, useState } from "react";
import { AppWindow, Laptop, RefreshCw, X } from "lucide-react";
import { paired, type PairedHost } from "@services/tauri";
import { ModalShell } from "@/features/design-system/components/modal/ModalShell";
import "@/styles/paired.css";
import { rememberPairedComputers } from "../hooks/usePairedComputers";

type Close = { onClose: () => void };
const message = (cause: unknown) => cause instanceof Error ? cause.message : String(cause);

export function PairDialog({onClose, onConnect, scope}: Close & {scope: string; onConnect: (host: PairedHost, newWindow: boolean) => Promise<void> | void}) {
  const [authorized, setAuthorized] = useState<boolean | null>(null);
  const [hosts, setList] = useState<PairedHost[]>([]);
  const mounted = useRef(false);
  const setHosts = useCallback((list: PairedHost[]) => {
    if (!mounted.current) return;
    setList(list);
    rememberPairedComputers(list, scope);
  }, [scope]);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState("Checking paired computers…");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const normalized = code.replace(/[\s-]/g, "");
  const valid = /^[a-zA-Z0-9]{8}$/.test(normalized);
  useEffect(() => {
    mounted.current = true;
    let active = true;
    paired.isAuthorized(scope).then(async ready => {
      if (!active) return;
      setAuthorized(ready);
      if (ready) {
        const list = await paired.hosts(scope);
        if (active) setHosts(list);
      }
    })
      .catch(e => { if (active) setError(message(e)); })
      .finally(() => { if (active) setBusy(""); });
    return () => { active = false; mounted.current = false; };
  }, [scope, setHosts]);
  useEffect(() => {
    if (authorized && !busy) input.current?.focus();
  }, [authorized, busy]);
  async function run(label: string, action: () => Promise<void>) {
    if (busy) return;
    setBusy(label);
    setError("");
    setNotice("");
    try { await action(); } catch (e) { setError(message(e)); } finally { setBusy(""); }
  }
  const connect = (host: PairedHost, newWindow: boolean) => run("Connecting…", async () => {
    await paired.open(host.environmentId, scope, newWindow);
    try {
      if (input.current) return await onConnect(host, newWindow);
    } catch (error) {
      await paired.close(host.environmentId, scope, newWindow);
      throw error;
    }
    await paired.close(host.environmentId, scope, newWindow);
  });
  return <ModalShell ariaLabel="Codex Remote" cardClassName="pair-card" onBackdropClick={onClose}>
    <div onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape") onClose();
    }}>
      <header><strong className="ds-modal-title">Codex Remote</strong>
        <button className="ghost" aria-label="Close" onClick={onClose}><X size={15}/></button>
      </header>
      {authorized === false && <>
        <p>Authorize this Mac in your browser using the same ChatGPT account and workspace as the other computer.</p>
        <p>Monitor uses the unofficial rcodex helper. This grants access to control paired computers. Your existing Codex connection stays active.</p>
        <button className="primary" disabled={!!busy} onClick={() => void run(
          "Waiting for OpenAI. If access is disabled, cancel in the browser and check the selected workspace.",
          async () => {
            await paired.authorize(scope);
            if (!mounted.current) return;
            setAuthorized(true);
            setHosts(await paired.hosts(scope));
          },
        )}>Authorize this Mac</button>
      </>}
      {authorized && <>
      <p>On the other computer, enable Remote Control and run <code>codex remote-control pair</code>. Use the same ChatGPT account and Codex version on both computers.</p>
      <form onSubmit={e => {
        e.preventDefault();
        if (!valid || busy) return;
        setCode("");
        void run("Pairing…", async () => {
          setHosts(await paired.pair(normalized, scope));
          setNotice("Paired. Select the computer to connect.");
        });
      }}>
        <input ref={input} type="password" aria-label="Pairing code" placeholder="8-character pairing code"
          value={code} onChange={e => setCode(e.target.value)} disabled={!!busy && !busy.startsWith("Checking")}
          autoComplete="off" spellCheck={false} maxLength={16}/>
        <button className="primary" disabled={!valid || !!busy}>Pair</button>
      </form>
      <p>Experimental · Connected through rcodex. Keep your code private.</p>
      <header><strong>Paired computers</strong>
        <button className="ghost" aria-label="Refresh computers" disabled={!!busy}
          onClick={() => void run("Refreshing…", async () => setHosts(await paired.hosts(scope)))}><RefreshCw size={14}/></button>
      </header>
      {hosts.map(host => <div key={host.environmentId} className="pair-row">
        <button className="secondary pair-host" aria-label={host.name + (host.online ? " Connect" : " Offline")} disabled={!!busy || !host.online}
          onClick={() => void connect(host, false)}>
          <Laptop size={16}/>{host.name}<span>{host.online ? "Connect" : "Offline"}</span>
        </button>
        <button className="ghost" title="Open in New Window" aria-label={`Open ${host.name} in new window`}
          disabled={!!busy || !host.online} onClick={() => void connect(host, true)}>
          <AppWindow size={18}/>
        </button>
      </div>)}
      </>}
      {busy || notice ? <p role="status">{busy || notice}</p> : authorized && !hosts.length && !error && <p>No paired computers yet.</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  </ModalShell>;
}
