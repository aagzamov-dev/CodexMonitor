// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PairDialog } from "./PairedRemote";

const api = vi.hoisted(() => ({
  isAuthorized: vi.fn(async () => true), authorize: vi.fn(),
  hosts: vi.fn<() => Promise<(typeof pc)[]>>().mockResolvedValue([]), pair: vi.fn(), open: vi.fn(), close: vi.fn(), request: vi.fn(),
}));
vi.mock("@services/tauri", () => ({ paired: api }));
vi.mock("@services/events", () => ({ subscribePaired: () => () => {} }));
afterEach(cleanup);
const pc = { name: "Office", environmentId: "pc", online: true };
it("waits for a valid code, clears it and opens only the selected host", async () => {
  api.pair.mockResolvedValue([pc, { ...pc, environmentId: "x", name: "Home", online: false }]);
  const connect = vi.fn();
  render(<PairDialog scope="second" onClose={vi.fn()} onConnect={connect} />);
  const code = await screen.findByLabelText("Pairing code") as HTMLInputElement;
  const button = screen.getByRole("button", { name: "Pair" }) as HTMLButtonElement;
  await waitFor(() => expect(api.hosts).toHaveBeenCalled());
  fireEvent.change(code, { target: { value: "abc" } });
  expect(button.disabled).toBe(true);
  fireEvent.change(code, { target: { value: "abcd-1234" } });
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  const office = await screen.findByRole("button", {name: /Office Connect/});
  expect(code.value).toBe("");
  expect((screen.getByRole("button", {name:/Home Offline/}) as HTMLButtonElement).disabled).toBe(true);
  expect(connect).not.toHaveBeenCalled();
  fireEvent.click(office);
  await waitFor(() => expect(connect).toHaveBeenCalledWith(pc, false));
});
it("offers the same paired host in a separate window", async () => {
  api.hosts.mockResolvedValueOnce([pc]);
  const connect = vi.fn();
  render(<PairDialog scope="second" onClose={vi.fn()} onConnect={connect} />);
  fireEvent.click(await screen.findByRole("button", {name:"Open Office in new window"}));
  await waitFor(() => expect(connect).toHaveBeenCalledWith(pc, true));
});

it("does not switch machines when a connection finishes after dismissal", async () => {
  api.hosts.mockResolvedValueOnce([pc]);
  let finish!: () => void;
  api.open.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  const connect = vi.fn();
  const { unmount } = render(<PairDialog scope="second" onClose={vi.fn()} onConnect={connect} />);
  fireEvent.click(await screen.findByRole("button",{name:/Office Connect/}));
  unmount();
  await act(async () => finish());
  expect(connect).not.toHaveBeenCalled();
  expect(api.close).toHaveBeenCalledWith("pc", "second", false);
});

it("keeps temporary codes out of enrollment and lets the user retry a declined request", async () => {
  api.isAuthorized.mockResolvedValueOnce(false);
  api.authorize.mockRejectedValueOnce(new Error("OpenAI declined authorization.")).mockResolvedValueOnce(undefined);
  api.pair.mockClear();
  api.hosts.mockClear();
  render(<PairDialog scope="second" onClose={vi.fn()} onConnect={vi.fn()} />);
  const authorize = await screen.findByRole("button", {name:"Authorize this Mac"});
  expect(screen.queryByLabelText("Pairing code")).toBeNull();
  fireEvent.click(authorize);
  expect((await screen.findByRole("alert")).textContent).toContain("declined");
  expect(api.hosts).not.toHaveBeenCalled();
  expect(api.pair).not.toHaveBeenCalled();
  fireEvent.click(authorize);
  expect(await screen.findByLabelText("Pairing code")).toBeTruthy();
  expect(api.hosts).toHaveBeenCalledOnce();
  expect(api.pair).not.toHaveBeenCalled();
});

it("releases a preconnected PC when an account switch cancels the window", async () => {
  api.hosts.mockResolvedValueOnce([pc]);
  api.close.mockClear();
  const connect = vi.fn().mockRejectedValue(new Error("Account changed"));
  render(<PairDialog scope="previous" onClose={vi.fn()} onConnect={connect} />);
  fireEvent.click(await screen.findByRole("button", { name: /Office Connect/ }));
  await screen.findByRole("alert");
  expect(api.close).toHaveBeenCalledWith("pc", "previous", false);
});
