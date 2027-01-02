import type { PairedHost } from "./tauri";

// The native window owns one host for its lifetime. Requests cannot move between machines.
declare global {
  interface Window {
    __MONITOR_LAUNCH_MS__?: number;
    __PAIRED_HOST__?: PairedHost & { scope: string; startupMs?: number | null; connectedMs?: number | null };
  }
}
export const pairedHost = typeof window === "undefined" ? undefined : window.__PAIRED_HOST__;
