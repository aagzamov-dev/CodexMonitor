// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ForkChatPrompt } from "./ForkChatPrompt";
import { ThreadWriterNotice } from "./ThreadWriterNotice";

afterEach(cleanup);

function setup() {
  const fork = vi.fn<() => Promise<string | null>>();
  const select = vi.fn();
  const props = { opening: false, locked: true, fork, select, threadId: "source" };
  return { ...render(<ThreadWriterNotice {...props} />), props, fork, select };
}

it("offers branching only for a confirmed lock and keeps retry separate", () => {
  const { rerender, props, select, fork } = setup();
  fireEvent.click(screen.getByText("Try again"));
  expect(select).toHaveBeenCalledWith("source");
  expect(fork).not.toHaveBeenCalled();
  rerender(<ThreadWriterNotice {...props} opening />);
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<ThreadWriterNotice {...props} locked={false} />);
  expect(screen.queryByText("Branch chat")).toBeNull();
});

it("opens the naming prompt without selecting the original", () => {
  const { fork, select } = setup();
  fireEvent.click(screen.getByText("Branch chat"));
  expect(fork).toHaveBeenCalledOnce();
  expect(select).not.toHaveBeenCalled();
});

function prompt() {
  const fork = vi.fn<() => Promise<string | null>>();
  const select = vi.fn();
  const rename = vi.fn();
  const close = vi.fn();
  const view = render(<ForkChatPrompt sourceName="Review handoff" fork={fork}
    rename={rename} select={select} close={close} />);
  return { ...view, fork, select, rename, close };
}

it("preselects the original title and cancels without creating a branch", () => {
  const { fork, close } = prompt();
  const input = screen.getByDisplayValue("Review handoff") as HTMLInputElement;
  expect(input.selectionEnd).toBe(input.value.length);
  fireEvent.change(input, { target: { value: "  " } });
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(close).toHaveBeenCalledOnce();
  expect(fork).not.toHaveBeenCalled();
});

it("names only the new chat and blocks duplicate requests", async () => {
  const { fork, select, rename } = prompt();
  fork.mockResolvedValue("child");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "  New idea " } });
  const branch = screen.getByRole("button", { name: "Create branch" });
  await act(async () => {
    fireEvent.click(branch);
    fireEvent.click(branch);
  });
  expect(fork).toHaveBeenCalledTimes(1);
  expect(rename.mock.calls).toEqual([["child", "New idea"]]);
  expect(select.mock.calls).toEqual([["child"]]);
});

it("allows retry and accepts the unchanged default name", async () => {
  const { fork, select, rename } = prompt();
  fork.mockResolvedValueOnce(null).mockResolvedValueOnce("child");
  fireEvent.click(screen.getByText("Create branch"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(select).not.toHaveBeenCalled();
  await act(async () => { fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" }); });
  expect(rename).toHaveBeenCalledWith("child", "Review handoff");
});

it("does not redirect after leaving the source tab", async () => {
  const { fork, select, unmount } = prompt();
  fork.mockResolvedValue("child");
  await act(async () => {
    fireEvent.click(screen.getByText("Create branch"));
    unmount();
  });
  expect(select).not.toHaveBeenCalled();
});
