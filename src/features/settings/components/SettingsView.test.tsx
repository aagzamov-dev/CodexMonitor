// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppSettings, WorkspaceInfo } from "@/types";
import { AppearanceProvider, defaultAppearance, presets } from "@app/hooks/useAppearance";
import { clearWallpaper, readWallpaper, saveWallpaper } from "@app/hooks/wallpaper";
import {
  connectWorkspace,
  getAppBuildType,
  getAgentsSettings,
  getConfigModel,
  isCodexBundled,
  getExperimentalFeatureList,
  isMobileRuntime,
  getModelList,
  listWorkspaces,
  probeRemoteWorkspaces,
  readGlobalAgentsMd,
  readGlobalCodexConfigToml,
} from "@services/tauri";
import { subscribeErrorToasts } from "@services/toasts";
import { DEFAULT_COMMIT_MESSAGE_PROMPT } from "@utils/commitMessagePrompt";
import { SettingsView } from "./SettingsView";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: vi.fn(),
  open: vi.fn(),
}));

vi.mock("@app/hooks/wallpaper", () => ({
  clearWallpaper: vi.fn().mockResolvedValue(undefined),
  readWallpaper: vi.fn().mockResolvedValue(null),
  saveWallpaper: vi.fn().mockResolvedValue(undefined),
}));

const pairedRuntime = vi.hoisted(() => ({ active: false }));

vi.mock("@services/pairedHost", () => ({
  get pairedHost() {
    return pairedRuntime.active
      ? { environmentId: "office", name: "Office", online: true, scope: "account" }
      : undefined;
  },
}));

vi.mock("@services/tauri", async () => {
  const actual = await vi.importActual<typeof import("@services/tauri")>(
    "@services/tauri",
  );
  return {
    ...actual,
    connectWorkspace: vi.fn(),
    isCodexBundled: vi.fn(async (bin: string) => !bin || bin.endsWith('/CodexCLI.app/Contents/MacOS/codex')),
    getAppBuildType: vi.fn(),
    getModelList: vi.fn(),
    getConfigModel: vi.fn(),
    getExperimentalFeatureList: vi.fn(),
    getAgentsSettings: vi.fn(),
    isMobileRuntime: vi.fn(),
    listWorkspaces: vi.fn(),
    probeRemoteWorkspaces: vi.fn().mockResolvedValue(0),
    readGlobalAgentsMd: vi.fn().mockResolvedValue({ exists: false, content: "", truncated: false }),
    readGlobalCodexConfigToml: vi.fn().mockResolvedValue({ exists: false, content: "", truncated: false }),
  };
});

const connectWorkspaceMock = vi.mocked(connectWorkspace);
const getAppBuildTypeMock = vi.mocked(getAppBuildType);
const getConfigModelMock = vi.mocked(getConfigModel);
const getModelListMock = vi.mocked(getModelList);
const getExperimentalFeatureListMock = vi.mocked(getExperimentalFeatureList);
const getAgentsSettingsMock = vi.mocked(getAgentsSettings);
const isMobileRuntimeMock = vi.mocked(isMobileRuntime);
const listWorkspacesMock = vi.mocked(listWorkspaces);
connectWorkspaceMock.mockResolvedValue(undefined);
getAppBuildTypeMock.mockResolvedValue("release");
getConfigModelMock.mockResolvedValue(null);
isMobileRuntimeMock.mockResolvedValue(false);
listWorkspacesMock.mockResolvedValue([]);
getAgentsSettingsMock.mockResolvedValue({
  configPath: "/Users/me/.codex/config.toml",
  multiAgentEnabled: false,
  maxThreads: 6,
  maxDepth: 1,
  agents: [],
});

const baseSettings: AppSettings = {
  codexBin: null,
  codexArgs: null,
  backendMode: "local",
  remoteBackendProvider: "tcp",
  remoteBackendHost: "127.0.0.1:4732",
  remoteBackendToken: null,
  remoteBackends: [
    {
      id: "remote-default",
      name: "Primary remote",
      provider: "tcp",
      host: "127.0.0.1:4732",
      token: null,
    },
  ],
  activeRemoteBackendId: "remote-default",
  keepDaemonRunningAfterAppClose: false,
  defaultAccessMode: "current",
  reviewDeliveryMode: "inline",
  composerModelShortcut: null,
  composerAccessShortcut: null,
  composerReasoningShortcut: null,
  composerCollaborationShortcut: null,
  interruptShortcut: null,
  newAgentShortcut: null,
  newWorktreeAgentShortcut: null,
  newCloneAgentShortcut: null,
  activeChatNextShortcut: "ctrl+tab",
  activeChatPreviousShortcut: "ctrl+shift+tab",
  activeChatMenuShortcut: null,
  archiveThreadShortcut: null,
  toggleProjectsSidebarShortcut: null,
  toggleGitSidebarShortcut: null,
  branchSwitcherShortcut: null,
  toggleDebugPanelShortcut: null,
  toggleTerminalShortcut: null,
  cycleAgentNextShortcut: null,
  cycleAgentPrevShortcut: null,
  cycleWorkspaceNextShortcut: null,
  cycleWorkspacePrevShortcut: null,
  lastComposerModelId: null,
  lastComposerReasoningEffort: null,
  uiScale: 1,
  theme: "system",
  usageShowRemaining: false,
  showMessageFilePath: true,
  chatHistoryScrollbackItems: 200,
  threadTitleAutogenerationEnabled: false,
  automaticAppUpdateChecksEnabled: true,
  uiFontFamily:
    'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  codeFontFamily:
    'ui-monospace, "Cascadia Mono", "Segoe UI Mono", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
  codeFontSize: 11,
  notificationSoundsEnabled: true,
  systemNotificationsEnabled: true,
  subagentSystemNotificationsEnabled: true,
  splitChatDiffView: false,
  preloadGitDiffs: true,
  gitDiffIgnoreWhitespaceChanges: false,
  commitMessagePrompt: DEFAULT_COMMIT_MESSAGE_PROMPT,
  commitMessageModelId: null,
  collaborationModesEnabled: true,
  steerEnabled: true,
  followUpMessageBehavior: "queue",
  composerFollowUpHintEnabled: true,
  pauseQueuedMessagesWhenResponseRequired: true,
  unifiedExecEnabled: true,
  experimentalAppsEnabled: false,
  personality: "friendly",
  dictationEnabled: false,
  dictationModelId: "base",
  dictationPreferredLanguage: null,
  dictationHoldKey: null,
  composerEditorPreset: "default",
  composerFenceExpandOnSpace: false,
  composerFenceExpandOnEnter: false,
  composerFenceLanguageTags: false,
  composerFenceWrapSelection: false,
  composerFenceAutoWrapPasteMultiline: false,
  composerFenceAutoWrapPasteCodeLike: false,
  composerListContinuation: false,
  composerCodeBlockCopyUseModifier: false,
  workspaceGroups: [],
  openAppTargets: [
    {
      id: "vscode",
      label: "VS Code",
      kind: "app",
      appName: "Visual Studio Code",
      command: null,
      args: [],
    },
  ],
  selectedOpenAppId: "vscode",
  globalWorktreesFolder: null,
};

const createDoctorResult = () => ({
  ok: true,
  codexBin: null,
  version: null,
  appServerOk: true,
  details: null,
  path: null,
  nodeOk: true,
  nodeVersion: null,
  nodeDetails: null,
});

const createUpdateResult = () => ({
  ok: true,
  method: "brew_formula" as const,
  package: "codex",
  beforeVersion: "codex 0.0.0",
  afterVersion: "codex 0.0.1",
  upgraded: true,
  output: null,
  details: null,
});

const renderDisplaySection = (
  options: {
    appSettings?: Partial<AppSettings>;
    reduceTransparency?: boolean;
    onUpdateAppSettings?: ComponentProps<typeof SettingsView>["onUpdateAppSettings"];
    onToggleTransparency?: ComponentProps<typeof SettingsView>["onToggleTransparency"];
    section?: "Display & Sound" | "Appearance";
  } = {},
) => {
  cleanup();
  const onUpdateAppSettings =
    options.onUpdateAppSettings ?? vi.fn().mockResolvedValue(undefined);
  const onToggleTransparency = options.onToggleTransparency ?? vi.fn();
  const props: ComponentProps<typeof SettingsView> = {
    reduceTransparency: options.reduceTransparency ?? false,
    onToggleTransparency,
    appSettings: { ...baseSettings, ...options.appSettings },
    openAppIconById: {},
    onUpdateAppSettings,
    workspaceGroups: [],
    groupedWorkspaces: [],
    ungroupedLabel: "Ungrouped",
    onClose: vi.fn(),
    onMoveWorkspace: vi.fn(),
    onDeleteWorkspace: vi.fn(),
    onCreateWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onRenameWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onMoveWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onDeleteWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onAssignWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onRunDoctor: vi.fn().mockResolvedValue(createDoctorResult()),
    onUpdateWorkspaceSettings: vi.fn().mockResolvedValue(undefined),
    scaleShortcutTitle: "Scale shortcut",
    scaleShortcutText: "Use Command +/-",
    onTestNotificationSound: vi.fn(),
    onTestSystemNotification: vi.fn(),
    dictationModelStatus: null,
    onDownloadDictationModel: vi.fn(),
    onCancelDictationDownload: vi.fn(),
    onRemoveDictationModel: vi.fn(),
  };

  const settings = <SettingsView {...props} />;
  render(options.section === "Appearance" ? <AppearanceProvider>{settings}</AppearanceProvider> : settings);
  fireEvent.click(screen.getByRole("button", { name: options.section ?? "Display & Sound" }));

  return { onUpdateAppSettings, onToggleTransparency };
};

const renderComposerSection = (
  options: {
    appSettings?: Partial<AppSettings>;
    onUpdateAppSettings?: ComponentProps<typeof SettingsView>["onUpdateAppSettings"];
  } = {},
) => {
  cleanup();
  const onUpdateAppSettings =
    options.onUpdateAppSettings ?? vi.fn().mockResolvedValue(undefined);
  const props: ComponentProps<typeof SettingsView> = {
    reduceTransparency: false,
    onToggleTransparency: vi.fn(),
    appSettings: { ...baseSettings, ...options.appSettings },
    openAppIconById: {},
    onUpdateAppSettings,
    workspaceGroups: [],
    groupedWorkspaces: [],
    ungroupedLabel: "Ungrouped",
    onClose: vi.fn(),
    onMoveWorkspace: vi.fn(),
    onDeleteWorkspace: vi.fn(),
    onCreateWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onRenameWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onMoveWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onDeleteWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onAssignWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onRunDoctor: vi.fn().mockResolvedValue(createDoctorResult()),
    onUpdateWorkspaceSettings: vi.fn().mockResolvedValue(undefined),
    scaleShortcutTitle: "Scale shortcut",
    scaleShortcutText: "Use Command +/-",
    onTestNotificationSound: vi.fn(),
    onTestSystemNotification: vi.fn(),
    dictationModelStatus: null,
    onDownloadDictationModel: vi.fn(),
    onCancelDictationDownload: vi.fn(),
    onRemoveDictationModel: vi.fn(),
    initialSection: "composer",
  };

  render(<SettingsView {...props} />);
  return { onUpdateAppSettings };
};

const renderAboutSection = (
  options: {
    appSettings?: Partial<AppSettings>;
    onUpdateAppSettings?: ComponentProps<typeof SettingsView>["onUpdateAppSettings"];
    onToggleAutomaticAppUpdateChecks?: ComponentProps<
      typeof SettingsView
    >["onToggleAutomaticAppUpdateChecks"];
  } = {},
) => {
  cleanup();
  const onUpdateAppSettings =
    options.onUpdateAppSettings ?? vi.fn().mockResolvedValue(undefined);
  const onToggleAutomaticAppUpdateChecks =
    options.onToggleAutomaticAppUpdateChecks ?? vi.fn();
  const props: ComponentProps<typeof SettingsView> = {
    reduceTransparency: false,
    onToggleTransparency: vi.fn(),
    appSettings: { ...baseSettings, ...options.appSettings },
    openAppIconById: {},
    onUpdateAppSettings,
    onToggleAutomaticAppUpdateChecks,
    workspaceGroups: [],
    groupedWorkspaces: [],
    ungroupedLabel: "Ungrouped",
    onClose: vi.fn(),
    onMoveWorkspace: vi.fn(),
    onDeleteWorkspace: vi.fn(),
    onCreateWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onRenameWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onMoveWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onDeleteWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onAssignWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onRunDoctor: vi.fn().mockResolvedValue(createDoctorResult()),
    onUpdateWorkspaceSettings: vi.fn().mockResolvedValue(undefined),
    scaleShortcutTitle: "Scale shortcut",
    scaleShortcutText: "Use Command +/-",
    onTestNotificationSound: vi.fn(),
    onTestSystemNotification: vi.fn(),
    dictationModelStatus: null,
    onDownloadDictationModel: vi.fn(),
    onCancelDictationDownload: vi.fn(),
    onRemoveDictationModel: vi.fn(),
  };

  render(<SettingsView {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "About" }));

  return { onUpdateAppSettings, onToggleAutomaticAppUpdateChecks };
};

const renderFeaturesSection = (
  options: {
    appSettings?: Partial<AppSettings>;
    onUpdateAppSettings?: ComponentProps<typeof SettingsView>["onUpdateAppSettings"];
    experimentalFeaturesResponse?: unknown;
  } = {},
) => {
  cleanup();
  const onUpdateAppSettings =
    options.onUpdateAppSettings ?? vi.fn().mockResolvedValue(undefined);
  getExperimentalFeatureListMock.mockResolvedValue(
    (options.experimentalFeaturesResponse as Record<string, unknown>) ?? {
      data: [
        {
          name: "steer",
          stage: "stable",
          enabled: true,
          defaultEnabled: true,
          displayName: "Steer mode",
          description:
            "Send messages immediately. Use Tab to queue while a run is active.",
          announcement: null,
        },
        {
          name: "unified_exec",
          stage: "stable",
          enabled: true,
          defaultEnabled: true,
          displayName: "Background terminal",
          description: "Run long-running terminal commands in the background.",
          announcement: null,
        },
      ],
      nextCursor: null,
    },
  );
  const props: ComponentProps<typeof SettingsView> = {
    reduceTransparency: false,
    onToggleTransparency: vi.fn(),
    appSettings: { ...baseSettings, ...options.appSettings },
    openAppIconById: {},
    onUpdateAppSettings,
    workspaceGroups: [],
    groupedWorkspaces: [
      {
        id: null,
        name: "Ungrouped",
        workspaces: [workspace({ id: "w-features", name: "Features Workspace", connected: true })],
      },
    ],
    ungroupedLabel: "Ungrouped",
    onClose: vi.fn(),
    onMoveWorkspace: vi.fn(),
    onDeleteWorkspace: vi.fn(),
    onCreateWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onRenameWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onMoveWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onDeleteWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onAssignWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onRunDoctor: vi.fn().mockResolvedValue(createDoctorResult()),
    onUpdateWorkspaceSettings: vi.fn().mockResolvedValue(undefined),
    scaleShortcutTitle: "Scale shortcut",
    scaleShortcutText: "Use Command +/-",
    onTestNotificationSound: vi.fn(),
    onTestSystemNotification: vi.fn(),
    dictationModelStatus: null,
    onDownloadDictationModel: vi.fn(),
    onCancelDictationDownload: vi.fn(),
    onRemoveDictationModel: vi.fn(),
    initialSection: "features",
  };

  render(<SettingsView {...props} />);
  return { onUpdateAppSettings };
};

const workspace = (
  overrides: Omit<Partial<WorkspaceInfo>, "settings"> &
    Pick<WorkspaceInfo, "id" | "name"> & {
      settings?: Partial<WorkspaceInfo["settings"]>;
    },
): WorkspaceInfo => ({
  id: overrides.id,
  name: overrides.name,
  path: overrides.path ?? `/tmp/${overrides.id}`,
  connected: overrides.connected ?? false,
  kind: overrides.kind ?? "main",
  parentId: overrides.parentId ?? null,
  worktree: overrides.worktree ?? null,
  settings: {
    sidebarCollapsed: false,
    sortOrder: null,
    groupId: null,
    gitRoot: null,
    launchScript: null,
    launchScripts: null,
    worktreeSetupScript: null,
    ...overrides.settings,
  },
});

const renderEnvironmentsSection = (
  options: {
    appSettings?: Partial<AppSettings>;
    groupedWorkspaces?: ComponentProps<typeof SettingsView>["groupedWorkspaces"];
    onUpdateAppSettings?: ComponentProps<typeof SettingsView>["onUpdateAppSettings"];
    onUpdateWorkspaceSettings?: ComponentProps<typeof SettingsView>["onUpdateWorkspaceSettings"];
  } = {},
) => {
  cleanup();
  const onUpdateAppSettings =
    options.onUpdateAppSettings ?? vi.fn().mockResolvedValue(undefined);
  const onUpdateWorkspaceSettings =
    options.onUpdateWorkspaceSettings ?? vi.fn().mockResolvedValue(undefined);
  const defaultGroupedWorkspaces =
    options.groupedWorkspaces ??
    [
      {
        id: null,
        name: "Ungrouped",
        workspaces: [
          workspace({
            id: "w1",
            name: "Project One",
            settings: {
              sidebarCollapsed: false,
              worktreeSetupScript: "echo one",
            },
          }),
        ],
      },
    ];

  const buildProps = (
    nextOptions: {
      appSettings?: Partial<AppSettings>;
      groupedWorkspaces?: ComponentProps<typeof SettingsView>["groupedWorkspaces"];
    } = {},
  ): ComponentProps<typeof SettingsView> => ({
    reduceTransparency: false,
    onToggleTransparency: vi.fn(),
    appSettings: { ...baseSettings, ...options.appSettings, ...nextOptions.appSettings },
    openAppIconById: {},
    onUpdateAppSettings,
    workspaceGroups: [],
    groupedWorkspaces: nextOptions.groupedWorkspaces ?? defaultGroupedWorkspaces,
    ungroupedLabel: "Ungrouped",
    onClose: vi.fn(),
    onMoveWorkspace: vi.fn(),
    onDeleteWorkspace: vi.fn(),
    onCreateWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onRenameWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onMoveWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onDeleteWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onAssignWorkspaceGroup: vi.fn().mockResolvedValue(null),
    onRunDoctor: vi.fn().mockResolvedValue(createDoctorResult()),
    onUpdateWorkspaceSettings,
    scaleShortcutTitle: "Scale shortcut",
    scaleShortcutText: "Use Command +/-",
    onTestNotificationSound: vi.fn(),
    onTestSystemNotification: vi.fn(),
    dictationModelStatus: null,
    onDownloadDictationModel: vi.fn(),
    onCancelDictationDownload: vi.fn(),
    onRemoveDictationModel: vi.fn(),
    initialSection: "environments",
  });

  const renderResult = render(<SettingsView {...buildProps()} />);
  return {
    onUpdateAppSettings,
    onUpdateWorkspaceSettings,
    rerender: (
      nextOptions: {
        appSettings?: Partial<AppSettings>;
        groupedWorkspaces?: ComponentProps<typeof SettingsView>["groupedWorkspaces"];
      } = {},
    ) => renderResult.rerender(<SettingsView {...buildProps(nextOptions)} />),
  };
};

describe("SettingsView Appearance", () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("opens Appearance and applies the base theme from either settings section", async () => {
    const { onUpdateAppSettings } = renderDisplaySection({ section: "Appearance" });

    expect(screen.getByRole("group", { name: "Appearance preview" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Nord" }));
    fireEvent.change(screen.getByLabelText("Theme"), { target: { value: "dark" } });
    expect(onUpdateAppSettings).toHaveBeenCalledWith(
      expect.objectContaining({ theme: "dark" }),
    );
    expect(screen.getByRole("button", { name: "Default" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Nord" }));
    fireEvent.click(screen.getByRole("button", { name: "Display & Sound" }));
    expect(screen.getByLabelText<HTMLSelectElement>("Theme").value).toBe("dark");
    fireEvent.change(screen.getByLabelText("Theme"), { target: { value: "light" } });
    fireEvent.click(screen.getByRole("button", { name: "Appearance" }));
    expect(screen.getByRole("button", { name: "Default" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByLabelText<HTMLSelectElement>("Theme").value).toBe("light");
    await act(async () => {});
  });

  it("updates the preview from presets and valid custom colors and restores defaults", async () => {
    const { onToggleTransparency } = renderDisplaySection({ section: "Appearance" });
    const preview = screen.getByRole("group", { name: "Appearance preview" });

    fireEvent.click(screen.getByRole("button", { name: "Forest" }));
    expect(preview.style.getPropertyValue("--preview-accent")).toBe(presets.forest.accent);

    fireEvent.click(screen.getByRole("button", { name: "Custom" }));
    const accent = screen.getByRole<HTMLInputElement>("textbox", { name: "Accent hex" });
    fireEvent.change(accent, { target: { value: "#oops" } });
    fireEvent.blur(accent);
    expect(accent.value).toBe(defaultAppearance.colors.accent);
    fireEvent.change(accent, { target: { value: "#112233" } });
    expect(preview.style.getPropertyValue("--preview-accent")).toBe("#112233");
    fireEvent.click(screen.getByRole("button", { name: "Forest" }));
    fireEvent.click(screen.getByRole("button", { name: "Custom" }));
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Accent hex" }).value).toBe("#112233");

    fireEvent.change(screen.getByRole("slider", { name: "Menu opacity" }), { target: { value: "85" } });
    expect(preview.style.getPropertyValue("--preview-menu-opacity")).toBe("85%");
    fireEvent.click(screen.getByRole("button", { name: "Solid" }));
    expect(onToggleTransparency).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Reset appearance" }));
    expect(preview.style.getPropertyValue("--preview-accent")).toBe("");
    expect(preview.style.getPropertyValue("--preview-menu-opacity")).toBe("94%");
    await act(async () => {});
  });

  it("reports failed wallpaper imports and previews and removes a successful import", async () => {
    const photo = new File(["wallpaper"], "theme.webp", { type: "image/webp" });
    vi.mocked(readWallpaper).mockResolvedValueOnce(photo);
    vi.mocked(saveWallpaper).mockRejectedValueOnce(new Error("Choose a PNG, JPEG or WebP image."));
    vi.stubGlobal("URL", Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => "blob:appearance-test"),
      revokeObjectURL: vi.fn(),
    }));
    renderDisplaySection({ section: "Appearance" });
    fireEvent.click(screen.getByRole("button", { name: "Wallpaper" }));
    const fileInput = screen.getByLabelText("Wallpaper image file");
    const chooseButton = screen.getByRole("button", { name: "Choose image" });
    fireEvent.change(fileInput, { target: { files: [photo] } });
    expect(chooseButton.hasAttribute("disabled")).toBe(true);
    expect((await screen.findByRole("alert")).textContent).toContain("Choose a PNG, JPEG or WebP image.");

    fireEvent.change(fileInput, { target: { files: [photo] } });
    await screen.findByRole("button", { name: "Remove" });
    fireEvent.change(screen.getByLabelText("Apply wallpaper to"), { target: { value: "app" } });
    const preview = screen.getByRole("group", { name: "Appearance preview" });
    expect(preview.getAttribute("data-wallpaper-scope")).toBe("app");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(preview.hasAttribute("data-wallpaper-scope")).toBe(false));
    expect(clearWallpaper).toHaveBeenCalledOnce();
  });
});

describe("SettingsView Display", () => {
  it("updates the theme selection", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderDisplaySection({ onUpdateAppSettings });

    const select = screen.getByLabelText("Theme");
    fireEvent.change(select, { target: { value: "dark" } });

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ theme: "dark" }),
      );
    });
  });

  it("toggles remaining limits display", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderDisplaySection({ onUpdateAppSettings });

    const row = screen
      .getByText("Show remaining Codex limits")
      .closest(".settings-toggle-row") as HTMLElement | null;
    if (!row) {
      throw new Error("Expected remaining limits row");
    }
    const toggle = row.querySelector(
      "button.settings-toggle",
    ) as HTMLButtonElement | null;
    if (!toggle) {
      throw new Error("Expected remaining limits toggle");
    }
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ usageShowRemaining: true }),
      );
    });
  });

  it("toggles file path visibility in messages", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderDisplaySection({ onUpdateAppSettings });

    const row = screen
      .getByText("Show file path in messages")
      .closest(".settings-toggle-row") as HTMLElement | null;
    if (!row) {
      throw new Error("Expected file path visibility row");
    }
    const toggle = row.querySelector(
      "button.settings-toggle",
    ) as HTMLButtonElement | null;
    if (!toggle) {
      throw new Error("Expected file path visibility toggle");
    }
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ showMessageFilePath: false }),
      );
    });
  });

  it("toggles split chat and diff center panes", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderDisplaySection({ onUpdateAppSettings });

    const row = screen
      .getByText("Split chat and diff center panes")
      .closest(".settings-toggle-row") as HTMLElement | null;
    if (!row) {
      throw new Error("Expected split center panes row");
    }
    const toggle = row.querySelector("button.settings-toggle") as HTMLButtonElement | null;
    if (!toggle) {
      throw new Error("Expected split center panes toggle");
    }
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ splitChatDiffView: true }),
      );
    });
  });

  it("toggles reduce transparency", async () => {
    const onToggleTransparency = vi.fn();
    renderDisplaySection({ onToggleTransparency, reduceTransparency: false });

    const row = screen
      .getByText("Reduce transparency")
      .closest(".settings-toggle-row") as HTMLElement | null;
    if (!row) {
      throw new Error("Expected reduce transparency row");
    }
    const toggle = row.querySelector(
      "button.settings-toggle",
    ) as HTMLButtonElement | null;
    if (!toggle) {
      throw new Error("Expected reduce transparency toggle");
    }
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(onToggleTransparency).toHaveBeenCalledWith(true);
    });
  });

  it("commits interface scale on blur and enter with clamping", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderDisplaySection({ onUpdateAppSettings });

    const scaleInput = screen.getByLabelText("Interface scale");

    fireEvent.change(scaleInput, { target: { value: "500%" } });
    fireEvent.blur(scaleInput);

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ uiScale: 3 }),
      );
    });

    fireEvent.change(scaleInput, { target: { value: "3%" } });
    fireEvent.keyDown(scaleInput, { key: "Enter" });

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ uiScale: 0.1 }),
      );
    });
  });

  it("commits font family changes on blur and enter", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderDisplaySection({ onUpdateAppSettings });

    const uiFontInput = screen.getByLabelText("UI font family");
    fireEvent.change(uiFontInput, { target: { value: "Avenir, sans-serif" } });
    fireEvent.blur(uiFontInput);

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ uiFontFamily: "Avenir, sans-serif" }),
      );
    });

    const codeFontInput = screen.getByLabelText("Code font family");
    fireEvent.change(codeFontInput, {
      target: { value: "JetBrains Mono, monospace" },
    });
    fireEvent.keyDown(codeFontInput, { key: "Enter" });

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ codeFontFamily: "JetBrains Mono, monospace" }),
      );
    });
  });

  it("resets font families to defaults", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderDisplaySection({ onUpdateAppSettings });

    const resetButtons = screen.getAllByRole("button", { name: "Reset" });
    fireEvent.click(resetButtons[1]);
    fireEvent.click(resetButtons[2]);

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          uiFontFamily: expect.stringContaining("system-ui"),
        }),
      );
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          codeFontFamily: expect.stringContaining("ui-monospace"),
        }),
      );
    });
  });

  it("updates code font size from the slider", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderDisplaySection({ onUpdateAppSettings });

    const slider = screen.getByLabelText("Code font size");
    fireEvent.change(slider, { target: { value: "14" } });

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ codeFontSize: 14 }),
      );
    });
  });

  it("toggles notification sounds", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderDisplaySection({
      onUpdateAppSettings,
      appSettings: { notificationSoundsEnabled: false },
    });

    const row = screen
      .getByText("Notification sounds")
      .closest(".settings-toggle-row") as HTMLElement | null;
    if (!row) {
      throw new Error("Expected notification sounds row");
    }
    fireEvent.click(within(row).getByRole("button"));

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ notificationSoundsEnabled: true }),
      );
    });
  });

  it("toggles sub-agent system notifications", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderDisplaySection({
      onUpdateAppSettings,
      appSettings: { subagentSystemNotificationsEnabled: false },
    });

    const row = screen
      .getByText("Sub-agent notifications")
      .closest(".settings-toggle-row") as HTMLElement | null;
    if (!row) {
      throw new Error("Expected sub-agent notifications row");
    }
    fireEvent.click(within(row).getByRole("button"));

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ subagentSystemNotificationsEnabled: true }),
      );
    });
  });
});

describe("SettingsView About", () => {
  it("toggles automatic app update checks", async () => {
    const onToggleAutomaticAppUpdateChecks = vi.fn();
    renderAboutSection({
      onToggleAutomaticAppUpdateChecks,
      appSettings: { automaticAppUpdateChecksEnabled: false },
    });

    const row = screen
      .getByText("Automatically check for app updates")
      .closest(".settings-toggle-row") as HTMLElement | null;
    if (!row) {
      throw new Error("Expected automatic app update checks row");
    }
    fireEvent.click(within(row).getByRole("button"));

    await waitFor(() => {
      expect(onToggleAutomaticAppUpdateChecks).toHaveBeenCalledTimes(1);
    });
  });
});

describe("SettingsView Environments", () => {
  it("shows the global worktrees root input", () => {
    renderEnvironmentsSection({
      appSettings: { globalWorktreesFolder: "I:/existing-worktrees" },
    });

    const input = screen.getByLabelText("Global worktrees root");
    expect(input).toBeTruthy();
    expect((input as HTMLInputElement).value).toBe("I:/existing-worktrees");
    expect((input as HTMLInputElement).placeholder).toBe("/path/to/worktrees-root");
  });

  it("saves the global worktrees root through app settings", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    const onUpdateWorkspaceSettings = vi.fn().mockResolvedValue(undefined);
    renderEnvironmentsSection({
      onUpdateAppSettings,
      onUpdateWorkspaceSettings,
    });

    const input = screen.getByLabelText("Global worktrees root");
    fireEvent.change(input, { target: { value: "I:/cm-worktrees" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          globalWorktreesFolder: "I:/cm-worktrees",
        }),
      );
    });
    expect(onUpdateWorkspaceSettings).not.toHaveBeenCalled();
  });

  it("does not clear an existing global worktrees root when saving project-only changes", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    const onUpdateWorkspaceSettings = vi.fn().mockResolvedValue(undefined);
    renderEnvironmentsSection({
      appSettings: { globalWorktreesFolder: "I:/existing-worktrees" },
      onUpdateAppSettings,
      onUpdateWorkspaceSettings,
    });

    const textarea = screen.getByPlaceholderText("pnpm install");
    fireEvent.change(textarea, { target: { value: "echo updated" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(onUpdateWorkspaceSettings).toHaveBeenCalledWith("w1", {
        worktreeSetupScript: "echo updated",
        worktreesFolder: null,
      });
    });
    expect(onUpdateAppSettings).not.toHaveBeenCalled();
  });

  it("keeps the global worktrees root marked as saved after workspace save fails", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    const onUpdateWorkspaceSettings = vi
      .fn()
      .mockRejectedValueOnce(new Error("Failed to save workspace settings"))
      .mockResolvedValueOnce(undefined);
    renderEnvironmentsSection({
      appSettings: { globalWorktreesFolder: "I:/existing-worktrees" },
      onUpdateAppSettings,
      onUpdateWorkspaceSettings,
    });

    fireEvent.change(screen.getByLabelText("Global worktrees root"), {
      target: { value: "I:/cm-worktrees" },
    });
    fireEvent.change(screen.getByPlaceholderText("pnpm install"), {
      target: { value: "echo updated" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(
      await screen.findByText("Failed to save workspace settings"),
    ).toBeTruthy();
    expect(onUpdateAppSettings).toHaveBeenCalledTimes(1);
    expect(onUpdateWorkspaceSettings).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(onUpdateWorkspaceSettings).toHaveBeenCalledTimes(2);
    });
    expect(onUpdateAppSettings).toHaveBeenCalledTimes(1);
  });

  it("keeps the global worktrees root editable when there are no projects", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderEnvironmentsSection({
      groupedWorkspaces: [],
      onUpdateAppSettings,
    });

    expect(screen.getByText("No projects yet.")).toBeTruthy();
    const input = screen.getByLabelText("Global worktrees root");
    fireEvent.change(input, { target: { value: "I:/cm-worktrees" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          globalWorktreesFolder: "I:/cm-worktrees",
        }),
      );
    });
  });

  it("keeps the no-project global worktrees root save state active until the request resolves", async () => {
    let resolveSave: (() => void) | null = null;
    const pendingSave = new Promise<void>((resolve) => {
      resolveSave = resolve;
    });
    const onUpdateAppSettings = vi.fn().mockImplementation(() => pendingSave);
    renderEnvironmentsSection({
      groupedWorkspaces: [],
      onUpdateAppSettings,
    });

    fireEvent.change(screen.getByLabelText("Global worktrees root"), {
      target: { value: "I:/cm-worktrees" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(
        (screen.getByRole("button", { name: "Saving..." }) as HTMLButtonElement).disabled,
      ).toBe(true);
    });
    expect((screen.getByLabelText("Global worktrees root") as HTMLInputElement).disabled).toBe(
      true,
    );
    expect(onUpdateAppSettings).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Saving..." }));
    expect(onUpdateAppSettings).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSave?.();
      await pendingSave;
    });

    await waitFor(() => {
      expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(
        true,
      );
    });
  });

  it("resyncs the global worktrees root baseline after dirty state clears", async () => {
    const { rerender } = renderEnvironmentsSection({
      groupedWorkspaces: [],
      appSettings: { globalWorktreesFolder: null },
    });

    const input = screen.getByLabelText("Global worktrees root");
    fireEvent.change(input, { target: { value: "I:/typing" } });

    rerender({
      groupedWorkspaces: [],
      appSettings: { globalWorktreesFolder: "I:/loaded-from-settings" },
    });

    expect((screen.getByLabelText("Global worktrees root") as HTMLInputElement).value).toBe(
      "I:/typing",
    );

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));

    await waitFor(() => {
      expect((screen.getByLabelText("Global worktrees root") as HTMLInputElement).value).toBe(
        "I:/loaded-from-settings",
      );
    });
  });

  it("shows save errors for the global worktrees root when there are no projects", async () => {
    const onUpdateAppSettings = vi
      .fn()
      .mockRejectedValue(new Error("Failed to save global worktrees root"));
    renderEnvironmentsSection({
      groupedWorkspaces: [],
      onUpdateAppSettings,
    });

    const input = screen.getByLabelText("Global worktrees root");
    fireEvent.change(input, { target: { value: "I:/cm-worktrees" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(
      await screen.findByText("Failed to save global worktrees root"),
    ).toBeTruthy();
  });

  it("keeps the new global worktrees root as saved when workspace settings fail afterward", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    const onUpdateWorkspaceSettings = vi
      .fn()
      .mockRejectedValue(new Error("Failed to save workspace settings"));
    renderEnvironmentsSection({
      appSettings: { globalWorktreesFolder: "I:/existing-worktrees" },
      onUpdateAppSettings,
      onUpdateWorkspaceSettings,
    });

    const input = screen.getByLabelText("Global worktrees root");
    const textarea = screen.getByPlaceholderText("pnpm install");
    fireEvent.change(input, { target: { value: "I:/cm-worktrees" } });
    fireEvent.change(textarea, { target: { value: "echo updated" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(
      await screen.findByText("Failed to save workspace settings"),
    ).toBeTruthy();

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          globalWorktreesFolder: "I:/cm-worktrees",
        }),
      );
      expect(onUpdateWorkspaceSettings).toHaveBeenCalledWith("w1", {
        worktreeSetupScript: "echo updated",
        worktreesFolder: null,
      });
    });

    expect((input as HTMLInputElement).value).toBe("I:/cm-worktrees");

    onUpdateWorkspaceSettings.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(onUpdateWorkspaceSettings).toHaveBeenCalledTimes(2);
    });
    expect(onUpdateAppSettings).toHaveBeenCalledTimes(1);
  });

  it("saves the setup script for the selected project", async () => {
    const onUpdateWorkspaceSettings = vi.fn().mockResolvedValue(undefined);
    renderEnvironmentsSection({ onUpdateWorkspaceSettings });

    expect(
      screen.getByText("Environments", { selector: ".settings-section-title" }),
    ).toBeTruthy();
    const textarea = screen.getByPlaceholderText("pnpm install");
    expect((textarea as HTMLTextAreaElement).value).toBe("echo one");

    fireEvent.change(textarea, { target: { value: "echo updated" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(onUpdateWorkspaceSettings).toHaveBeenCalledWith("w1", {
        worktreeSetupScript: "echo updated",
        worktreesFolder: null,
      });
    });
  });

  it("normalizes whitespace-only scripts to null", async () => {
    const onUpdateWorkspaceSettings = vi.fn().mockResolvedValue(undefined);
    renderEnvironmentsSection({ onUpdateWorkspaceSettings });

    const textarea = screen.getByPlaceholderText("pnpm install");
    fireEvent.change(textarea, { target: { value: "   \n\t" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(onUpdateWorkspaceSettings).toHaveBeenCalledWith("w1", {
        worktreeSetupScript: null,
        worktreesFolder: null,
      });
    });
  });

  it("copies the setup script to the clipboard", async () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    try {
      renderEnvironmentsSection();

      fireEvent.click(screen.getByRole("button", { name: "Copy" }));

      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith("echo one");
      });
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(navigator, "clipboard", originalDescriptor);
      } else {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        delete (navigator as any).clipboard;
      }
    }
  });
});

describe("SettingsView Codex section", () => {
  it("skips unsupported global files when opening Settings from a paired computer", async () => {
    pairedRuntime.active = true;
    vi.mocked(isCodexBundled).mockClear();
    const readAgents = vi.mocked(readGlobalAgentsMd).mockClear();
    const readConfig = vi.mocked(readGlobalCodexConfigToml).mockClear();
    const unavailable = new Error("This action is unavailable with Codex Remote pairing.");
    readAgents.mockRejectedValue(unavailable);
    readConfig.mockRejectedValue(unavailable);
    const onToast = vi.fn();
    const unsubscribe = subscribeErrorToasts(onToast);

    try {
      await act(async () => renderComposerSection());
      expect(readAgents).not.toHaveBeenCalled();
      expect(readConfig).not.toHaveBeenCalled();
      expect(onToast).not.toHaveBeenCalled();

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Codex" }));
      });
      expect(screen.getByText(/global AGENTS\.md and config\.toml are unavailable over Codex Remote/i)).toBeTruthy();
      expect(screen.queryByRole("button", { name: /refresh global/i })).toBeNull();
      expect(screen.queryByLabelText("Default Codex path")).toBeNull();
      expect(screen.queryByLabelText("Default Codex args")).toBeNull();
      expect(screen.queryByRole("button", { name: /^(Run doctor|Update|Browse|Use PATH)$/ })).toBeNull();
      expect(isCodexBundled).not.toHaveBeenCalled();
      expect(screen.getByText("Default parameters")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /(?:create|save) global/i })).toBeNull();
    } finally {
      unsubscribe();
      pairedRuntime.active = false;
      readAgents.mockResolvedValue({ exists: false, content: "", truncated: false });
      readConfig.mockResolvedValue({ exists: false, content: "", truncated: false });
    }
  });

  it.each(["local", "remote"] as const)("still loads global files and reports real read errors in %s mode", async (backendMode) => {
    vi.mocked(readGlobalAgentsMd).mockResolvedValueOnce({
      exists: true,
      content: "# Global instructions",
      truncated: false,
    });
    vi.mocked(readGlobalCodexConfigToml).mockRejectedValueOnce(new Error("Permission denied"));
    const onToast = vi.fn();
    const unsubscribe = subscribeErrorToasts(onToast);

    try {
      await act(async () => renderComposerSection({ appSettings: { backendMode } }));
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Codex" }));
      });
      expect(screen.getByDisplayValue("# Global instructions")).toBeTruthy();
      expect(screen.getByText("Permission denied")).toBeTruthy();
      expect(onToast).toHaveBeenCalledWith(expect.objectContaining({
        title: "Couldn’t load global config.toml",
        message: "Permission denied",
      }));
    } finally {
      unsubscribe();
    }
  });

  it("updates review mode in codex section", async () => {
    cleanup();
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    render(
      <SettingsView
        workspaceGroups={[]}
        groupedWorkspaces={[]}
        ungroupedLabel="Ungrouped"
        onClose={vi.fn()}
        onMoveWorkspace={vi.fn()}
        onDeleteWorkspace={vi.fn()}
        onCreateWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onRenameWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onMoveWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onDeleteWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onAssignWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        reduceTransparency={false}
        onToggleTransparency={vi.fn()}
        appSettings={baseSettings}
        openAppIconById={{}}
        onUpdateAppSettings={onUpdateAppSettings}
        onRunDoctor={vi.fn().mockResolvedValue(createDoctorResult())}
        onRunCodexUpdate={vi.fn().mockResolvedValue(createUpdateResult())}
        onUpdateWorkspaceSettings={vi.fn().mockResolvedValue(undefined)}
        scaleShortcutTitle="Scale shortcut"
        scaleShortcutText="Use Command +/-"
        onTestNotificationSound={vi.fn()}
        onTestSystemNotification={vi.fn()}
        dictationModelStatus={null}
        onDownloadDictationModel={vi.fn()}
        onCancelDictationDownload={vi.fn()}
        onRemoveDictationModel={vi.fn()}
        initialSection="codex"
      />,
    );

    fireEvent.change(screen.getByLabelText("Review mode"), {
      target: { value: "detached" },
    });

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ reviewDeliveryMode: "detached" }),
      );
    });
  });

  it("hides Update for automatic and explicit ChatGPT CLI choices", async () => {
    cleanup();
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    render(
      <SettingsView
        workspaceGroups={[]}
        groupedWorkspaces={[]}
        ungroupedLabel="Ungrouped"
        onClose={vi.fn()}
        onMoveWorkspace={vi.fn()}
        onDeleteWorkspace={vi.fn()}
        onCreateWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onRenameWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onMoveWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onDeleteWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onAssignWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        reduceTransparency={false}
        onToggleTransparency={vi.fn()}
        appSettings={baseSettings}
        openAppIconById={{}}
        onUpdateAppSettings={onUpdateAppSettings}
        onRunDoctor={vi.fn().mockResolvedValue(createDoctorResult())}
        onRunCodexUpdate={vi.fn().mockResolvedValue(createUpdateResult())}
        onUpdateWorkspaceSettings={vi.fn().mockResolvedValue(undefined)}
        scaleShortcutTitle="Scale shortcut"
        scaleShortcutText="Use Command +/-"
        onTestNotificationSound={vi.fn()}
        onTestSystemNotification={vi.fn()}
        dictationModelStatus={null}
        onDownloadDictationModel={vi.fn()}
        onCancelDictationDownload={vi.fn()}
        onRemoveDictationModel={vi.fn()}
        initialSection="codex"
      />,
    );

    await screen.findByText("Update through ChatGPT");
    expect(screen.queryByTitle("Update Codex")).toBeNull();
    const path = screen.getByLabelText("Default Codex path");
    fireEvent.change(path, { target: { value: "/usr/local/bin/codex" } });
    await screen.findByTitle("Update Codex");
    fireEvent.change(path, {
      target: { value: "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex" },
    });
    await screen.findByText("Update through ChatGPT");
    expect(screen.queryByTitle("Update Codex")).toBeNull();
  });

  it.each(["local", "remote"] as const)("renders desktop server controls in %s mode", async (backendMode) => {
    cleanup();
    const onUpdateAppSettings = vi.fn<(settings: AppSettings) => Promise<void>>().mockResolvedValue(undefined);
    listWorkspacesMock.mockClear();
    render(
      <SettingsView
        workspaceGroups={[]}
        groupedWorkspaces={[]}
        ungroupedLabel="Ungrouped"
        onClose={vi.fn()}
        onMoveWorkspace={vi.fn()}
        onDeleteWorkspace={vi.fn()}
        onCreateWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onRenameWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onMoveWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onDeleteWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onAssignWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        reduceTransparency={false}
        onToggleTransparency={vi.fn()}
        appSettings={{
          ...baseSettings,
          backendMode,
          remoteBackendProvider: "tcp",
        }}
        openAppIconById={{}}
        onUpdateAppSettings={onUpdateAppSettings}
        onRunDoctor={vi.fn().mockResolvedValue(createDoctorResult())}
        onUpdateWorkspaceSettings={vi.fn().mockResolvedValue(undefined)}
        scaleShortcutTitle="Scale shortcut"
        scaleShortcutText="Use Command +/-"
        onTestNotificationSound={vi.fn()}
        onTestSystemNotification={vi.fn()}
        dictationModelStatus={null}
        onDownloadDictationModel={vi.fn()}
        onCancelDictationDownload={vi.fn()}
        onRemoveDictationModel={vi.fn()}
        initialSection="server"
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Start daemon" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Stop daemon" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Refresh status" })).toBeTruthy();
      expect(Boolean(screen.queryByRole("button", { name: "Connect & test" }))).toBe(backendMode === "remote");
      expect(screen.getByLabelText("Remote backend host")).toBeTruthy();
      expect(screen.getByLabelText("Remote backend token")).toBeTruthy();
    });
    expect(within(screen.getByRole("list", { name: "Saved remotes" })).getByText("Primary remote")).toBeTruthy();
    expect(screen.getByLabelText("Remote name")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Add remote" }));
    fireEvent.change(screen.getByLabelText("New remote name"), { target: { value: "Studio" } });
    fireEvent.change(screen.getByLabelText("New remote host"), { target: { value: "studio.local:4732" } });
    fireEvent.click(within(screen.getByRole("dialog", { name: "Add remote" })).getByRole("button", { name: "Save remote" }));

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledOnce();
    });
    expect(onUpdateAppSettings.mock.calls[0][0]).toMatchObject({
      backendMode,
      activeRemoteBackendId: baseSettings.activeRemoteBackendId,
      remoteBackendHost: baseSettings.remoteBackendHost,
      remoteBackends: [
        baseSettings.remoteBackends[0],
        { name: "Studio", host: "studio.local:4732", token: null, lastConnectedAtMs: null },
      ],
    });
    expect(listWorkspacesMock).not.toHaveBeenCalled();

    onUpdateAppSettings.mockRejectedValueOnce(new Error("Connection refused"));
    fireEvent.change(screen.getByLabelText("Backend mode"), {
      target: { value: backendMode === "local" ? "remote" : "local" },
    });
    expect(await screen.findByText("Connection refused")).toBeTruthy();
  });

  it("shows mobile-only server controls on iOS runtime", async () => {
    cleanup();
    const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
      window.navigator,
      "platform",
    );
    const originalUserAgentDescriptor = Object.getOwnPropertyDescriptor(
      window.navigator,
      "userAgent",
    );
    const originalTouchPointsDescriptor = Object.getOwnPropertyDescriptor(
      window.navigator,
      "maxTouchPoints",
    );

    Object.defineProperty(window.navigator, "platform", {
      configurable: true,
      value: "iPhone",
    });
    Object.defineProperty(window.navigator, "userAgent", {
      configurable: true,
      value:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
    });
    Object.defineProperty(window.navigator, "maxTouchPoints", {
      configurable: true,
      value: 5,
    });

    try {
      render(
        <SettingsView
          workspaceGroups={[]}
          groupedWorkspaces={[]}
          ungroupedLabel="Ungrouped"
          onClose={vi.fn()}
          onMoveWorkspace={vi.fn()}
          onDeleteWorkspace={vi.fn()}
          onCreateWorkspaceGroup={vi.fn().mockResolvedValue(null)}
          onRenameWorkspaceGroup={vi.fn().mockResolvedValue(null)}
          onMoveWorkspaceGroup={vi.fn().mockResolvedValue(null)}
          onDeleteWorkspaceGroup={vi.fn().mockResolvedValue(null)}
          onAssignWorkspaceGroup={vi.fn().mockResolvedValue(null)}
          reduceTransparency={false}
          onToggleTransparency={vi.fn()}
          appSettings={{
            ...baseSettings,
            backendMode: "local",
            remoteBackendProvider: "tcp",
          }}
          openAppIconById={{}}
          onUpdateAppSettings={vi.fn().mockResolvedValue(undefined)}
          onRunDoctor={vi.fn().mockResolvedValue(createDoctorResult())}
          onUpdateWorkspaceSettings={vi.fn().mockResolvedValue(undefined)}
          scaleShortcutTitle="Scale shortcut"
          scaleShortcutText="Use Command +/-"
          onTestNotificationSound={vi.fn()}
          onTestSystemNotification={vi.fn()}
          dictationModelStatus={null}
          onDownloadDictationModel={vi.fn()}
          onCancelDictationDownload={vi.fn()}
          onRemoveDictationModel={vi.fn()}
          initialSection="server"
        />,
      );

      await waitFor(() => {
        expect(screen.getByLabelText("Remote backend host")).toBeTruthy();
        expect(screen.getByLabelText("Remote backend token")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Connect & test" })).toBeTruthy();
      });

      expect(screen.queryByLabelText("Backend mode")).toBeNull();
      expect(screen.queryByRole("button", { name: "Start daemon" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Detect Tailscale" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Start Runner" })).toBeNull();
      expect(
        screen.getByText(/get the tailscale hostname and token from your desktop/i),
      ).toBeTruthy();
    } finally {
      if (originalPlatformDescriptor) {
        Object.defineProperty(window.navigator, "platform", originalPlatformDescriptor);
      } else {
        Reflect.deleteProperty(window.navigator, "platform");
      }
      if (originalUserAgentDescriptor) {
        Object.defineProperty(window.navigator, "userAgent", originalUserAgentDescriptor);
      } else {
        Reflect.deleteProperty(window.navigator, "userAgent");
      }
      if (originalTouchPointsDescriptor) {
        Object.defineProperty(
          window.navigator,
          "maxTouchPoints",
          originalTouchPointsDescriptor,
        );
      } else {
        Reflect.deleteProperty(window.navigator, "maxTouchPoints");
      }
    }
  });

  it("supports multiple saved remotes on iOS runtime", async () => {
    cleanup();
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
      window.navigator,
      "platform",
    );
    const originalUserAgentDescriptor = Object.getOwnPropertyDescriptor(
      window.navigator,
      "userAgent",
    );
    const originalTouchPointsDescriptor = Object.getOwnPropertyDescriptor(
      window.navigator,
      "maxTouchPoints",
    );

    Object.defineProperty(window.navigator, "platform", {
      configurable: true,
      value: "iPhone",
    });
    Object.defineProperty(window.navigator, "userAgent", {
      configurable: true,
      value:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
    });
    Object.defineProperty(window.navigator, "maxTouchPoints", {
      configurable: true,
      value: 5,
    });

    try {
      render(
        <SettingsView
          workspaceGroups={[]}
          groupedWorkspaces={[]}
          ungroupedLabel="Ungrouped"
          onClose={vi.fn()}
          onMoveWorkspace={vi.fn()}
          onDeleteWorkspace={vi.fn()}
          onCreateWorkspaceGroup={vi.fn().mockResolvedValue(null)}
          onRenameWorkspaceGroup={vi.fn().mockResolvedValue(null)}
          onMoveWorkspaceGroup={vi.fn().mockResolvedValue(null)}
          onDeleteWorkspaceGroup={vi.fn().mockResolvedValue(null)}
          onAssignWorkspaceGroup={vi.fn().mockResolvedValue(null)}
          reduceTransparency={false}
          onToggleTransparency={vi.fn()}
          appSettings={{
            ...baseSettings,
            remoteBackendProvider: "tcp",
            remoteBackendHost: "127.0.0.1:4732",
            remoteBackendToken: "token-a",
            remoteBackends: [
              {
                id: "remote-a",
                name: "Home Mac",
                provider: "tcp",
                host: "127.0.0.1:4732",
                token: "token-a",
              },
              {
                id: "remote-b",
                name: "Office Mac",
                provider: "tcp",
                host: "office-mac.tailnet.ts.net:4732",
                token: "token-b",
              },
            ],
            activeRemoteBackendId: "remote-a",
          }}
          openAppIconById={{}}
          onUpdateAppSettings={onUpdateAppSettings}
          onRunDoctor={vi.fn().mockResolvedValue(createDoctorResult())}
          onUpdateWorkspaceSettings={vi.fn().mockResolvedValue(undefined)}
          scaleShortcutTitle="Scale shortcut"
          scaleShortcutText="Use Command +/-"
          onTestNotificationSound={vi.fn()}
          onTestSystemNotification={vi.fn()}
          dictationModelStatus={null}
          onDownloadDictationModel={vi.fn()}
          onCancelDictationDownload={vi.fn()}
          onRemoveDictationModel={vi.fn()}
          initialSection="server"
        />,
      );

      await waitFor(() => {
        expect(screen.getByRole("list", { name: "Saved remotes" })).toBeTruthy();
        expect(screen.getByLabelText("Remote name")).toBeTruthy();
      });
      expect(screen.getAllByText(/Last connected: Never/i).length).toBeGreaterThan(0);

      fireEvent.click(screen.getByRole("button", { name: "Use Office Mac remote" }));

      await waitFor(() => {
        expect(onUpdateAppSettings).toHaveBeenCalledWith(
          expect.objectContaining({
            activeRemoteBackendId: "remote-b",
            remoteBackendProvider: "tcp",
            remoteBackendHost: "office-mac.tailnet.ts.net:4732",
            remoteBackendToken: "token-b",
          }),
        );
      });

      onUpdateAppSettings.mockClear();
      fireEvent.change(screen.getByLabelText("Remote name"), {
        target: { value: "Home Mac" },
      });
      fireEvent.blur(screen.getByLabelText("Remote name"));

      await waitFor(() => {
        expect(
          screen.getAllByText('A remote named "Home Mac" already exists.').length,
        ).toBeGreaterThan(0);
      });

      onUpdateAppSettings.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Add remote" }));
      expect(screen.getByRole("dialog", { name: "Add remote" })).toBeTruthy();
      expect(onUpdateAppSettings).toHaveBeenCalledTimes(0);

      fireEvent.click(screen.getByRole("button", { name: "Close add remote modal" }));
      expect(screen.queryByRole("dialog", { name: "Add remote" })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Add remote" }));
      fireEvent.change(screen.getByLabelText("New remote name"), {
        target: { value: "Travel Mac" },
      });
      fireEvent.change(screen.getByLabelText("New remote host"), {
        target: { value: "travel-mac.tailnet.ts.net:4732" },
      });
      fireEvent.change(screen.getByLabelText("New remote token"), {
        target: { value: "token-travel" },
      });
      vi.mocked(probeRemoteWorkspaces).mockRejectedValueOnce(new Error("Offline"));
      fireEvent.click(screen.getByRole("button", { name: "Connect & add" }));
      await waitFor(() => expect(screen.getAllByText("Offline").length).toBeGreaterThan(0));
      expect(onUpdateAppSettings).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog", { name: "Add remote" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Connect & add" }));

      await waitFor(() => expect(onUpdateAppSettings).toHaveBeenCalledTimes(1));
      const connectedSettings = onUpdateAppSettings.mock.calls[0]?.[0] as AppSettings;
      expect(connectedSettings.remoteBackendHost).toBe("travel-mac.tailnet.ts.net:4732");
      expect(connectedSettings.remoteBackendToken).toBe("token-travel");
      expect(connectedSettings.remoteBackends).toHaveLength(3);
      const connectedEntry = connectedSettings.remoteBackends.find(
        (entry) => entry.id === connectedSettings.activeRemoteBackendId,
      );
      expect(connectedEntry?.lastConnectedAtMs).toEqual(expect.any(Number));
      expect(screen.queryByRole("dialog", { name: "Add remote" })).toBeNull();
      expect(probeRemoteWorkspaces).toHaveBeenCalledWith("travel-mac.tailnet.ts.net:4732", "token-travel");

      onUpdateAppSettings.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Add remote" }));
      fireEvent.change(screen.getByLabelText("New remote token"), {
        target: { value: "" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Connect & add" }));

      await waitFor(() => {
        expect(screen.getByText("Remote backend token is required.")).toBeTruthy();
      });

      onUpdateAppSettings.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Move Home Mac down" }));

      await waitFor(() => {
        expect(onUpdateAppSettings).toHaveBeenCalledTimes(1);
        const nextSettings = onUpdateAppSettings.mock.calls[0]?.[0] as AppSettings;
        expect(nextSettings.remoteBackends[0]?.id).toBe("remote-b");
      });

      onUpdateAppSettings.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Delete Office Mac" }));
      fireEvent.click(screen.getByRole("button", { name: "Delete remote" }));

      await waitFor(() => {
        expect(onUpdateAppSettings).toHaveBeenCalledTimes(1);
        const nextSettings = onUpdateAppSettings.mock.calls[0]?.[0] as AppSettings;
        expect(nextSettings.remoteBackends.length).toBeGreaterThanOrEqual(1);
      });
    } finally {
      if (originalPlatformDescriptor) {
        Object.defineProperty(window.navigator, "platform", originalPlatformDescriptor);
      } else {
        Reflect.deleteProperty(window.navigator, "platform");
      }
      if (originalUserAgentDescriptor) {
        Object.defineProperty(window.navigator, "userAgent", originalUserAgentDescriptor);
      } else {
        Reflect.deleteProperty(window.navigator, "userAgent");
      }
      if (originalTouchPointsDescriptor) {
        Object.defineProperty(
          window.navigator,
          "maxTouchPoints",
          originalTouchPointsDescriptor,
        );
      } else {
        Reflect.deleteProperty(window.navigator, "maxTouchPoints");
      }
    }
  });

});

describe("SettingsView Codex defaults", () => {
  const createModelListResponse = (models: Array<Record<string, unknown>>) => ({
    result: { data: models },
  });

  it("uses the latest model and medium effort by default (no Default option)", async () => {
    cleanup();
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    getModelListMock.mockResolvedValue(
      createModelListResponse([
        {
          id: "gpt-4.1",
          model: "gpt-4.1",
          displayName: "GPT-4.1",
          description: "",
          supportedReasoningEfforts: [
            { reasoningEffort: "low", description: "" },
            { reasoningEffort: "medium", description: "" },
            { reasoningEffort: "high", description: "" },
          ],
          defaultReasoningEffort: "medium",
          isDefault: false,
        },
        {
          id: "gpt-5.1",
          model: "gpt-5.1",
          displayName: "GPT-5.1",
          description: "",
          supportedReasoningEfforts: [
            { reasoningEffort: "low", description: "" },
            { reasoningEffort: "medium", description: "" },
            { reasoningEffort: "high", description: "" },
          ],
          defaultReasoningEffort: "medium",
          isDefault: false,
        },
      ]),
    );

    render(
      <SettingsView
        workspaceGroups={[]}
        groupedWorkspaces={[
          {
            id: null,
            name: "Ungrouped",
            workspaces: [workspace({ id: "w1", name: "Workspace", connected: true })],
          },
        ]}
        ungroupedLabel="Ungrouped"
        onClose={vi.fn()}
        onMoveWorkspace={vi.fn()}
        onDeleteWorkspace={vi.fn()}
        onCreateWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onRenameWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onMoveWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onDeleteWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onAssignWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        reduceTransparency={false}
        onToggleTransparency={vi.fn()}
        appSettings={baseSettings}
        openAppIconById={{}}
        onUpdateAppSettings={onUpdateAppSettings}
        onRunDoctor={vi.fn().mockResolvedValue(createDoctorResult())}
        onRunCodexUpdate={vi.fn().mockResolvedValue(createUpdateResult())}
        onUpdateWorkspaceSettings={vi.fn().mockResolvedValue(undefined)}
        scaleShortcutTitle="Scale shortcut"
        scaleShortcutText="Use Command +/-"
        onTestNotificationSound={vi.fn()}
        onTestSystemNotification={vi.fn()}
        dictationModelStatus={null}
        onDownloadDictationModel={vi.fn()}
        onCancelDictationDownload={vi.fn()}
        onRemoveDictationModel={vi.fn()}
        initialSection="codex"
      />,
    );

    const modelSelect = screen.getByLabelText("Model") as HTMLSelectElement;
    const effortSelect = screen.getByLabelText(
      "Reasoning effort",
    ) as HTMLSelectElement;

    await waitFor(() => {
      expect(getModelListMock).toHaveBeenCalledWith("w1");
      expect(modelSelect.value).toBe("gpt-5.1");
    });

    expect(within(modelSelect).queryByRole("option", { name: /default/i })).toBeNull();
    expect(within(effortSelect).queryByRole("option", { name: /default/i })).toBeNull();
    expect(effortSelect.value).toBe("medium");

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          lastComposerModelId: "gpt-5.1",
          lastComposerReasoningEffort: "medium",
        }),
      );
    });
  });

  it("updates model and effort when the user changes the selects", async () => {
    cleanup();
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    getModelListMock.mockResolvedValue(
      createModelListResponse([
        {
          id: "gpt-4.1",
          model: "gpt-4.1",
          displayName: "GPT-4.1",
          description: "",
          supportedReasoningEfforts: [
            { reasoningEffort: "low", description: "" },
            { reasoningEffort: "medium", description: "" },
            { reasoningEffort: "high", description: "" },
          ],
          defaultReasoningEffort: "medium",
          isDefault: false,
        },
        {
          id: "gpt-5.1",
          model: "gpt-5.1",
          displayName: "GPT-5.1",
          description: "",
          supportedReasoningEfforts: [
            { reasoningEffort: "low", description: "" },
            { reasoningEffort: "medium", description: "" },
            { reasoningEffort: "high", description: "" },
          ],
          defaultReasoningEffort: "medium",
          isDefault: false,
        },
      ]),
    );

    render(
      <SettingsView
        workspaceGroups={[]}
        groupedWorkspaces={[
          {
            id: null,
            name: "Ungrouped",
            workspaces: [workspace({ id: "w1", name: "Workspace", connected: true })],
          },
        ]}
        ungroupedLabel="Ungrouped"
        onClose={vi.fn()}
        onMoveWorkspace={vi.fn()}
        onDeleteWorkspace={vi.fn()}
        onCreateWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onRenameWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onMoveWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onDeleteWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onAssignWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        reduceTransparency={false}
        onToggleTransparency={vi.fn()}
        appSettings={baseSettings}
        openAppIconById={{}}
        onUpdateAppSettings={onUpdateAppSettings}
        onRunDoctor={vi.fn().mockResolvedValue(createDoctorResult())}
        onRunCodexUpdate={vi.fn().mockResolvedValue(createUpdateResult())}
        onUpdateWorkspaceSettings={vi.fn().mockResolvedValue(undefined)}
        scaleShortcutTitle="Scale shortcut"
        scaleShortcutText="Use Command +/-"
        onTestNotificationSound={vi.fn()}
        onTestSystemNotification={vi.fn()}
        dictationModelStatus={null}
        onDownloadDictationModel={vi.fn()}
        onCancelDictationDownload={vi.fn()}
        onRemoveDictationModel={vi.fn()}
        initialSection="codex"
      />,
    );

    const modelSelect = screen.getByLabelText("Model") as HTMLSelectElement;
    const effortSelect = screen.getByLabelText(
      "Reasoning effort",
    ) as HTMLSelectElement;

    await waitFor(() => {
      expect(modelSelect.disabled).toBe(false);
      expect(modelSelect.value).toBe("gpt-5.1");
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ lastComposerModelId: "gpt-5.1" }),
      );
    });

    onUpdateAppSettings.mockClear();
    fireEvent.change(modelSelect, { target: { value: "gpt-4.1" } });

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ lastComposerModelId: "gpt-4.1" }),
      );
    });

    onUpdateAppSettings.mockClear();
    fireEvent.change(effortSelect, { target: { value: "high" } });

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ lastComposerReasoningEffort: "high" }),
      );
    });
  });
});

describe("SettingsView Features", () => {
  it("updates personality selection", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderFeaturesSection({ onUpdateAppSettings });

    fireEvent.change(screen.getByLabelText("Personality"), {
      target: { value: "pragmatic" },
    });

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ personality: "pragmatic" }),
      );
    });
  });

  it("hides steer mode dynamic feature row", async () => {
    renderFeaturesSection({
      appSettings: { steerEnabled: true },
    });

    await screen.findByText("Background terminal");
    expect(screen.queryByText("Steer mode")).toBeNull();
  });

  it("hides steer mode when returned as an experimental feature", async () => {
    renderFeaturesSection({
      appSettings: { steerEnabled: true },
      experimentalFeaturesResponse: {
        data: [
          {
            name: "steer",
            stage: "underDevelopment",
            enabled: true,
            defaultEnabled: true,
            displayName: "Steer mode",
            description: "Legacy steer feature row.",
            announcement: null,
          },
          {
            name: "responses_websockets",
            stage: "underDevelopment",
            enabled: false,
            defaultEnabled: false,
            displayName: null,
            description: null,
            announcement: null,
          },
        ],
        nextCursor: null,
      },
    });

    await screen.findByText(
      "Use Responses API WebSocket transport for OpenAI by default.",
    );
    expect(screen.queryByText("Steer mode")).toBeNull();
  });

  it("toggles background terminal in stable features", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderFeaturesSection({
      onUpdateAppSettings,
      appSettings: { unifiedExecEnabled: true },
    });

    const terminalTitle = await screen.findByText("Background terminal");
    const terminalRow = terminalTitle.closest(".settings-toggle-row");
    expect(terminalRow).not.toBeNull();

    const toggle = within(terminalRow as HTMLElement).getByRole("button");
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ unifiedExecEnabled: false }),
      );
    });
  });

  it("shows fallback description when Codex omits feature description", async () => {
    renderFeaturesSection({
      experimentalFeaturesResponse: {
        data: [
          {
            name: "responses_websockets",
            stage: "underDevelopment",
            enabled: false,
            defaultEnabled: false,
            displayName: null,
            description: null,
            announcement: null,
          },
        ],
        nextCursor: null,
      },
    });

    await screen.findByText(
      "Use Responses API WebSocket transport for OpenAI by default.",
    );
  });
});

describe("SettingsView Composer", () => {
  it("toggles follow-up hint visibility", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderComposerSection({
      onUpdateAppSettings,
      appSettings: {
        composerFollowUpHintEnabled: true,
      },
    });

    const hintTitle = await screen.findByText("Show follow-up shortcuts in the menu");
    const hintRow = hintTitle.closest(".settings-toggle-row");
    expect(hintRow).not.toBeNull();
    fireEvent.click(within(hintRow as HTMLElement).getByRole("button"));

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ composerFollowUpHintEnabled: false }),
      );
    });
  });

  it("updates follow-up behavior from queue to steer", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderComposerSection({
      onUpdateAppSettings,
      appSettings: {
        steerEnabled: true,
        followUpMessageBehavior: "queue",
      },
    });

    fireEvent.click(screen.getByRole("radio", { name: "Steer" }));

    await waitFor(() => {
      expect(onUpdateAppSettings).toHaveBeenCalledWith(
        expect.objectContaining({ followUpMessageBehavior: "steer" }),
      );
    });
  });

  it("disables steer follow-up behavior when steer is unavailable", async () => {
    const onUpdateAppSettings = vi.fn().mockResolvedValue(undefined);
    renderComposerSection({
      onUpdateAppSettings,
      appSettings: {
        steerEnabled: false,
        followUpMessageBehavior: "queue",
      },
    });

    const steerOption = screen.getByRole("radio", { name: "Steer" });
    expect(steerOption.hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByText(
        "Steer is unavailable in the current Codex config. Follow-ups will queue.",
      ),
    ).not.toBeNull();

    fireEvent.click(steerOption);
    await waitFor(() => {
      expect(onUpdateAppSettings).not.toHaveBeenCalled();
    });
  });
});

describe("SettingsView mobile layout", () => {
  it("uses a master/detail flow on narrow mobile widths", async () => {
    cleanup();
    const originalMatchMedia = window.matchMedia;
    const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(
      window.navigator,
      "platform",
    );
    const originalUserAgentDescriptor = Object.getOwnPropertyDescriptor(
      window.navigator,
      "userAgent",
    );
    const originalTouchPointsDescriptor = Object.getOwnPropertyDescriptor(
      window.navigator,
      "maxTouchPoints",
    );

    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("max-width: 720px"),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    Object.defineProperty(window.navigator, "platform", {
      configurable: true,
      value: "iPhone",
    });
    Object.defineProperty(window.navigator, "userAgent", {
      configurable: true,
      value:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
    });
    Object.defineProperty(window.navigator, "maxTouchPoints", {
      configurable: true,
      value: 5,
    });

    try {
      const rendered = render(
        <SettingsView
          workspaceGroups={[]}
          groupedWorkspaces={[]}
          ungroupedLabel="Ungrouped"
          onClose={vi.fn()}
          onMoveWorkspace={vi.fn()}
          onDeleteWorkspace={vi.fn()}
          onCreateWorkspaceGroup={vi.fn().mockResolvedValue(null)}
          onRenameWorkspaceGroup={vi.fn().mockResolvedValue(null)}
          onMoveWorkspaceGroup={vi.fn().mockResolvedValue(null)}
          onDeleteWorkspaceGroup={vi.fn().mockResolvedValue(null)}
          onAssignWorkspaceGroup={vi.fn().mockResolvedValue(null)}
          reduceTransparency={false}
          onToggleTransparency={vi.fn()}
          appSettings={baseSettings}
          openAppIconById={{}}
          onUpdateAppSettings={vi.fn().mockResolvedValue(undefined)}
          onRunDoctor={vi.fn().mockResolvedValue(createDoctorResult())}
          onUpdateWorkspaceSettings={vi.fn().mockResolvedValue(undefined)}
          scaleShortcutTitle="Scale shortcut"
          scaleShortcutText="Use Command +/-"
          onTestNotificationSound={vi.fn()}
          onTestSystemNotification={vi.fn()}
          dictationModelStatus={null}
          onDownloadDictationModel={vi.fn()}
          onCancelDictationDownload={vi.fn()}
          onRemoveDictationModel={vi.fn()}
        />,
      );

      expect(
        within(rendered.container).queryByText("Sections"),
      ).toBeNull();
      expect(
        rendered.container.querySelectorAll(".ds-panel-nav-item-disclosure")
          .length,
      ).toBeGreaterThan(0);

      fireEvent.click(
        within(rendered.container).getByRole("button", {
          name: "Display & Sound",
        }),
      );

      await waitFor(() => {
        expect(
          within(rendered.container).getByRole("button", {
            name: "Back to settings sections",
          }),
        ).toBeTruthy();
        expect(
          within(rendered.container).getByText("Display & Sound", {
            selector: ".settings-mobile-detail-title",
          }),
        ).toBeTruthy();
      });

      fireEvent.click(
        within(rendered.container).getByRole("button", {
          name: "Back to settings sections",
        }),
      );

      await waitFor(() => {
        expect(within(rendered.container).queryByText("Sections")).toBeNull();
      });
    } finally {
      if (originalMatchMedia) {
        Object.defineProperty(window, "matchMedia", {
          configurable: true,
          writable: true,
          value: originalMatchMedia,
        });
      } else {
        Reflect.deleteProperty(window, "matchMedia");
      }
      if (originalPlatformDescriptor) {
        Object.defineProperty(window.navigator, "platform", originalPlatformDescriptor);
      } else {
        Reflect.deleteProperty(window.navigator, "platform");
      }
      if (originalUserAgentDescriptor) {
        Object.defineProperty(window.navigator, "userAgent", originalUserAgentDescriptor);
      } else {
        Reflect.deleteProperty(window.navigator, "userAgent");
      }
      if (originalTouchPointsDescriptor) {
        Object.defineProperty(
          window.navigator,
          "maxTouchPoints",
          originalTouchPointsDescriptor,
        );
      } else {
        Reflect.deleteProperty(window.navigator, "maxTouchPoints");
      }
    }
  });
});

describe("SettingsView Shortcuts", () => {
  it("closes on Cmd+W", async () => {
    const onClose = vi.fn();
    render(
      <SettingsView
        workspaceGroups={[]}
        groupedWorkspaces={[]}
        ungroupedLabel="Ungrouped"
        onClose={onClose}
        onMoveWorkspace={vi.fn()}
        onDeleteWorkspace={vi.fn()}
        onCreateWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onRenameWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onMoveWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onDeleteWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onAssignWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        reduceTransparency={false}
        onToggleTransparency={vi.fn()}
        appSettings={baseSettings}
        openAppIconById={{}}
        onUpdateAppSettings={vi.fn().mockResolvedValue(undefined)}
        onRunDoctor={vi.fn().mockResolvedValue(createDoctorResult())}
        onUpdateWorkspaceSettings={vi.fn().mockResolvedValue(undefined)}
        scaleShortcutTitle="Scale shortcut"
        scaleShortcutText="Use Command +/-"
        onTestNotificationSound={vi.fn()}
        onTestSystemNotification={vi.fn()}
        dictationModelStatus={null}
        onDownloadDictationModel={vi.fn()}
        onCancelDictationDownload={vi.fn()}
        onRemoveDictationModel={vi.fn()}
      />,
    );

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "w", metaKey: true, bubbles: true }),
      );
    });

    await waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
  });

  it("closes on Escape", async () => {
    const onClose = vi.fn();
    render(
      <SettingsView
        workspaceGroups={[]}
        groupedWorkspaces={[]}
        ungroupedLabel="Ungrouped"
        onClose={onClose}
        onMoveWorkspace={vi.fn()}
        onDeleteWorkspace={vi.fn()}
        onCreateWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onRenameWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onMoveWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onDeleteWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onAssignWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        reduceTransparency={false}
        onToggleTransparency={vi.fn()}
        appSettings={baseSettings}
        openAppIconById={{}}
        onUpdateAppSettings={vi.fn().mockResolvedValue(undefined)}
        onRunDoctor={vi.fn().mockResolvedValue(createDoctorResult())}
        onUpdateWorkspaceSettings={vi.fn().mockResolvedValue(undefined)}
        scaleShortcutTitle="Scale shortcut"
        scaleShortcutText="Use Command +/-"
        onTestNotificationSound={vi.fn()}
        onTestSystemNotification={vi.fn()}
        dictationModelStatus={null}
        onDownloadDictationModel={vi.fn()}
        onCancelDictationDownload={vi.fn()}
        onRemoveDictationModel={vi.fn()}
      />,
    );

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });

    await waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
  });

  it("closes when clicking the modal backdrop", async () => {
    const onClose = vi.fn();
    const { container } = render(
      <SettingsView
        workspaceGroups={[]}
        groupedWorkspaces={[]}
        ungroupedLabel="Ungrouped"
        onClose={onClose}
        onMoveWorkspace={vi.fn()}
        onDeleteWorkspace={vi.fn()}
        onCreateWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onRenameWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onMoveWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onDeleteWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onAssignWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        reduceTransparency={false}
        onToggleTransparency={vi.fn()}
        appSettings={baseSettings}
        openAppIconById={{}}
        onUpdateAppSettings={vi.fn().mockResolvedValue(undefined)}
        onRunDoctor={vi.fn().mockResolvedValue(createDoctorResult())}
        onUpdateWorkspaceSettings={vi.fn().mockResolvedValue(undefined)}
        scaleShortcutTitle="Scale shortcut"
        scaleShortcutText="Use Command +/-"
        onTestNotificationSound={vi.fn()}
        onTestSystemNotification={vi.fn()}
        dictationModelStatus={null}
        onDownloadDictationModel={vi.fn()}
        onCancelDictationDownload={vi.fn()}
        onRemoveDictationModel={vi.fn()}
      />,
    );

    const backdrop = container.querySelector(".ds-modal-backdrop");
    expect(backdrop).toBeTruthy();
    if (!backdrop) {
      throw new Error("Expected settings modal backdrop");
    }

    await act(async () => {
      fireEvent.click(backdrop);
    });
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("records active chat shortcuts without stealing plain Tab or allowing duplicates", async () => {
    const update = vi.fn().mockResolvedValue(undefined);
    const { unmount } = render(
      <SettingsView
        workspaceGroups={[]}
        groupedWorkspaces={[]}
        ungroupedLabel="Ungrouped"
        onClose={vi.fn()}
        onMoveWorkspace={vi.fn()}
        onDeleteWorkspace={vi.fn()}
        onCreateWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onRenameWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onMoveWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onDeleteWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onAssignWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        reduceTransparency={false}
        onToggleTransparency={vi.fn()}
        appSettings={baseSettings}
        openAppIconById={{}}
        onUpdateAppSettings={update}
        onRunDoctor={vi.fn().mockResolvedValue(createDoctorResult())}
        onUpdateWorkspaceSettings={vi.fn().mockResolvedValue(undefined)}
        scaleShortcutTitle="Scale shortcut"
        scaleShortcutText="Use Command +/-"
        onTestNotificationSound={vi.fn()}
        onTestSystemNotification={vi.fn()}
        dictationModelStatus={null}
        onDownloadDictationModel={vi.fn()}
        onCancelDictationDownload={vi.fn()}
        onRemoveDictationModel={vi.fn()}
        initialSection="shortcuts"
      />,
    );

    const field = await screen.findByLabelText("Open active chats menu");
    expect(fireEvent.keyDown(field, { key: "Tab" })).toBe(true);
    fireEvent.keyDown(field, { key: "Tab", ctrlKey: true });
    expect(screen.getByRole("alert").textContent).toContain("already assigned");
    expect(update).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "j", ctrlKey: true });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ activeChatMenuShortcut: "ctrl+j" }));
    fireEvent.keyDown(field, { key: "Backspace" });
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ activeChatMenuShortcut: null }));
    fireEvent.keyDown(screen.getByLabelText("Next active chat"), { key: "Tab", ctrlKey: true });
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ activeChatNextShortcut: "ctrl+tab" }));
    unmount();
  });

  it("filters shortcuts by search query", async () => {
    render(
      <SettingsView
        workspaceGroups={[]}
        groupedWorkspaces={[]}
        ungroupedLabel="Ungrouped"
        onClose={vi.fn()}
        onMoveWorkspace={vi.fn()}
        onDeleteWorkspace={vi.fn()}
        onCreateWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onRenameWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onMoveWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onDeleteWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        onAssignWorkspaceGroup={vi.fn().mockResolvedValue(null)}
        reduceTransparency={false}
        onToggleTransparency={vi.fn()}
        appSettings={baseSettings}
        openAppIconById={{}}
        onUpdateAppSettings={vi.fn().mockResolvedValue(undefined)}
        onRunDoctor={vi.fn().mockResolvedValue(createDoctorResult())}
        onUpdateWorkspaceSettings={vi.fn().mockResolvedValue(undefined)}
        scaleShortcutTitle="Scale shortcut"
        scaleShortcutText="Use Command +/-"
        onTestNotificationSound={vi.fn()}
        onTestSystemNotification={vi.fn()}
        dictationModelStatus={null}
        onDownloadDictationModel={vi.fn()}
        onCancelDictationDownload={vi.fn()}
        onRemoveDictationModel={vi.fn()}
        initialSection="shortcuts"
      />,
    );

    const searchInput = screen.getByLabelText("Search shortcuts");
    expect(screen.getByText("Toggle terminal panel")).toBeTruthy();
    expect(screen.getByText("Cycle model")).toBeTruthy();

    await act(async () => {
      fireEvent.change(searchInput, { target: { value: "navigation" } });
    });
    await waitFor(() => {
      expect(screen.getByText("Next workspace")).toBeTruthy();
      expect(screen.queryByText("Toggle terminal panel")).toBeNull();
    });

    await act(async () => {
      fireEvent.change(searchInput, { target: { value: "sidebars" } });
    });
    await waitFor(() => {
      expect(screen.getByText("Toggle projects sidebar")).toBeTruthy();
      expect(screen.queryByText("Next workspace")).toBeNull();
    });

    await act(async () => {
      fireEvent.change(searchInput, { target: { value: "new shortcut while focused" } });
    });
    await waitFor(() => {
      expect(screen.getByText("Cycle model")).toBeTruthy();
      expect(screen.queryByText("Toggle terminal panel")).toBeNull();
    });

    await act(async () => {
      fireEvent.change(searchInput, { target: { value: "no-such-shortcut" } });
    });
    await waitFor(() => {
      expect(screen.getByText('No shortcuts match "no-such-shortcut".')).toBeTruthy();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    });
    await waitFor(() => {
      expect(screen.getByText("Toggle terminal panel")).toBeTruthy();
      expect(screen.queryByText('No shortcuts match "no-such-shortcut".')).toBeNull();
    });
  });
});
