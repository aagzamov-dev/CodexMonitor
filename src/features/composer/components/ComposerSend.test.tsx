/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isMobilePlatform } from "../../../utils/platformPaths";
import { Composer } from "./Composer";
import type {
  AppOption,
  AppMention,
  ComposerSendIntent,
  FollowUpMessageBehavior,
} from "../../../types";

vi.mock("../../../services/dragDrop", () => ({
  subscribeWindowDragDrop: vi.fn(() => () => {}),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `tauri://${path}`,
}));

vi.mock("../../../utils/platformPaths", async () => {
  const actual = await vi.importActual<typeof import("../../../utils/platformPaths")>(
    "../../../utils/platformPaths",
  );
  return {
    ...actual,
    isMobilePlatform: vi.fn(() => false),
  };
});

type HarnessProps = {
  insertRevision?: number;
  onSend: (
    text: string,
    images: string[],
    appMentions?: AppMention[],
    submitIntent?: ComposerSendIntent,
  ) => void;
  apps?: AppOption[];
  isProcessing?: boolean;
  followUpMessageBehavior?: FollowUpMessageBehavior;
  steerAvailable?: boolean;
  onSelectEffort?: (effort: string | null) => void;
  reasoningOptions?: string[];
  selectedServiceTier?: "fast" | "flex" | null;
  onSelectServiceTier?: (tier: "fast" | null) => void;
  onSelectFollowUpBehavior?: (behavior: FollowUpMessageBehavior) => void;
};

function ComposerHarness({
  insertRevision,
  onSend,
  apps = [],
  isProcessing = false,
  followUpMessageBehavior = "queue",
  steerAvailable = false,
  onSelectEffort = () => {},
  reasoningOptions = ["low", "medium", "high"],
  selectedServiceTier = null,
  onSelectServiceTier = () => {},
  onSelectFollowUpBehavior,
}: HarnessProps) {
  const [draftText, setDraftText] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  return (
    <Composer
      onSend={onSend}
      onStop={() => {}}
      canStop={false}
      isProcessing={isProcessing}
      appsEnabled={true}
      steerAvailable={steerAvailable}
      followUpMessageBehavior={followUpMessageBehavior}
      composerFollowUpHintEnabled={true}
      onSelectFollowUpBehavior={onSelectFollowUpBehavior}
      collaborationModes={[{ id: "default", label: "Default" }, { id: "plan", label: "Plan" }]}
      selectedCollaborationModeId={null}
      onSelectCollaborationMode={() => {}}
      models={[
        { id: "astra", displayName: "GPT-6.3-Astra", model: "astra", defaultReasoningEffort: "low" },
        { id: "sol", displayName: "GPT-6.2-Sol", model: "sol" },
      ]}
      selectedModelId="astra"
      onSelectModel={() => {}}
      reasoningOptions={reasoningOptions}
      selectedEffort="medium"
      onSelectEffort={onSelectEffort}
      selectedServiceTier={selectedServiceTier}
      onSelectServiceTier={onSelectServiceTier}
      reasoningSupported={true}
      accessMode="current"
      onSelectAccessMode={() => {}}
      skills={[]}
      apps={apps}
      prompts={[]}
      files={[]}
      draftText={insertRevision === undefined ? draftText : "hello ./src"}
      draftInsertRevision={insertRevision}
      onDraftChange={insertRevision === undefined ? setDraftText : undefined}
      textareaRef={textareaRef}
      dictationEnabled={false}
    />
  );
}

describe("Composer send triggers", () => {
  afterEach(() => {
    cleanup();
    vi.mocked(isMobilePlatform).mockReturnValue(false);
    vi.restoreAllMocks();
  });

  it("restores an inserted path even when the result matches the last published draft", () => {
    const onSend = vi.fn();
    const { rerender } = render(<ComposerHarness onSend={onSend} insertRevision={0} />);
    const field = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: "hello" } });
    expect(field.value).toBe("hello");
    rerender(<ComposerHarness onSend={onSend} insertRevision={1} />);
    expect(field.value).toBe("hello ./src");
  });

  it("sends once on Enter", () => {
    const onSend = vi.fn();
    render(<ComposerHarness onSend={onSend} />);

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "hello world" } });
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("hello world", [], undefined, "default");
  });

  it("offers the most recent matching prompt and accepts it with Tab without sending", () => {
    const onSend = vi.fn();
    render(<ComposerHarness onSend={onSend} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.focus(textarea);
    for (const value of ["Inspect the tests", "Inspect the parser"]) {
      fireEvent.change(textarea, { target: { value } });
      fireEvent.keyDown(textarea, { key: "Enter" });
    }
    onSend.mockClear();

    fireEvent.change(textarea, { target: { value: "inspect" } });
    expect(screen.getByText("the parser")).toBeTruthy();
    expect(fireEvent.keyDown(textarea, { key: "Tab" })).toBe(false);
    expect((textarea as HTMLTextAreaElement).value).toBe("inspect the parser");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("leaves Tab navigation available after Escape and away from the end of the draft", () => {
    render(<ComposerHarness onSend={vi.fn()} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.focus(textarea);
    fireEvent.change(textarea, { target: { value: "Check the release notes" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    fireEvent.change(textarea, { target: { value: "Check" } });
    expect(screen.getByText("the release notes")).toBeTruthy();

    expect(fireEvent.keyDown(textarea, { key: "Escape" })).toBe(false);
    expect(screen.queryByText("the release notes")).toBeNull();
    expect(fireEvent.keyDown(textarea, { key: "Tab" })).toBe(true);

    fireEvent.change(textarea, {
      target: { value: "Check the", selectionStart: 4, selectionEnd: 4 },
    });
    expect(screen.queryByText("release notes")).toBeNull();
    expect(fireEvent.keyDown(textarea, { key: "Tab" })).toBe(true);
    expect((textarea as HTMLTextAreaElement).value).toBe("Check the");
  });

  it("gives autocomplete and IME precedence over prompt history", () => {
    render(<ComposerHarness onSend={vi.fn()} />);
    const textarea = screen.getByRole("textbox");
    fireEvent.focus(textarea);
    for (const value of ["Inspect @selected file", "Investigate composition handling"]) {
      fireEvent.change(textarea, { target: { value } });
      fireEvent.keyDown(textarea, { key: "Enter" });
    }

    fireEvent.change(textarea, { target: { value: "Inspect @sele" } });
    expect(screen.queryByText("cted file")).toBeNull();

    fireEvent.change(textarea, { target: { value: "Investigate" } });
    expect(screen.getByText("composition handling")).toBeTruthy();
    fireEvent.compositionStart(textarea);
    expect(screen.queryByText("composition handling")).toBeNull();
    expect(fireEvent.keyDown(textarea, { key: "Tab", isComposing: true })).toBe(true);
    expect((textarea as HTMLTextAreaElement).value).toBe("Investigate");
  });

  it("sends once on send-button click", () => {
    const onSend = vi.fn();
    render(<ComposerHarness onSend={onSend} />);

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "from button" } });
    fireEvent.click(screen.getByLabelText("Send"));

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("from button", [], undefined, "default");
  });

  it("combines Fast and reasoning while keeping the model selector separate", () => {
    const props = {
      onSend: vi.fn(),
      onSelectEffort: vi.fn(),
      onSelectServiceTier: vi.fn(),
    };
    const { rerender } = render(<ComposerHarness {...props} />);
    const trigger = screen.getByRole("button", { name: "Thinking mode, Medium" });
    expect(screen.queryByRole("button", { name: "Speed" })).toBeNull();
    fireEvent.click(trigger);
    const slider = screen.getByRole("slider", { name: "Reasoning level" });
    expect(slider.getAttribute("aria-valuetext")).toBe("Medium");
    fireEvent.change(slider, { target: { value: "2" } });
    expect(props.onSelectEffort).toHaveBeenCalledWith("high");
    fireEvent.click(screen.getByRole("button", { name: "Fast mode", pressed: false }));
    expect(props.onSelectServiceTier).toHaveBeenCalledWith("fast");

    rerender(<ComposerHarness {...props} selectedServiceTier="fast" />);
    expect(trigger.getAttribute("aria-label")).toBe("Thinking mode, Medium, Fast");
    expect(screen.getByRole("button", { name: "Model" }).textContent).toBe("GPT-6.3-Astra");
    fireEvent.click(screen.getByRole("button", { name: "Fast mode", pressed: true }));
    expect(props.onSelectServiceTier).toHaveBeenLastCalledWith(null);
    props.onSelectServiceTier.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Reset reasoning and speed" }));
    expect(props.onSelectEffort).toHaveBeenLastCalledWith("low");
    expect(props.onSelectServiceTier).toHaveBeenCalledWith(null);
  });

  it("keeps Fast available without reasoning levels", () => {
    const onSelectServiceTier = vi.fn();
    render(<ComposerHarness onSend={vi.fn()} reasoningOptions={[]} onSelectServiceTier={onSelectServiceTier} />);
    fireEvent.click(screen.getByRole("button", { name: "Speed, Standard" }));
    expect(screen.queryByRole("slider")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Fast mode" }));
    expect(onSelectServiceTier).toHaveBeenCalledWith("fast");
  });

  it("blurs the textarea after Enter send on mobile", () => {
    vi.mocked(isMobilePlatform).mockReturnValue(true);
    const onSend = vi.fn();
    const blurSpy = vi.spyOn(HTMLTextAreaElement.prototype, "blur");
    render(<ComposerHarness onSend={onSend} />);

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "dismiss keyboard" } });
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(
      "dismiss keyboard",
      [],
      undefined,
      "default",
    );
    expect(blurSpy).toHaveBeenCalledTimes(1);
  });

  it("sends explicit app mentions when an app autocomplete item is selected", () => {
    const onSend = vi.fn();
    render(
      <ComposerHarness
        onSend={onSend}
        apps={[
          {
            id: "connector_calendar",
            name: "Calendar App",
            description: "Calendar integration",
            isAccessible: true,
          },
        ]}
      />,
    );

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "$cal" } });
    fireEvent.keyDown(textarea, { key: "Tab" });
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(
      "$calendar-app",
      [],
      [{ name: "Calendar App", path: "app://connector_calendar" }],
      "default",
    );
  });

  it("uses queue by default while processing when follow-up behavior is queue", () => {
    const onSend = vi.fn();
    render(
      <ComposerHarness
        onSend={onSend}
        isProcessing={true}
        followUpMessageBehavior="queue"
        steerAvailable={true}
      />,
    );

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "queue this" } });
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("queue this", [], undefined, "queue");
  });

  it("uses opposite follow-up behavior on Shift+Ctrl+Enter while processing", () => {
    const onSend = vi.fn();
    render(
      <ComposerHarness
        onSend={onSend}
        isProcessing={true}
        followUpMessageBehavior="queue"
        steerAvailable={true}
      />,
    );

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "steer this" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true, ctrlKey: true });

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("steer this", [], undefined, "steer");
  });

  it("falls back to queue when steer is selected but unavailable", () => {
    const onSend = vi.fn();
    render(
      <ComposerHarness
        onSend={onSend}
        isProcessing={true}
        followUpMessageBehavior="steer"
        steerAvailable={false}
      />,
    );

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "queue fallback" } });
    fireEvent.keyDown(textarea, { key: "Enter" });

    expect(screen.queryByText(/Steer unavailable/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Composer actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Follow-up behavior/ }));
    expect(screen.getByText(/Steer is unavailable for this chat/)).toBeTruthy();
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("queue fallback", [], undefined, "queue");
  });

  it("changes the follow-up preference from the composer menu without submitting the draft", () => {
    const onSend = vi.fn();
    const onSelectFollowUpBehavior = vi.fn();
    render(<ComposerHarness onSend={onSend} onSelectFollowUpBehavior={onSelectFollowUpBehavior} />);

    const textarea = screen.getByRole<HTMLTextAreaElement>("textbox");
    fireEvent.change(textarea, { target: { value: "Unsent draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Composer actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Follow-up behavior/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Steer" }));

    expect(onSelectFollowUpBehavior).toHaveBeenCalledWith("steer");
    expect(textarea.value).toBe("Unsent draft");
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps model and thinking mode in the toolbar and moves permissions to the menu", () => {
    render(<ComposerHarness onSend={vi.fn()} />);

    expect(screen.queryByText("Permissions")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Model" }));
    expect(screen.getByRole("menuitemradio", { name: "GPT-6.3-Astra", checked: true })).toBeTruthy();
    expect(screen.getByRole("menuitemradio", { name: "GPT-6.2-Sol", checked: false })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Model" }));

    fireEvent.click(screen.getByRole("button", { name: "Thinking mode, Medium" }));
    const slider = screen.getByRole("slider");
    expect(document.activeElement).toBe(slider);
    expect(fireEvent.keyDown(slider, { key: "ArrowUp" })).toBe(true);
    fireEvent.keyDown(slider, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Thinking mode, Medium" }));

    fireEvent.click(screen.getByRole("button", { name: "Composer actions" }));
    expect(screen.getByRole("menuitemcheckbox", { name: "Plan mode", checked: false })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /^Permissions/ }));
    expect(screen.getByRole("menuitemradio", { name: "On-Request", checked: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Back from Permissions" }));
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: /^Permissions/ }));
  });

  it("treats Shift+Ctrl+Enter like normal send when not processing", () => {
    const onSend = vi.fn();
    render(
      <ComposerHarness
        onSend={onSend}
        isProcessing={false}
        followUpMessageBehavior="queue"
        steerAvailable={true}
      />,
    );

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "normal shortcut send" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true, ctrlKey: true });

    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith(
      "normal shortcut send",
      [],
      undefined,
      "default",
    );
  });

  it("does not queue on Tab while processing", () => {
    const onSend = vi.fn();
    render(
      <ComposerHarness
        onSend={onSend}
        isProcessing={true}
        followUpMessageBehavior="queue"
        steerAvailable={true}
      />,
    );

    const textarea = screen.getByRole("textbox");
    fireEvent.change(textarea, { target: { value: "tab no send" } });
    fireEvent.keyDown(textarea, { key: "Tab" });

    expect(onSend).not.toHaveBeenCalled();
  });
});
