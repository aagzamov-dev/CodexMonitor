// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SidebarMachineSelector } from "./SidebarMachineSelector";
import { PairedScope } from "../hooks/usePairedScope";
import { ShowPairDialog } from "../hooks/machineSession";

const pc = { environmentId: "pc", name: "cachyos-work", online: true };
const api = vi.hoisted(() => ({
  current: false, hosts: vi.fn(), open: vi.fn(), window: vi.fn(), returnToMain: vi.fn(),
}));
vi.mock("@services/tauri", () => ({ paired: api }));
vi.mock("@services/pairedHost", () => ({ get pairedHost() { return api.current ? pc : undefined; } }));
vi.mock("@utils/platformPaths", () => ({ isMacPlatform: () => true }));

afterEach(() => {
  cleanup();
  localStorage.clear();
  api.current = false;
  vi.clearAllMocks();
});

function openMenu() {
  api.hosts.mockResolvedValue([pc]);
  const switchMachine = vi.fn();
  render(<PairedScope.Provider value="legacy"><ShowPairDialog.Provider value={vi.fn()}>
    <SidebarMachineSelector activeMachineId={null} remoteMachines={[]} onManageConnections={vi.fn()} onSwitchMachine={switchMachine} />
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
