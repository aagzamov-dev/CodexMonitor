import type { PairedHost } from "./tauri";

// The native window owns one host for its lifetime. Requests cannot move between machines.
declare global {
  interface Window { __PAIRED_HOST__?: PairedHost & { scope: string } }
}
export const pairedHost = typeof window === "undefined" ? undefined : window.__PAIRED_HOST__;
