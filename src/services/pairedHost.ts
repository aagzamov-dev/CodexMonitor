import type { PairedHost } from "./tauri";

// Each webview stays bound to its session even when sharing a window.
declare global {
  interface Window {
    __MONITOR_SESSION__?: { account: string; owner: string };
    __MONITOR_LAUNCH_MS__?: number;
    __PAIRED_HOST__?: PairedHost & { scope: string; owner?: string; startupMs?: number | null; connectedMs?: number | null };
  }
}
export const pairedHost = typeof window === "undefined" ? undefined : window.__PAIRED_HOST__;
