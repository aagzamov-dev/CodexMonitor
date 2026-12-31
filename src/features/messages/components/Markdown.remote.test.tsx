// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyPreview, loadPreview, saveRemoteFile } from "@services/pairedFiles";
import { Markdown } from "./Markdown";
import { Messages } from "./Messages";

const host = vi.hoisted(() => ({ pairedHost: { environmentId: "pc", scope: "account" } }));
vi.mock("@services/pairedHost", () => host);
vi.mock("@services/pairedFiles", async (original) => ({
  ...await original<typeof import("@services/pairedFiles")>(),
  loadPreview: vi.fn(),
  saveRemoteFile: vi.fn(),
  copyPreview: vi.fn(),
}));

const root = "/work/project";
const image = { name: "screen.png", root, path: root + "/screen.png", image: true };
const zip = { name: "all.zip", root, path: root + "/all.zip", image: false };
const blob = new Blob(["image"], { type: "image/png" });
let enterViewport: (visible?: boolean) => void;
const revoke = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(loadPreview).mockResolvedValue(blob);
  vi.mocked(copyPreview).mockResolvedValue(undefined);
  vi.mocked(saveRemoteFile).mockResolvedValue("/Downloads/CodexManitor/Chat/all.zip");
  class VisibleObserver {
    constructor(onChange: IntersectionObserverCallback) {
      enterViewport = (visible = true) => onChange(
        [{ isIntersecting: visible } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      );
    }
    observe() {}
    disconnect() {}
  }
  vi.stubGlobal("window", Object.create(window, { IntersectionObserver: { value: VisibleObserver } }));
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:preview";
    static revokeObjectURL = revoke;
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("paired chat files", () => {
  it("fetches images on visibility, reuses the blob for zoom and copy and revokes it on close", async () => {
    const view = render(<Markdown value="![Screenshot](/work/project/screen.png)" workspacePath={root} />);
    expect(loadPreview).not.toHaveBeenCalled();
    expect(enterViewport).toBeTypeOf("function");
    act(() => enterViewport());
    expect((await screen.findByAltText("Screenshot")).getAttribute("src")).toBe("blob:preview");
    fireEvent.click(screen.getByRole("button", { name: "Open screen.png" }));
    expect(screen.getByRole("dialog").querySelector("img")?.src).toBe("blob:preview");
    fireEvent.click(screen.getByRole("button", { name: "Copy image" }));
    expect(copyPreview).toHaveBeenCalledWith(blob);
    fireEvent.click(screen.getByRole("button", { name: "Save screen.png" }));
    expect(saveRemoteFile).toHaveBeenCalledWith(image, expect.any(Function), expect.any(AbortSignal), expect.objectContaining({ saveAs: false }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    view.rerender(<Markdown value="![Screenshot](/work/project/screen.png)\n\nMore text" workspacePath={root} />);
    expect(loadPreview).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(revoke).toHaveBeenCalledWith("blob:preview");
  });

  it("cancels queued previews on fast scroll and discards any late result", async () => {
    let queued!: AbortSignal;
    let finish!: (blob: Blob) => void;
    vi.mocked(loadPreview).mockImplementationOnce((_file, signal) => {
      queued = signal;
      return new Promise(resolve => { finish = resolve; });
    });
    render(<Markdown value="![Mobile](screen.png)" workspacePath={root} />);
    act(() => enterViewport());
    act(() => enterViewport(false));
    expect(queued.aborted).toBe(true);
    await act(async () => finish(blob));
    expect(screen.queryByAltText("Mobile")).toBeNull();
    act(() => enterViewport());
    expect(await screen.findByAltText("Mobile")).toBeTruthy();
  });

  it("saves under the sending chat and isolates the same file in another chat", async () => {
    const chat = {
      items: [{ id: "message", kind: "message", role: "assistant", text: "[ZIP download](all.zip)" }] as const,
      workspacePath: root, isThinking: false, openTargets: [], selectedOpenAppId: "",
    };
    let finish!: (path: string) => void;
    vi.mocked(saveRemoteFile).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const view = render(<Messages {...chat} items={[...chat.items]} threadId="a" chatTitle="First issue" />);
    fireEvent.click(screen.getByText("ZIP download"));
    expect(saveRemoteFile).toHaveBeenCalledWith(zip, expect.any(Function), expect.any(AbortSignal),
      { chatTitle: "First issue", threadId: "a", saveAs: false });
    view.rerender(<Messages {...chat} items={[...chat.items]} threadId="b" chatTitle="Second issue" />);
    fireEvent.click(screen.getByRole("button", { name: "Save all.zip" }), { shiftKey: true });
    expect(saveRemoteFile).toHaveBeenLastCalledWith(zip, expect.any(Function), expect.any(AbortSignal),
      { chatTitle: "Second issue", threadId: "b", saveAs: true });
    expect((await screen.findByText("Saved")).title).toBe("/Downloads/CodexManitor/Chat/all.zip");
    await act(async () => finish("/Downloads/CodexManitor/First issue/all.zip"));
  });

  it("keeps progress through chat changes and lets the user cancel and retry", async () => {
    const props = { value: "[ZIP download](all.zip)", workspacePath: root };
    let report!: (done: number, total: number) => void;
    let transfer!: AbortSignal;
    vi.mocked(saveRemoteFile).mockImplementationOnce((_file, progress, signal) => {
      report = progress;
      transfer = signal;
      return new Promise(resolve => signal.addEventListener("abort", () => resolve("")));
    });
    const view = render(<Markdown {...props} />);
    fireEvent.click(screen.getByText("ZIP download"));
    expect(saveRemoteFile).toHaveBeenCalledTimes(1);
    act(() => report(2 * 1024 * 1024, 8 * 1024 * 1024));
    expect(screen.getByText("25% · 2.0 MB / 8.0 MB")).toBeTruthy();
    view.rerender(<Markdown value="Another chat" workspacePath={root} />);
    expect(transfer.aborted).toBe(false);
    view.rerender(<Markdown {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel download of all.zip" }));
    expect(transfer.aborted).toBe(true);
    fireEvent.click(await screen.findByRole("button", { name: "Save all.zip" }));
    await waitFor(() => expect(saveRemoteFile).toHaveBeenCalledTimes(2));
  });

  it("allows saving the original when preview fails and retries on request", async () => {
    vi.mocked(loadPreview).mockRejectedValueOnce(new Error("Preview unavailable"));
    render(<Markdown value="![Screenshot](screen.png)" workspacePath={root} />);
    act(() => enterViewport());
    fireEvent.click(await screen.findByRole("button", { name: "Retry preview" }));
    act(() => enterViewport());
    expect(await screen.findByAltText("Screenshot")).toBeTruthy();
    expect(loadPreview).toHaveBeenLastCalledWith(image, expect.any(AbortSignal), true);
    expect(screen.getByRole("button", { name: "Save screen.png" })).toBeTruthy();
  });

  it("saves a linked archive after an error and keeps source line links navigable", async () => {
    const open = vi.fn();
    vi.mocked(saveRemoteFile).mockRejectedValueOnce(new Error("No free space"));
    render(<Markdown
      value="[All screenshots](/work/project/all.zip) [Source](/work/project/file.ts#L4)"
      workspacePath={root}
      onOpenFileLink={open}
    />);
    fireEvent.click(screen.getByText("All screenshots"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(saveRemoteFile).toHaveBeenCalledWith(zip, expect.any(Function), expect.any(AbortSignal), expect.objectContaining({ saveAs: false }));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Saved")).toBeTruthy();
    fireEvent.click(screen.getByText("Source"));
    expect(open).toHaveBeenCalledWith({ path: "/work/project/file.ts", line: 4, column: null });
    expect(saveRemoteFile).toHaveBeenCalledTimes(2);
  });

  it("loads a linked preview once without nesting interactive controls", async () => {
    const { container } = render(<Markdown
      value="[**![Mobile](./screen.png)**](/work/project/screen.png) ![Blocked](/private/screen.png) [`/work/project/all.zip`](all.zip)"
      workspacePath={root}
    />);
    act(() => enterViewport());
    expect(await screen.findByAltText("Mobile")).toBeTruthy();
    expect(loadPreview).toHaveBeenCalledTimes(1);
    expect(loadPreview).toHaveBeenCalledWith(image, expect.any(AbortSignal), false);
    expect(container.querySelector("a button, button a, button button")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Save all.zip" })).toHaveLength(1);
  });

  it("leaves external images and ordinary source links on their normal path", () => {
    const open = vi.fn();
    render(<Markdown value="![Public](https://example.com/image.png) [source](/work/project/file.ts#L4)" workspacePath={root} onOpenFileLink={open} />);
    expect(screen.getByAltText("Public").getAttribute("src")).toBe("https://example.com/image.png");
    fireEvent.click(screen.getByText("source"));
    expect(open).toHaveBeenCalledWith({ path: "/work/project/file.ts", line: 4, column: null });
    expect(loadPreview).not.toHaveBeenCalled();
    expect(saveRemoteFile).not.toHaveBeenCalled();
  });
});
