// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { MachinePrefix } from "@app/hooks/machineSession";
import { usePromptHistory } from "./usePromptHistory";

const STORAGE_PREFIX = "codexmonitor.promptHistory.";

function getStorageKey(key: string) {
  return `${STORAGE_PREFIX}${key}`;
}

function createKeyEvent(key: "ArrowUp" | "ArrowDown") {
  let prevented = false;
  return {
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    get defaultPrevented() {
      return prevented;
    },
    preventDefault() {
      prevented = true;
    },
  } as unknown as React.KeyboardEvent<HTMLTextAreaElement>;
}

describe("usePromptHistory", () => {
  it("stores and recalls history per workspace key", () => {
    globalThis.localStorage.clear();
    vi.useFakeTimers();
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);

    const { result, rerender, unmount } = renderHook(
      ({ historyKey }) => {
        const [text, setText] = useState("");
        const [, setSelectionStart] = useState<number | null>(null);
        const textareaRef = useRef<HTMLTextAreaElement | null>(textarea);
        const history = usePromptHistory({
          historyKey,
          text,
          disabled: false,
          completionDisabled: false,
          isAutocompleteOpen: false,
          selectionStart: null,
          textareaRef,
          setText,
          setSelectionStart,
        });
        return { text, ...history };
      },
      { initialProps: { historyKey: "ws-1" } },
    );

    act(() => {
      result.current.recordHistory("first prompt");
    });
    expect(globalThis.localStorage.getItem(getStorageKey("ws-1"))).toBe(
      JSON.stringify(["first prompt"]),
    );

    rerender({ historyKey: "ws-2" });
    act(() => {
      result.current.recordHistory("second prompt");
    });
    expect(globalThis.localStorage.getItem(getStorageKey("ws-2"))).toBe(
      JSON.stringify(["second prompt"]),
    );
    expect(globalThis.localStorage.getItem(getStorageKey("ws-1"))).toBe(
      JSON.stringify(["first prompt"]),
    );

    rerender({ historyKey: "ws-1" });
    act(() => {
      result.current.handleHistoryKeyDown(createKeyEvent("ArrowUp"));
    });
    act(() => {
      vi.runAllTimers();
    });
    expect(result.current.text).toBe("first prompt");

    unmount();
    textarea.remove();
    vi.useRealTimers();
  });

  it("does not clobber stored history when switching keys", () => {
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem(
      getStorageKey("ws-a"),
      JSON.stringify(["alpha prompt"]),
    );
    globalThis.localStorage.setItem(
      getStorageKey("ws-b"),
      JSON.stringify(["beta prompt"]),
    );

    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);

    const { rerender, unmount } = renderHook(
      ({ historyKey }) => {
        const [text, setText] = useState("");
        const [, setSelectionStart] = useState<number | null>(null);
        const textareaRef = useRef<HTMLTextAreaElement | null>(textarea);
        return usePromptHistory({
          historyKey,
          text,
          disabled: false,
          completionDisabled: false,
          isAutocompleteOpen: false,
          selectionStart: null,
          textareaRef,
          setText,
          setSelectionStart,
        });
      },
      { initialProps: { historyKey: "ws-a" } },
    );

    rerender({ historyKey: "ws-b" });

    expect(globalThis.localStorage.getItem(getStorageKey("ws-a"))).toBe(
      JSON.stringify(["alpha prompt"]),
    );
    expect(globalThis.localStorage.getItem(getStorageKey("ws-b"))).toBe(
      JSON.stringify(["beta prompt"]),
    );

    unmount();
    textarea.remove();
  });

  it("suggests completions only from the active machine and workspace", () => {
    globalThis.localStorage.clear();
    const machinePrefix = "codexmonitor.machine.remote.";
    globalThis.localStorage.setItem(
      getStorageKey("ws-a"),
      JSON.stringify(["Inspect the local parser"]),
    );
    globalThis.localStorage.setItem(
      getStorageKey(machinePrefix + "ws-a"),
      JSON.stringify(["Inspect the remote parser"]),
    );

    const { result, rerender } = renderHook(
      ({ historyKey }) => usePromptHistory({
        historyKey,
        text: "Inspect",
        selectionStart: 7,
        disabled: false,
        completionDisabled: false,
        isAutocompleteOpen: false,
        textareaRef: useRef<HTMLTextAreaElement>(null),
        setText: vi.fn(),
        setSelectionStart: vi.fn(),
      }),
      {
        initialProps: { historyKey: "ws-a" },
        wrapper: ({ children }) => (
          <MachinePrefix.Provider value={machinePrefix}>{children}</MachinePrefix.Provider>
        ),
      },
    );

    expect(result.current.completion).toBe(" the remote parser");
    rerender({ historyKey: "ws-b" });
    expect(result.current.completion).toBeNull();
  });
});
