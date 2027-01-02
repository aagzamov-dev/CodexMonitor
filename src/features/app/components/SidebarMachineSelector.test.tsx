// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SidebarMachineSelector } from "./SidebarMachineSelector";
import { PairedScope } from "../hooks/usePairedScope";
import { ShowPairDialog } from "../hooks/machineSession";

const pc = { environmentId: "pc", name: "cachyos-work", online: true };
const api = vi.hoisted(() => ({
  current: false, mac: true, showMachine: vi.fn(), hosts: vi.fn(), open: vi.fn(), window: vi.fn(), returnToMain: vi.fn(),
}));
vi.mock("@services/tauri", () => ({ paired: api, monitorShowMachine: api.showMachine }));
vi.mock("@services/pairedHost", () => ({ get pairedHost() { return api.current ? pc : undefined; } }));
vi.mock("@utils/platformPaths", () => ({ isMacPlatform: () => api.mac }));

afterEach(() => {
  cleanup();
  localStorage.clear();
  api.current = false;
  api.mac = true;
  vi.clearAllMocks();
});

const tcp = { id: "tcp", name: "TCP server", host: "server:3925" };

function openMenu(activeMachineId: string | null = null) {
  api.hosts.mockResolvedValue([pc]);
  const switchMachine = vi.fn();
  render(<PairedScope.Provider value="legacy"><ShowPairDialog.Provider value={vi.fn()}>
    <SidebarMachineSelector activeMachineId={activeMachineId} remoteMachines={[tcp]} onManageConnections={vi.fn()} onSwitchMachine={switchMachine} />
  </ShowPairDialog.Provider></PairedScope.Provider>);
  fireEvent.click(screen.getByRole("button", { name: /Switch machine/ }));
  return switchMachine;
}

it("switches to a paired machine directly without changing local or TCP settings", async () => {
  const switchMachine = openMenu();
  fireEvent.click(await screen.findByRole("menuitemradio", { name: /cachyos-work/ }));
  await waitFor(() => expect(api.window).toHaveBeenCalledWith(pc, false, "legacy"));
  expect(switchMachine).not.toHaveBeenCalled();
  expect(api.returnToMain).not.toHaveBeenCalled();
});

it("returns to This Mac without disconnecting or reopening pairing", async () => {
  api.current = true;
  openMenu();
  expect(screen.queryByText("Show Main Window")).toBeNull();
  fireEvent.click(screen.getByRole("menuitemradio", { name: "This Mac" }));
  await waitFor(() => expect(api.returnToMain).toHaveBeenCalledWith(false));
  expect(api.open).not.toHaveBeenCalled();
});

it("uses a cached shortcut during discovery and keeps the current machine on failure", async () => {
  localStorage.setItem("codexmonitor.machineShortcuts", JSON.stringify([pc]));
  api.hosts.mockReturnValueOnce(new Promise(() => {}));
  api.window.mockRejectedValueOnce(new Error("Computer is offline"));
  const switchMachine = openMenu();
  fireEvent.click(screen.getByRole("menuitemradio", { name: /cachyos-work/ }));
  expect((await screen.findByRole("alert")).textContent).toContain("Computer is offline");
  expect(screen.getByRole("button", { name: /current: This Mac/ })).toBeTruthy();
  expect(switchMachine).not.toHaveBeenCalled();
});

it("does not duplicate the current host and leaves disconnect explicit", () => {
  api.current = true;
  localStorage.setItem("codexmonitor.machineShortcuts", JSON.stringify([pc]));
  openMenu();
  expect(screen.getAllByRole("menuitemradio", { name: /cachyos-work/ })).toHaveLength(1);
  fireEvent.click(screen.getByRole("menuitem", { name: "Disconnect" }));
  expect(api.returnToMain).toHaveBeenCalledWith(true);
});

it("shows only the destination's saved project and chat labels while switching", async () => {
  localStorage.setItem("codexmonitor.paired.pc.codexmonitor.sidebarPreview.v1",
    JSON.stringify([{id:"p", name:"Lucid", titles:["Remote history"]}]));
  api.window.mockImplementationOnce(() => new Promise(() => {}));
  openMenu();
  fireEvent.click(await screen.findByRole("menuitemradio", {name: /cachyos-work/}));
  expect(screen.getByText("Lucid")).toBeTruthy();
  expect(screen.getByText("Remote history")).toBeTruthy();
  expect(screen.queryByRole("button", {name: "Remote history"})).toBeNull();
});

it("switches to a saved TCP machine in the current macOS window", async () => {
  const switchMachine = openMenu();
  fireEvent.click(screen.getByRole("menuitemradio", { name: /TCP server/ }));
  await waitFor(() => expect(api.showMachine).toHaveBeenCalledWith("tcp", false));
  expect(switchMachine).not.toHaveBeenCalled();
});

it("opens This Mac in a new window and skips the current machine", async () => {
  openMenu("tcp");
  expect(screen.queryByRole("menuitem", { name: "Open TCP server in new window" })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "Open This Mac in new window" }));
  await waitFor(() => expect(api.showMachine).toHaveBeenCalledWith(null, true));
  expect(screen.getByRole("button", { name: /current: TCP server/ })).toBeTruthy();
});

it("offers the paired new-window action by keyboard without previewing the destination", async () => {
  localStorage.setItem("codexmonitor.paired.pc.codexmonitor.sidebarPreview.v1",
    JSON.stringify([{ id: "p", name: "Lucid", titles: ["Remote history"] }]));
  api.window.mockImplementationOnce(() => new Promise(() => {}));
  openMenu();
  const machine = await screen.findByRole("menuitemradio", { name: /cachyos-work/ });
  machine.focus();
  fireEvent.keyDown(machine, { key: "ArrowDown" });
  const open = screen.getByRole("menuitem", { name: "Open cachyos-work in new window" });
  expect(document.activeElement).toBe(open);
  fireEvent.click(open);
  expect(api.window).toHaveBeenCalledWith(pc, true, "legacy");
  expect(screen.queryByText("Remote history")).toBeNull();
});

it("keeps the existing switch on other desktop platforms", async () => {
  api.mac = false;
  const switchMachine = openMenu();
  expect(screen.queryByRole("menuitem", { name: "Open TCP server in new window" })).toBeNull();
  fireEvent.click(screen.getByRole("menuitemradio", { name: /TCP server/ }));
  await waitFor(() => expect(switchMachine).toHaveBeenCalledWith("tcp"));
  expect(api.showMachine).not.toHaveBeenCalled();
});
