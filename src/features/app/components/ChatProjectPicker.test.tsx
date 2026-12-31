// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ChatProjectPicker } from "./ChatProjectPicker";

afterEach(cleanup);

const projects = ["Zap", "App"].map(name => ({
  id: name, name, path: "/projects/" + name, connected: true, settings: { sidebarCollapsed: false },
}));

it("uses project order and routes search results to the selected folder", () => {
  const choose = vi.fn();
  render(<ChatProjectPicker anchor={new DOMRect()} projects={projects} remote={false}
    choose={choose} close={vi.fn()} addFolder={vi.fn()} />);
  expect(screen.getAllByRole("button")[0].title).toBe(projects[0].path);
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: "app" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(choose).toHaveBeenCalledWith(projects[1]);
});

it("ignores a delayed remote folder result after leaving the picker", async () => {
  const choose = vi.fn();
  let finish!: (folder: typeof projects[number]) => void;
  const addFolder = vi.fn(() => new Promise<typeof projects[number]>(resolve => { finish = resolve; }));
  const view = render(<ChatProjectPicker anchor={new DOMRect()} projects={projects} remote
    choose={choose} close={vi.fn()} addFolder={addFolder} />);
  fireEvent.click(screen.getByText("Open remote folder…"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "/other" } });
  fireEvent.click(screen.getByText("Open remote folder…"));
  expect(addFolder).toHaveBeenCalledWith("/other", { activate: false });
  view.unmount();
  await act(async () => finish(projects[0]));
  expect(choose).not.toHaveBeenCalled();
});
