import { useCallback, useRef, useState } from "react";
import type { DebugEntry } from "../../../types";

const MAX_DEBUG_ENTRIES = 200;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function summarizePayload({ label, payload, source }: DebugEntry): unknown {
  // RPC envelopes can contain entire histories, even on a single resume.
  if (source === "server" && label.startsWith("thread/")) {
    const envelope = record(payload);
    const result = record(envelope.result ?? payload);
    if (envelope.error) return { error: record(envelope.error).code ?? true };
    if (label === "thread/list response" || label === "thread/list older response") {
      return {
        count: Array.isArray(result.data) ? result.data.length : 0,
        hasMore: Boolean(result.nextCursor ?? result.next_cursor),
      };
    }
    if (["thread/resume response", "thread/start response", "thread/fork response"].includes(label)) {
      const turns = record(result.thread ?? result).turns;
      return {
        turns: Array.isArray(turns) ? turns.length : 0,
        readOnly: envelope.activeWriterElsewhere === true || result.activeWriterElsewhere === true,
      };
    }
  }
  if (Array.isArray(payload)) {
    return { _type: "array", count: payload.length, sample: payload.slice(0, 5) };
  }
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    const summarized: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      if (Array.isArray(obj[key])) {
        summarized[key] = { _type: "array", count: (obj[key] as unknown[]).length };
      } else {
        summarized[key] = obj[key];
      }
    }
    return summarized;
  }
  return payload;
}

export function useDebugLog() {
  const [debugOpen, setDebugOpenState] = useState(false);
  const [debugEntries, setDebugEntries] = useState<DebugEntry[]>([]);
  const [hasDebugAlerts, setHasDebugAlerts] = useState(false);
  const [debugPinned, setDebugPinned] = useState(false);
  const debugOpenRef = useRef(debugOpen);
  debugOpenRef.current = debugOpen;

  const isAlertEntry = useCallback((entry: DebugEntry) => {
    if (entry.source === "error" || entry.source === "stderr") {
      return true;
    }
    const label = entry.label.toLowerCase();
    if (label.includes("warn") || label.includes("warning")) {
      return true;
    }
    if (typeof entry.payload === "string") {
      const payload = entry.payload.toLowerCase();
      return payload.includes("warn") || payload.includes("warning");
    }
    return false;
  }, []);

  const addDebugEntry = useCallback(
    (entry: DebugEntry) => {
      const isAlert = isAlertEntry(entry);
      const timing = entry.source === "client" && entry.payload === undefined &&
        (entry.label.startsWith("thread/open ") || entry.label.startsWith("startup "));
      if (!debugOpenRef.current && !isAlert && !timing) {
        return;
      }
      if (isAlert) {
        setHasDebugAlerts(true);
      }
      const compactEntry = { ...entry, payload: summarizePayload(entry) };
      setDebugEntries((prev) => [...prev, compactEntry].slice(-MAX_DEBUG_ENTRIES));
    },
    [isAlertEntry],
  );

  const handleCopyDebug = useCallback(async () => {
    const text = debugEntries
      .map((entry) => {
        const timestamp = new Date(entry.timestamp).toLocaleTimeString();
        const payload =
          entry.payload !== undefined
            ? typeof entry.payload === "string"
              ? entry.payload
              : JSON.stringify(entry.payload, null, 2)
            : "";
        return [entry.source.toUpperCase(), timestamp, entry.label, payload]
          .filter(Boolean)
          .join("\n");
      })
      .join("\n\n");
    if (text) {
      await navigator.clipboard.writeText(text);
    }
  }, [debugEntries]);

  const clearDebugEntries = useCallback(() => {
    setDebugEntries([]);
    setHasDebugAlerts(false);
  }, []);

  const setDebugOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setDebugOpenState((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        if (resolved) {
          setDebugPinned(true);
        }
        return resolved;
      });
    },
    [],
  );

  const showDebugButton = hasDebugAlerts || debugOpen || debugPinned;

  return {
    debugOpen,
    setDebugOpen,
    debugEntries,
    hasDebugAlerts,
    showDebugButton,
    addDebugEntry,
    handleCopyDebug,
    clearDebugEntries,
  };
}
