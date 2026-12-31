import { useMachinePrefix } from "@app/hooks/machineSession";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, RefObject } from "react";

const HISTORY_LIMIT = 200;
const DEFAULT_HISTORY_KEY = "default";
const STORAGE_PREFIX = "codexmonitor.promptHistory.";

function getStorageKey(key: string) {
  return `${STORAGE_PREFIX}${key}`;
}

function readStoredHistory(key: string): string[] {
  if (typeof window === "undefined") {
    return [];
  }
  const raw = window.localStorage.getItem(getStorageKey(key));
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter((item): item is string => typeof item === "string")
      .slice(-HISTORY_LIMIT);
  } catch {
    return [];
  }
}

function writeStoredHistory(key: string, value: string[]) {
  if (typeof window === "undefined") {
    return;
  }
  if (value.length === 0) {
    window.localStorage.removeItem(getStorageKey(key));
    return;
  }
  window.localStorage.setItem(getStorageKey(key), JSON.stringify(value));
}

type UsePromptHistoryOptions = {
  historyKey?: string | null;
  text: string;
  hasAttachments?: boolean;
  disabled: boolean;
  completionDisabled: boolean;
  isAutocompleteOpen: boolean;
  selectionStart: number | null;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  setText: (next: string) => void;
  setSelectionStart: (next: number | null) => void;
};

type UsePromptHistoryResult = {
  handleHistoryKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  handleHistoryTextChange: (next: string) => void;
  recordHistory: (value: string) => void;
  resetHistoryNavigation: () => void;
  completion: string | null;
};

export function usePromptHistory({
  historyKey,
  text,
  hasAttachments = false,
  disabled,
  completionDisabled,
  isAutocompleteOpen,
  selectionStart,
  textareaRef,
  setText,
  setSelectionStart,
}: UsePromptHistoryOptions): UsePromptHistoryResult {
  const [historyByKey, setHistoryByKey] = useState<Record<string, string[]>>({});
  const [historyIndex, setHistoryIndex] = useState<number | null>(null);
  const [dismissedCompletion, setDismissedCompletion] = useState<string | null>(null);
  const draftBeforeHistoryRef = useRef("");
  const loadedKeysRef = useRef<Set<string>>(new Set());
  const skipNextWriteRef = useRef(false);
  const historyByKeyRef = useRef(historyByKey);
  const prefix = useMachinePrefix();
  const defaultKey = prefix + DEFAULT_HISTORY_KEY;
  const activeKey = prefix + (historyKey ?? DEFAULT_HISTORY_KEY);
  const previousKeyRef = useRef(activeKey);
  const history = useMemo(() => historyByKey[activeKey] ?? [], [activeKey, historyByKey]);
  const completion = useMemo(() => {
    if (
      disabled ||
      completionDisabled ||
      isAutocompleteOpen ||
      historyIndex !== null ||
      selectionStart !== text.length ||
      text.trim().length < 3 ||
      text === dismissedCompletion
    ) {
      return null;
    }
    const prefix = text.toLowerCase();
    for (let index = history.length - 1; index >= 0; index -= 1) {
      const prompt = history[index];
      if (prompt.length > text.length && prompt.slice(0, text.length).toLowerCase() === prefix) {
        return prompt.slice(text.length);
      }
    }
    return null;
  }, [
    completionDisabled,
    disabled,
    dismissedCompletion,
    history,
    historyIndex,
    isAutocompleteOpen,
    selectionStart,
    text,
  ]);

  useEffect(() => {
    historyByKeyRef.current = historyByKey;
  }, [historyByKey]);

  useEffect(() => {
    const previousKey = previousKeyRef.current;
    previousKeyRef.current = activeKey;
    const stored = readStoredHistory(activeKey);
    const previousHistory = historyByKeyRef.current[previousKey] ?? [];
    const shouldMigrateDefault =
      previousKey === defaultKey &&
      activeKey !== defaultKey &&
      stored.length === 0 &&
      previousHistory.length > 0;
    const nextHistory = shouldMigrateDefault ? previousHistory : stored;

    if (shouldMigrateDefault) {
      writeStoredHistory(activeKey, nextHistory);
      writeStoredHistory(previousKey, []);
    }
    setHistoryByKey((prev) => {
      const existingActive = prev[activeKey];
      const alreadyLoaded = loadedKeysRef.current.has(activeKey);
      return {
        ...prev,
        // Avoid clobbering in-memory history with stale storage when switching keys quickly.
        [activeKey]: alreadyLoaded && existingActive ? existingActive : nextHistory,
        ...(shouldMigrateDefault ? { [previousKey]: [] } : {}),
      };
    });
    loadedKeysRef.current.add(activeKey);
    skipNextWriteRef.current = true;
    setHistoryIndex(null);
    setDismissedCompletion(null);
    draftBeforeHistoryRef.current = "";
  }, [activeKey, defaultKey]);

  useEffect(() => {
    if (!loadedKeysRef.current.has(activeKey)) {
      return;
    }
    if (skipNextWriteRef.current) {
      skipNextWriteRef.current = false;
      return;
    }
    writeStoredHistory(activeKey, history);
  }, [activeKey, history]);

  const resetHistoryNavigation = useCallback(() => {
    setHistoryIndex(null);
  }, []);

  const recordHistory = useCallback(
    (value: string) => {
      const trimmed = value.trim();
      if (!trimmed) {
        return;
      }
      const existing = historyByKeyRef.current[activeKey] ?? [];
      if (existing[existing.length - 1] === trimmed) {
        return;
      }
      const next = [...existing, trimmed].slice(-HISTORY_LIMIT);
      // Persist synchronously to avoid losing entries on fast key switches.
      writeStoredHistory(activeKey, next);
      loadedKeysRef.current.add(activeKey);
      setHistoryByKey((prev) => {
        const current = prev[activeKey] ?? [];
        if (current[current.length - 1] === trimmed) {
          return prev;
        }
        // Merge with any concurrent updates by recomputing from current state.
        const mergedNext = [...current, trimmed].slice(-HISTORY_LIMIT);
        return {
          ...prev,
          [activeKey]: mergedNext,
        };
      });
    },
    [activeKey],
  );

  const applyHistoryValue = useCallback(
    (nextValue: string) => {
      setText(nextValue);
      requestAnimationFrame(() => {
        const textarea = textareaRef.current;
        if (!textarea) {
          return;
        }
        textarea.focus();
        textarea.setSelectionRange(nextValue.length, nextValue.length);
        setSelectionStart(nextValue.length);
      });
    },
    [setSelectionStart, setText, textareaRef],
  );

  const handleHistoryKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (disabled || isAutocompleteOpen) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return;
      }
      if (completion && (event.key === "Tab" || event.key === "Escape")) {
        const textarea = event.currentTarget;
        if (textarea.selectionStart !== text.length || textarea.selectionEnd !== text.length) {
          return;
        }
        event.preventDefault();
        if (event.key === "Escape") {
          setDismissedCompletion(text);
        } else {
          const nextText = text + completion;
          setDismissedCompletion(nextText);
          applyHistoryValue(nextText);
        }
        return;
      }
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") {
        return;
      }
      if (history.length === 0) {
        return;
      }
      const isNavigating = historyIndex !== null;
      const isEmpty = text.length === 0 && !hasAttachments;
      if (!isNavigating && !isEmpty) {
        return;
      }
      if (!isNavigating && event.key === "ArrowDown") {
        return;
      }

      event.preventDefault();
      if (!isNavigating) {
        draftBeforeHistoryRef.current = text;
        const nextIndex = history.length - 1;
        setHistoryIndex(nextIndex);
        applyHistoryValue(history[nextIndex]);
        return;
      }

      if (event.key === "ArrowUp") {
        const nextIndex = Math.max(0, historyIndex - 1);
        if (nextIndex !== historyIndex) {
          setHistoryIndex(nextIndex);
          applyHistoryValue(history[nextIndex]);
        }
        return;
      }

      if (historyIndex >= history.length - 1) {
        setHistoryIndex(null);
        applyHistoryValue(draftBeforeHistoryRef.current);
        return;
      }

      const nextIndex = historyIndex + 1;
      setHistoryIndex(nextIndex);
      applyHistoryValue(history[nextIndex]);
    },
    [
      applyHistoryValue,
      completion,
      disabled,
      hasAttachments,
      history,
      historyIndex,
      isAutocompleteOpen,
      text,
    ],
  );

  const handleHistoryTextChange = useCallback(
    (_next: string) => {
      setDismissedCompletion(null);
      if (historyIndex !== null) {
        setHistoryIndex(null);
      }
    },
    [historyIndex],
  );

  return {
    handleHistoryKeyDown,
    handleHistoryTextChange,
    recordHistory,
    resetHistoryNavigation,
    completion,
  };
}
