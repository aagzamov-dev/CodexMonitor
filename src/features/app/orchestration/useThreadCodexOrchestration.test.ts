// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { createElement, useRef, type PropsWithChildren } from "react";
import { MachinePrefix } from "@app/hooks/machineSession";
import {
  useThreadCodexOrchestration,
} from "./useThreadCodexOrchestration";

describe("useThreadCodexOrchestration", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("mirrors active-thread fast mode changes into the workspace no-thread scope", () => {
    const { result } = renderHook(() => {
      const activeWorkspaceIdForParamsRef = useRef<string | null>("ws-1");
      return useThreadCodexOrchestration({ activeWorkspaceIdForParamsRef });
    });

    act(() => {
      result.current.activeThreadIdRef.current = "thread-1";
      result.current.persistThreadCodexParams({ serviceTier: "fast" });
    });

    expect(result.current.getThreadCodexParams("ws-1", "thread-1")).toEqual(
      expect.objectContaining({ serviceTier: "fast" }),
    );
    expect(
      result.current.getThreadCodexParams("ws-1", "__no_thread__"),
    ).toEqual(expect.objectContaining({ serviceTier: "fast" }));
  });

  it("keeps workspace-home fast mode changes scoped to the no-thread selection", () => {
    const { result } = renderHook(() => {
      const activeWorkspaceIdForParamsRef = useRef<string | null>("ws-1");
      return useThreadCodexOrchestration({ activeWorkspaceIdForParamsRef });
    });

    act(() => {
      result.current.activeThreadIdRef.current = null;
      result.current.persistThreadCodexParams({ serviceTier: "fast" });
    });

    expect(result.current.getThreadCodexParams("ws-1", "__no_thread__")).toEqual(
      expect.objectContaining({ serviceTier: "fast" }),
    );
    expect(result.current.getThreadCodexParams("ws-1", "thread-1")).toBeNull();
  });

  it("restores the draft speed only on the machine where it was selected", () => {
    const mount = (prefix: string) => renderHook(() => {
      const activeWorkspaceIdForParamsRef = useRef<string | null>("ws-1");
      return useThreadCodexOrchestration({ activeWorkspaceIdForParamsRef });
    }, {
      wrapper: ({ children }: PropsWithChildren) =>
        createElement(MachinePrefix.Provider, { value: prefix }, children),
    });

    const local = mount("");
    act(() => local.result.current.persistThreadCodexParams({ serviceTier: "fast" }));
    local.unmount();

    const paired = mount("codexmonitor.paired.other.");
    expect(paired.result.current.getThreadCodexParams("ws-1", "__no_thread__")).toBeNull();
    act(() => paired.result.current.persistThreadCodexParams({ serviceTier: null }));
    paired.unmount();

    const tcp = mount("codexmonitor.machine.tcp.");
    expect(tcp.result.current.getThreadCodexParams("ws-1", "__no_thread__")).toBeNull();
    tcp.unmount();

    const reopened = mount("");
    expect(reopened.result.current.getThreadCodexParams("ws-1", "__no_thread__")?.serviceTier).toBe("fast");
  });
});
