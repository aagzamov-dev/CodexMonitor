// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRef } from "react";
import { MachinePrefix } from "../hooks/machineSession";
import { Sidebar } from "./Sidebar";

afterEach(() => {
  if (vi.isFakeTimers()) {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  }
  cleanup();
});

const baseProps = {
  workspaces: [],
  groupedWorkspaces: [],
  hasWorkspaceGroups: false,
  deletingWorktreeIds: new Set<string>(),
  threadsByWorkspace: {},
  threadParentById: {},
  threadStatusById: {},
  threadListLoadingByWorkspace: {},
  threadListPagingByWorkspace: {},
  threadListCursorByWorkspace: {},
  pinnedThreadsVersion: 0,
  threadListSortKey: "updated_at" as const,
  onSetThreadListSortKey: vi.fn(),
  threadListOrganizeMode: "by_project" as const,
  onSetThreadListOrganizeMode: vi.fn(),
  onRefreshAllThreads: vi.fn(),
  activeWorkspaceId: null,
  activeThreadId: null,
  accountRateLimits: null,
  usageShowRemaining: false,
  accountInfo: null,
  onSwitchAccount: vi.fn(),
  onCancelSwitchAccount: vi.fn(),
  accountSwitching: false,
  onOpenSettings: vi.fn(),
  onOpenDebug: vi.fn(),
  showDebugButton: false,
  onAddWorkspace: vi.fn(),
  onSelectHome: vi.fn(),
  onSelectWorkspace: vi.fn(),
  onConnectWorkspace: vi.fn(),
  onAddAgent: vi.fn(),
  onAddWorktreeAgent: vi.fn(),
  onAddCloneAgent: vi.fn(),
  onToggleWorkspaceCollapse: vi.fn(),
  onSelectThread: vi.fn(),
  onDeleteThread: vi.fn(),
  onSyncThread: vi.fn(),
  pinThread: vi.fn(() => false),
  unpinThread: vi.fn(),
  isThreadPinned: vi.fn(() => false),
  getPinTimestamp: vi.fn(() => null),
  onRenameThread: vi.fn(),
  onDeleteWorkspace: vi.fn(),
  onDeleteWorktree: vi.fn(),
  onLoadOlderThreads: vi.fn(),
  onReloadWorkspaceThreads: vi.fn(),
  workspaceDropTargetRef: createRef<HTMLElement>(),
  isWorkspaceDropActive: false,
  workspaceDropText: "Drop Project Here",
  onWorkspaceDragOver: vi.fn(),
  onWorkspaceDragEnter: vi.fn(),
  onWorkspaceDragLeave: vi.fn(),
  onWorkspaceDrop: vi.fn(),
};

describe("Sidebar", () => {
  const project = {
    id: "root",
    name: "Project",
    path: "/tmp/project",
    connected: true,
    settings: { sidebarCollapsed: false },
  };

  it("shows read-only startup labels until live results replace them", () => {
    const live = {
      ...baseProps,
      workspaces: [project],
      groupedWorkspaces: [{ id: null, name: "Projects", workspaces: [project] }],
    };
    render(<Sidebar {...live} threadsByWorkspace={{
      root: [{ id: "recent", name: "Recent chat", updatedAt: 100 }],
    }} />).unmount();
    const view = render(<Sidebar {...baseProps} hasLoadedWorkspaces={false} />);
    expect(screen.getByText("Recent chat").closest("button")).toBeNull();
    expect(screen.queryByRole("button", { name: "Project" })).toBeNull();
    view.rerender(
      <MachinePrefix.Provider value="another-machine.">
        <Sidebar {...baseProps} hasLoadedWorkspaces={false} />
      </MachinePrefix.Provider>,
    );
    expect(screen.queryByText("Recent chat")).toBeNull();
    view.rerender(<Sidebar {...live} threadListLoadingByWorkspace={{ root: true }} />);
    expect(screen.getByText("Recent chat")).toBeTruthy();
    view.rerender(<Sidebar {...live} threadsByWorkspace={{ root: [] }} />);
    expect(screen.queryByText("Recent chat")).toBeNull();
    view.unmount();
    const reopened = render(<Sidebar {...baseProps} hasLoadedWorkspaces={false} />);
    expect(screen.queryByText("Recent chat")).toBeNull();
    reopened.rerender(<Sidebar {...baseProps} />);
    expect(screen.getByText("Add a workspace to start.")).toBeTruthy();
  });

  it("saves manual project order and appends new projects after reopening", () => {
    const second = { ...project, id: "second", name: "Second" };
    const third = { ...project, id: "third", name: "Third" };
    const sidebar = (workspaces: typeof project[]) => (
      <Sidebar {...baseProps} workspaces={workspaces}
        groupedWorkspaces={[{ id: "manual", name: "Projects", workspaces }]} />
    );
    const { unmount } = render(sidebar([project, second]));
    const names = () => Array.from(document.querySelectorAll(".workspace-name"), row => row.textContent);
    expect(names()).toEqual(["Project", "Second"]);
    const button = screen.getByRole("button", { name: "Second" });
    for (const modifiers of [{ ctrlKey: true }, { ctrlKey: true, shiftKey: true }, { metaKey: true }, { shiftKey: true }]) {
      expect(fireEvent.keyDown(button, { ...modifiers, altKey: true, key: "ArrowUp" })).toBe(true);
      expect(names()).toEqual(["Project", "Second"]);
    }
    fireEvent.keyDown(button, { altKey: true, key: "ArrowUp" });
    expect(names()).toEqual(["Second", "Project"]);
    unmount();
    const reopened = render(sidebar([third, project, second]));
    expect(names()).toEqual(["Second", "Project", "Third"]);
    reopened.rerender(
      <MachinePrefix.Provider value="remote.">{sidebar([project, second])}</MachinePrefix.Provider>,
    );
    expect(names()).toEqual(["Project", "Second"]);
    reopened.rerender(sidebar([third, project, second]));
    expect(names()).toEqual(["Second", "Project", "Third"]);
    localStorage.removeItem("codexmonitor.projectOrder");
  });

  it("keeps small pointer moves clickable and suppresses selection after dragging", () => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    const second = { ...project, id: "second", name: "Second" };
    const workspaces = [project, second];
    const onSelectWorkspace = vi.fn();
    try {
      render(<Sidebar {...baseProps} workspaces={workspaces} onSelectWorkspace={onSelectWorkspace}
        groupedWorkspaces={[{ id: "drag", name: "Projects", workspaces }]} />);
      const button = screen.getByRole("button", { name: "Project" });
      Object.defineProperty(button, "setPointerCapture", { value: vi.fn() });
      document.querySelectorAll(".workspace-row").forEach((row, index) => {
        vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, index * 40, 180, 40));
      });
      fireEvent.pointerDown(button, { clientY: 10 });
      fireEvent.pointerMove(button, { clientY: 12 });
      fireEvent.pointerUp(button, { clientY: 12 });
      fireEvent.click(button, { detail: 1 });
      expect(onSelectWorkspace).toHaveBeenCalledTimes(1);
      fireEvent.pointerDown(button, { clientY: 10 });
      fireEvent.pointerMove(button, { clientY: 75 });
      expect(document.querySelector('[data-insertion="after"]')).toBeTruthy();
      fireEvent.keyDown(window, { key: "Escape" });
      fireEvent.pointerUp(button, { clientY: 75 });
      fireEvent.click(button, { detail: 1 });
      expect(document.querySelector("[data-insertion]")).toBeNull();
      expect(onSelectWorkspace).toHaveBeenCalledTimes(1);
      expect(document.querySelector(".workspace-name")?.textContent).toBe("Project");
      fireEvent.pointerDown(button, { clientY: 10 });
      fireEvent.pointerMove(button, { clientY: 75 });
      fireEvent.pointerUp(button, { clientY: 75 });
      fireEvent.click(button, { detail: 1 });
      expect(onSelectWorkspace).toHaveBeenCalledTimes(1);
      expect(document.querySelector(".workspace-name")?.textContent).toBe("Second");
      fireEvent.click(screen.getByRole("button", { name: "Organize and sort threads" }));
      fireEvent.click(screen.getByText("Reset project order"));
      expect(document.querySelector(".workspace-name")?.textContent).toBe("Project");
    } finally {
      vi.unstubAllGlobals();
      localStorage.removeItem("codexmonitor.projectOrder");
    }
  });

  const remoteMachines = [{ id: "studio", name: "Studio", host: "studio.local:4732" }];

  it.each(["local-project", "paired-project:studio"])(
    "expands and collapses a project even with an older active chat (%s)",
    (workspaceId) => {
      const workspace = { ...project, id: workspaceId };
      const threads = Array.from({ length: 5 }, (_, index) => ({
        id: `thread-${index}`,
        name: `Project chat ${index + 1}`,
        updatedAt: 1000 - index,
      }));
      const onLoadOlderThreads = vi.fn();
      render(
        <Sidebar
          {...baseProps}
          workspaces={[workspace]}
          groupedWorkspaces={[{ id: null, name: "Workspaces", workspaces: [workspace] }]}
          threadsByWorkspace={{ [workspaceId]: threads }}
          activeWorkspaceId={workspaceId}
          activeThreadId="thread-4"
          threadListCursorByWorkspace={{ [workspaceId]: "older" }}
          onLoadOlderThreads={onLoadOlderThreads}
        />,
      );

      expect(screen.queryByText("Project chat 5")).toBeNull();
      const more = screen.getByRole("button", { name: "More...", expanded: false });
      fireEvent.click(more);
      expect(screen.getByText("Project chat 5").closest(".thread-row")?.classList.contains("active")).toBe(true);
      expect(onLoadOlderThreads).not.toHaveBeenCalled();
      const less = screen.getByRole("button", { name: "Show less", expanded: true });
      expect(less).toBe(more);
      const scrollIntoView = vi.fn();
      Object.defineProperty(less, "scrollIntoView", { value: scrollIntoView });
      fireEvent.click(less);
      expect(screen.queryByText("Project chat 5")).toBeNull();
      expect(screen.getByRole("button", { name: "More...", expanded: false })).toBe(more);
      expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "nearest", inline: "nearest" });
    },
  );

  it("loads a project page when More has no extra loaded rows and honors collapse during the request", () => {
    const threads = Array.from({ length: 5 }, (_, index) => ({
      id: `thread-${index}`,
      name: `Project chat ${index + 1}`,
      updatedAt: 1000 - index,
    }));
    const onLoadOlderThreads = vi.fn();
    const props = {
      ...baseProps,
      workspaces: [project],
      groupedWorkspaces: [{ id: null, name: "Workspaces", workspaces: [project] }],
      threadsByWorkspace: { [project.id]: threads.slice(0, 3) },
      threadListCursorByWorkspace: { [project.id]: "older" },
      onLoadOlderThreads,
    };
    const { rerender } = render(<Sidebar {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "More...", expanded: false }));
    expect(onLoadOlderThreads).toHaveBeenCalledExactlyOnceWith(project.id);
    rerender(<Sidebar {...props} threadListPagingByWorkspace={{ [project.id]: true }} />);
    fireEvent.click(screen.getByRole("button", { name: "Show less", expanded: true }));
    fireEvent.click(screen.getByRole("button", { name: "More...", expanded: false }));
    expect(onLoadOlderThreads).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Show less", expanded: true }));

    rerender(<Sidebar {...props} threadsByWorkspace={{ [project.id]: threads }} threadListCursorByWorkspace={{}} />);
    expect(screen.queryByText("Project chat 5")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More...", expanded: false }));
    expect(screen.getByText("Project chat 5")).toBeTruthy();
    expect(onLoadOlderThreads).toHaveBeenCalledTimes(1);
  });

  it("previews three non-project chat roots while keeping older conversations searchable", async () => {
    const workspace = {
      ...project,
      id: "paired:chat-folder",
      path: "/home/me/Documents/Codex/2026-12-29/chat",
    };
    const threads = Array.from({ length: 5 }, (_, index) => ({
      id: `thread-${index}`,
      name: `Non-project chat ${index + 1}`,
      updatedAt: 1000 - index,
    }));
    const onLoadOlderThreads = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        workspaces={[workspace]}
        groupedWorkspaces={[{ id: null, name: "Workspaces", workspaces: [workspace] }]}
        threadsByWorkspace={{
          [workspace.id]: [...threads, { id: "child", name: "Preview child", updatedAt: 900 }],
        }}
        threadParentById={{ child: "thread-2" }}
        onLoadOlderThreads={onLoadOlderThreads}
      />,
    );

    expect(screen.getByText("Preview child")).toBeTruthy();
    expect(screen.queryByText("Non-project chat 4")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More...", expanded: false }));
    expect(screen.getByText("Non-project chat 4")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show less", expanded: true }));
    expect(screen.getByText("Preview child")).toBeTruthy();
    expect(screen.queryByText("Non-project chat 4")).toBeNull();
    expect(onLoadOlderThreads).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Toggle search" }));
    fireEvent.change(screen.getByLabelText("Search conversations"), {
      target: { value: "Non-project chat 4" },
    });
    expect(await screen.findByText("Non-project chat 4")).toBeTruthy();
    expect(screen.queryByText("Preview child")).toBeNull();
    expect(screen.queryByRole("button", { name: "More..." })).toBeNull();
  });

  it("keeps the machine and icon-only chat action together", () => {
    render(
      <Sidebar {...baseProps} workspaces={[project]} activeWorkspaceId={project.id}
        machineSelector={{ activeMachineId: null, remoteMachines, onSwitchMachine: vi.fn(), onManageConnections: vi.fn() }} />
    );
    const button = screen.getByRole("button", { name: "New chat" });
    expect(button.textContent).toBe("");
    expect(button.closest(".project-navigation")?.contains(
      screen.getByRole("button", { name: /Switch machine/ }),
    )).toBe(true);
  });

  it("lists the current machine above Projects and switches to the selected remote", async () => {
    const onSwitchMachine = vi.fn(async () => {});
    const onManageConnections = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        machineSelector={{ activeMachineId: null, remoteMachines, onSwitchMachine, onManageConnections }}
      />,
    );
    const trigger = screen.getByRole("button", { name: /Switch machine, current: This/ });
    expect(trigger.compareDocumentPosition(screen.getByRole("button", { name: "Open home" })))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.click(trigger);
    const menu = screen.getByRole("menu", { name: "Machines" });
    const local = within(menu).getByRole("menuitemradio", { name: /This/, checked: true });
    expect(document.activeElement).toBe(local);
    fireEvent.keyDown(local, { key: "ArrowDown" });
    const remote = within(menu).getByRole("menuitemradio", { name: /Studio/, checked: false });
    expect(document.activeElement).toBe(remote);
    fireEvent.click(remote);
    expect(onSwitchMachine).toHaveBeenCalledWith("studio");
    expect(screen.queryByRole("menu", { name: "Machines" })).toBeNull();
    await waitFor(() => expect(trigger.getAttribute("aria-busy")).toBe("false"));
  });

  it("opens connection settings and retains the current remote when switching fails", async () => {
    const onSwitchMachine = vi.fn(async () => {
      throw new Error("Connection refused");
    });
    const onManageConnections = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        machineSelector={{ activeMachineId: "studio", remoteMachines, onSwitchMachine, onManageConnections }}
      />,
    );
    const trigger = screen.getByRole("button", { name: "Switch machine, current: Studio" });
    fireEvent.click(trigger);
    expect(screen.getByRole("menuitemradio", { name: /Studio/, checked: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Manage connections" }));
    expect(onManageConnections).toHaveBeenCalledOnce();

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("menuitemradio", { name: /This/, checked: false }));
    expect(onSwitchMachine).toHaveBeenCalledWith(null);
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("Connection refused");
    });
    expect(screen.getByRole("button", { name: "Switch machine, current: Studio" })).toBe(trigger);
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps project and worktree selection separate from expanding and starting chats", () => {
    const tree = {
      ...project,
      id: "branch",
      name: "Feature",
      path: "/tmp/feature",
      kind: "worktree" as const,
      parentId: project.id,
      worktree: { branch: "feature/test" },
    };
    const onAddAgent = vi.fn();
    const onSelectWorkspace = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        workspaces={[project, tree]}
        groupedWorkspaces={[{ id: null, name: "Projects", workspaces: [project] }]}
        activeWorkspaceId={tree.id}
        onSelectWorkspace={onSelectWorkspace}
        onAddAgent={onAddAgent}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(onAddAgent).toHaveBeenCalledWith(tree);
    fireEvent.click(screen.getAllByRole("button", { name: "Hide agents" })[0]);
    expect(onSelectWorkspace).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Feature · feature/test", current: "page" }));
    expect(onSelectWorkspace).toHaveBeenCalledWith(tree.id);
    fireEvent.click(screen.getByRole("button", { name: "Project" }));
    expect(onSelectWorkspace).toHaveBeenLastCalledWith(project.id);
  });

  it("lets the user choose a project for a new chat from home", () => {
    const second = { ...project, id: "two", name: "Second", path: "/tmp/second" };
    const onAddAgent = vi.fn();
    render(<Sidebar {...baseProps} workspaces={[project, second]} onAddAgent={onAddAgent} />);
    fireEvent.change(screen.getByLabelText("New chat in project"), { target: { value: second.id } });
    expect(onAddAgent).toHaveBeenCalledWith(second);
  });

  it("toggles the search bar from the header icon", () => {
    render(<Sidebar {...baseProps} />);

    const toggleButton = screen.getByRole("button", { name: "Toggle search" });
    expect(screen.queryByLabelText("Search conversations")).toBeNull();

    fireEvent.click(toggleButton);
    const input = screen.getByLabelText("Search conversations") as HTMLInputElement;
    expect(input).toBeTruthy();

    fireEvent.change(input, { target: { value: "alpha" } });
    expect(input.value).toBe("alpha");

    fireEvent.click(toggleButton);
    expect(screen.queryByLabelText("Search conversations")).toBeNull();

    fireEvent.click(toggleButton);
    const reopened = screen.getByLabelText("Search conversations") as HTMLInputElement;
    expect(reopened.value).toBe("");
  });

  it("opens thread sort menu from the header filter button", () => {
    const onSetThreadListSortKey = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        threadListSortKey="updated_at"
        onSetThreadListSortKey={onSetThreadListSortKey}
      />,
    );

    const button = screen.getByRole("button", { name: "Organize and sort threads" });
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(button);
    const option = screen.getByRole("menuitemradio", { name: "Created" });
    fireEvent.click(option);

    expect(onSetThreadListSortKey).toHaveBeenCalledWith("created_at");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("changes organize mode from the header filter menu", () => {
    const onSetThreadListOrganizeMode = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        threadListOrganizeMode="by_project"
        onSetThreadListOrganizeMode={onSetThreadListOrganizeMode}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Organize and sort threads" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Thread list" }));

    expect(onSetThreadListOrganizeMode).toHaveBeenCalledWith("threads_only");
  });

  it("renders available credits in the footer when present", () => {
    render(
      <Sidebar
        {...baseProps}
        accountRateLimits={{
          primary: {
            usedPercent: 62,
            windowDurationMins: 300,
            resetsAt: Math.round(Date.now() / 1000) + 3600,
          },
          secondary: null,
          credits: {
            hasCredits: true,
            unlimited: false,
            balance: "120",
          },
          planType: "pro",
        }}
      />,
    );

    const remaining = screen.getByRole("button", { name: /38% left/ });
    expect(remaining.textContent).toBe("38%");
    expect(remaining.querySelector("svg")).toBeNull();
    fireEvent.mouseEnter(remaining);
    expect(screen.getByText(/Resets .*:/)).toBeTruthy();
    const creditsLabel = screen.getByText(/^Available credits:/);
    expect(creditsLabel.textContent ?? "").toContain("120");
  });

  it("lists saved local accounts and offers Add account from home", () => {
    const change = vi.fn();
    const refreshProfiles = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        monitorAccountMenu={{
          accounts: [{ id: "official", label: "Official" }, { id: "work", label: "Work" }],
          activeId: "official",
          busy: false,
          switching: false,
          refreshProfiles,
          change,
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    expect(refreshProfiles).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: /Official/ }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Work" }));
    expect(change).toHaveBeenCalledWith("work");
    expect(screen.queryByRole("dialog", { name: "Account" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    expect(screen.queryByRole("button", { name: "Open Official in new window" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open Work in new window" }));
    expect(change).toHaveBeenCalledWith("work", true);
    expect(screen.queryByRole("dialog", { name: "Account" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    expect(screen.getByText(/Projects and chat history are shared/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add account" }));
    expect(change).toHaveBeenCalledWith();
    expect(baseProps.onSwitchAccount).not.toHaveBeenCalled();
  });

  it("opens the account menu from the bottom rail", () => {
    render(
      <Sidebar
        {...baseProps}
        activeWorkspaceId="ws-1"
        accountInfo={{
          email: "dimillian@example.com",
          type: "chatgpt",
          planType: "pro",
          requiresOpenaiAuth: false,
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Account" }));

    expect(screen.getByText("dimillian@example.com")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Switch account" })).toBeTruthy();
  });

  it("renders threads-only mode as a global chronological list", () => {
    const older = Date.now() - 10_000;
    const newer = Date.now();
    const { container } = render(
      <Sidebar
        {...baseProps}
        threadListOrganizeMode="threads_only"
        workspaces={[
          {
            id: "ws-1",
            name: "Alpha Project",
            path: "/tmp/alpha",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
          {
            id: "ws-2",
            name: "Beta Project",
            path: "/tmp/beta",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
        ]}
        groupedWorkspaces={[
          {
            id: null,
            name: "Workspaces",
            workspaces: [
              {
                id: "ws-1",
                name: "Alpha Project",
                path: "/tmp/alpha",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
              {
                id: "ws-2",
                name: "Beta Project",
                path: "/tmp/beta",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
            ],
          },
        ]}
        threadsByWorkspace={{
          "ws-1": [{ id: "thread-1", name: "Older thread", updatedAt: older }],
          "ws-2": [{ id: "thread-2", name: "Newer thread", updatedAt: newer }],
        }}
      />,
    );

    const renderedNames = Array.from(container.querySelectorAll(".thread-row .thread-name")).map(
      (node) => node.textContent?.trim(),
    );
    expect(screen.getByText("Recent conversations")).toBeTruthy();
    expect(renderedNames[0]).toBe("Newer thread");
    expect(renderedNames[1]).toBe("Older thread");
    expect(screen.getByText("Alpha Project")).toBeTruthy();
    expect(screen.getByText("Beta Project")).toBeTruthy();
  });

  it("keeps a project visible when its thread matches the search query", async () => {
    render(
      <Sidebar
        {...baseProps}
        workspaces={[
          {
            id: "ws-1",
            name: "Alpha Project",
            path: "/tmp/alpha",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
          {
            id: "ws-2",
            name: "Beta Project",
            path: "/tmp/beta",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
        ]}
        groupedWorkspaces={[
          {
            id: null,
            name: "Workspaces",
            workspaces: [
              {
                id: "ws-1",
                name: "Alpha Project",
                path: "/tmp/alpha",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
              {
                id: "ws-2",
                name: "Beta Project",
                path: "/tmp/beta",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
            ],
          },
        ]}
        threadsByWorkspace={{
          "ws-1": [{ id: "thread-1", name: "Fix workspace restore", updatedAt: 1000 }],
          "ws-2": [{ id: "thread-2", name: "Unrelated thread", updatedAt: 900 }],
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle search" }));
    fireEvent.change(screen.getByLabelText("Search conversations"), {
      target: { value: "restore" },
    });

    await waitFor(() => {
      expect(screen.getByText("Alpha Project")).toBeTruthy();
      expect(screen.getByText("Fix workspace restore")).toBeTruthy();
      expect(screen.queryByText("Beta Project")).toBeNull();
      expect(screen.queryByText("Unrelated thread")).toBeNull();
    });
  });

  it("searches across loaded root threads before collapsed truncation", async () => {
    render(
      <Sidebar
        {...baseProps}
        workspaces={[
          {
            id: "ws-1",
            name: "Alpha Project",
            path: "/tmp/alpha",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
        ]}
        groupedWorkspaces={[
          {
            id: null,
            name: "Workspaces",
            workspaces: [
              {
                id: "ws-1",
                name: "Alpha Project",
                path: "/tmp/alpha",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
            ],
          },
        ]}
        threadsByWorkspace={{
          "ws-1": [
            { id: "thread-1", name: "Alpha thread", updatedAt: 1000 },
            { id: "thread-2", name: "Beta thread", updatedAt: 900 },
            { id: "thread-3", name: "Gamma thread", updatedAt: 800 },
            { id: "thread-4", name: "Delta thread", updatedAt: 700 },
          ],
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle search" }));
    fireEvent.change(screen.getByLabelText("Search conversations"), {
      target: { value: "delta" },
    });

    await waitFor(() => {
      expect(screen.getByText("Alpha Project")).toBeTruthy();
      expect(screen.getByText("Delta thread")).toBeTruthy();
      expect(screen.queryByText("Alpha thread")).toBeNull();
      expect(screen.queryByText("More...")).toBeNull();
    });
  });

  it("keeps a project visible during search when only older pages may contain matches", async () => {
    render(
      <Sidebar
        {...baseProps}
        workspaces={[
          {
            id: "ws-1",
            name: "Alpha Project",
            path: "/tmp/alpha",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
        ]}
        groupedWorkspaces={[
          {
            id: null,
            name: "Workspaces",
            workspaces: [
              {
                id: "ws-1",
                name: "Alpha Project",
                path: "/tmp/alpha",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
            ],
          },
        ]}
        threadsByWorkspace={{
          "ws-1": [{ id: "thread-1", name: "Current page thread", updatedAt: 1000 }],
        }}
        threadListCursorByWorkspace={{ "ws-1": "cursor-1" }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle search" }));
    fireEvent.change(screen.getByLabelText("Search conversations"), {
      target: { value: "historical" },
    });

    await waitFor(() => {
      expect(screen.getByText("Alpha Project")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Search older..." })).toBeTruthy();
      expect(screen.queryByText("Current page thread")).toBeNull();
    });
  });

  it("keeps the parent project visible when only a worktree thread matches search", async () => {
    render(
      <Sidebar
        {...baseProps}
        workspaces={[
          {
            id: "ws-root",
            name: "Main Project",
            path: "/tmp/main",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
          {
            id: "ws-worktree",
            name: "Feature Worktree",
            path: "/tmp/main-feature",
            connected: true,
            kind: "worktree",
            parentId: "ws-root",
            settings: { sidebarCollapsed: false },
          },
        ]}
        groupedWorkspaces={[
          {
            id: null,
            name: "Workspaces",
            workspaces: [
              {
                id: "ws-root",
                name: "Main Project",
                path: "/tmp/main",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
            ],
          },
        ]}
        threadsByWorkspace={{
          "ws-worktree": [
            { id: "thread-worktree", name: "Feature thread routing fix", updatedAt: 1000 },
          ],
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle search" }));
    fireEvent.change(screen.getByLabelText("Search conversations"), {
      target: { value: "routing fix" },
    });

    await waitFor(() => {
      expect(screen.getByText("Main Project")).toBeTruthy();
      expect(screen.getByText("Worktrees")).toBeTruthy();
      expect(screen.getByText("Feature Worktree")).toBeTruthy();
      expect(screen.getByText("Feature thread routing fix")).toBeTruthy();
    });
  });

  it("keeps clone agents visible when their thread matches search", async () => {
    render(
      <Sidebar
        {...baseProps}
        workspaces={[
          {
            id: "ws-root",
            name: "Main Project",
            path: "/tmp/main",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
          {
            id: "ws-clone",
            name: "Clone Agent",
            path: "/tmp/main-clone",
            connected: true,
            settings: {
              sidebarCollapsed: false,
              cloneSourceWorkspaceId: "ws-root",
            },
          },
        ]}
        groupedWorkspaces={[
          {
            id: null,
            name: "Workspaces",
            workspaces: [
              {
                id: "ws-root",
                name: "Main Project",
                path: "/tmp/main",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
              {
                id: "ws-clone",
                name: "Clone Agent",
                path: "/tmp/main-clone",
                connected: true,
                settings: {
                  sidebarCollapsed: false,
                  cloneSourceWorkspaceId: "ws-root",
                },
              },
            ],
          },
        ]}
        threadsByWorkspace={{
          "ws-clone": [
            { id: "thread-clone", name: "Investigate clone search bug", updatedAt: 1000 },
          ],
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Toggle search" }));
    fireEvent.change(screen.getByLabelText("Search conversations"), {
      target: { value: "clone search bug" },
    });

    await waitFor(() => {
      expect(screen.getByText("Main Project")).toBeTruthy();
      expect(screen.getByText("Clone agents")).toBeTruthy();
      expect(screen.getByText("Clone Agent")).toBeTruthy();
      expect(screen.getByText("Investigate clone search bug")).toBeTruthy();
    });
  });

  it("creates a new thread from the all-threads project picker", () => {
    const onAddAgent = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        threadListOrganizeMode="threads_only"
        onAddAgent={onAddAgent}
        workspaces={[
          {
            id: "ws-1",
            name: "Alpha Project",
            path: "/tmp/alpha",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
          {
            id: "ws-2",
            name: "Beta Project",
            path: "/tmp/beta",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
        ]}
        groupedWorkspaces={[
          {
            id: null,
            name: "Workspaces",
            workspaces: [
              {
                id: "ws-1",
                name: "Alpha Project",
                path: "/tmp/alpha",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
              {
                id: "ws-2",
                name: "Beta Project",
                path: "/tmp/beta",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
            ],
          },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "New thread in project" }));
    fireEvent.click(screen.getByRole("button", { name: "Alpha Project" }));

    expect(onAddAgent).toHaveBeenCalledTimes(1);
    expect(onAddAgent).toHaveBeenCalledWith(expect.objectContaining({ id: "ws-1" }));
  });

  it("refreshes all workspace threads from the header button", () => {
    const onRefreshAllThreads = vi.fn();
    render(
      <Sidebar
        {...baseProps}
        workspaces={[
          {
            id: "ws-1",
            name: "Workspace",
            path: "/tmp/workspace",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
        ]}
        groupedWorkspaces={[
          {
            id: null,
            name: "Workspaces",
            workspaces: [
              {
                id: "ws-1",
                name: "Workspace",
                path: "/tmp/workspace",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
            ],
          },
        ]}
        onRefreshAllThreads={onRefreshAllThreads}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Refresh all workspace threads" }));
    expect(onRefreshAllThreads).toHaveBeenCalledTimes(1);
  });

  it("spins the refresh icon while workspace threads are refreshing", () => {
    render(
      <Sidebar
        {...baseProps}
        workspaces={[
          {
            id: "ws-1",
            name: "Workspace",
            path: "/tmp/workspace",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
        ]}
        groupedWorkspaces={[
          {
            id: null,
            name: "Workspaces",
            workspaces: [
              {
                id: "ws-1",
                name: "Workspace",
                path: "/tmp/workspace",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
            ],
          },
        ]}
        threadListLoadingByWorkspace={{ "ws-1": true }}
      />,
    );

    const refreshButton = screen.getByRole("button", { name: "Refresh all workspace threads" });
    expect(refreshButton.getAttribute("aria-busy")).toBe("true");
    const icon = refreshButton.querySelector("svg");
    expect(icon?.getAttribute("class") ?? "").toContain("spinning");
  });

  it("shows a top New chat draft row and selects workspace when clicked", () => {
    const onSelectWorkspace = vi.fn();
    const props = {
      ...baseProps,
      workspaces: [
        {
          id: "ws-1",
          name: "Workspace",
          path: "/tmp/workspace",
          connected: true,
          settings: { sidebarCollapsed: false },
        },
      ],
      groupedWorkspaces: [
        {
          id: null,
          name: "Workspaces",
          workspaces: [
            {
              id: "ws-1",
              name: "Workspace",
              path: "/tmp/workspace",
              connected: true,
              settings: { sidebarCollapsed: false },
            },
          ],
        },
      ],
      newAgentDraftWorkspaceId: "ws-1",
      activeWorkspaceId: "ws-1",
      activeThreadId: null,
      onSelectWorkspace,
    };

    render(<Sidebar {...props} />);

    const draftRow = screen.getByRole("button", { name: "New chat draft" });
    expect(draftRow).toBeTruthy();
    expect(draftRow.className).toContain("thread-row-draft");
    expect(draftRow.className).toContain("active");

    fireEvent.click(draftRow);
    expect(onSelectWorkspace).toHaveBeenCalledWith("ws-1");
  });

  it("renders clone agents nested under their source project", () => {
    const { container } = render(
      <Sidebar
        {...baseProps}
        workspaces={[
          {
            id: "ws-1",
            name: "Main Project",
            path: "/tmp/main",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
          {
            id: "ws-2",
            name: "Clone Agent",
            path: "/tmp/main-copy",
            connected: true,
            settings: {
              sidebarCollapsed: false,
              cloneSourceWorkspaceId: "ws-1",
            },
          },
        ]}
        groupedWorkspaces={[
          {
            id: null,
            name: "Workspaces",
            workspaces: [
              {
                id: "ws-1",
                name: "Main Project",
                path: "/tmp/main",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
              {
                id: "ws-2",
                name: "Clone Agent",
                path: "/tmp/main-copy",
                connected: true,
                settings: {
                  sidebarCollapsed: false,
                  cloneSourceWorkspaceId: "ws-1",
                },
              },
            ],
          },
        ]}
      />,
    );

    expect(screen.getByText("Clone agents")).toBeTruthy();
    expect(screen.getByText("Clone Agent")).toBeTruthy();
    expect(container.querySelectorAll(".workspace-row")).toHaveLength(1);
    expect(container.querySelectorAll(".worktree-row")).toHaveLength(1);
  });

  it("sorts by project activity using clone-thread activity for the source project", () => {
    const { container } = render(
      <Sidebar
        {...baseProps}
        threadListOrganizeMode="by_project_activity"
        workspaces={[
          {
            id: "ws-a",
            name: "Alpha Project",
            path: "/tmp/alpha",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
          {
            id: "ws-a-clone",
            name: "Alpha Clone",
            path: "/tmp/alpha-clone",
            connected: true,
            settings: {
              sidebarCollapsed: false,
              cloneSourceWorkspaceId: "ws-a",
            },
          },
          {
            id: "ws-b",
            name: "Beta Project",
            path: "/tmp/beta",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
        ]}
        groupedWorkspaces={[
          {
            id: null,
            name: "Workspaces",
            workspaces: [
              {
                id: "ws-a",
                name: "Alpha Project",
                path: "/tmp/alpha",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
              {
                id: "ws-a-clone",
                name: "Alpha Clone",
                path: "/tmp/alpha-clone",
                connected: true,
                settings: {
                  sidebarCollapsed: false,
                  cloneSourceWorkspaceId: "ws-a",
                },
              },
              {
                id: "ws-b",
                name: "Beta Project",
                path: "/tmp/beta",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
            ],
          },
        ]}
        threadsByWorkspace={{
          "ws-a": [{ id: "thread-a", name: "Alpha root", updatedAt: 100 }],
          "ws-a-clone": [
            { id: "thread-a-clone", name: "Alpha clone thread", updatedAt: 300 },
          ],
          "ws-b": [{ id: "thread-b", name: "Beta root", updatedAt: 200 }],
        }}
      />,
    );

    const workspaceNames = Array.from(
      container.querySelectorAll(".workspace-row .workspace-name"),
    ).map((node) => node.textContent?.trim());
    expect(workspaceNames[0]).toBe("Alpha Project");
    expect(workspaceNames[1]).toBe("Beta Project");
  });

  it("does not show a workspace activity indicator when a thread is processing", () => {
    render(
      <Sidebar
        {...baseProps}
        workspaces={[
          {
            id: "ws-1",
            name: "Workspace",
            path: "/tmp/workspace",
            connected: true,
            settings: { sidebarCollapsed: false },
          },
        ]}
        groupedWorkspaces={[
          {
            id: null,
            name: "Workspaces",
            workspaces: [
              {
                id: "ws-1",
                name: "Workspace",
                path: "/tmp/workspace",
                connected: true,
                settings: { sidebarCollapsed: false },
              },
            ],
          },
        ]}
        threadsByWorkspace={{
          "ws-1": [
            {
              id: "thread-1",
              name: "Thread 1",
              updated_at: new Date().toISOString(),
            } as never,
          ],
        }}
        threadStatusById={{
          "thread-1": { isProcessing: true, hasUnread: false, isReviewing: false },
        }}
      />,
    );

    const indicator = screen.queryByTitle("Streaming updates in progress");
    expect(indicator).toBeNull();
  });
});

it("groups dated Codex chat folders while preserving their workspace and real projects", () => {
  const workspaces = ["can", "i", "Lucid"].map((name, index) => ({
    id: "paired:" + name, name, connected: true, settings: { sidebarCollapsed: false },
    path: index === 2 ? "/home/me/Projects/Lucid" : "/home/me/Documents/Codex/2026-12-29/" + name,
  }));
  const select = vi.fn();
  render(<Sidebar {...baseProps} workspaces={workspaces} onSelectThread={select}
    groupedWorkspaces={[{ id: null, name: "Workspaces", workspaces }]}
    threadsByWorkspace={{
      "paired:can": [{ id: "a", name: "Wallpaper chat", updatedAt: 4 }],
      "paired:i": [{ id: "b", name: "Remote chat", updatedAt: 7 }],
    }} />);
  expect(screen.getAllByText("Non-Project Chats")).toHaveLength(1);
  expect(screen.queryByText("can")).toBeNull();
  expect(screen.queryByText("i")).toBeNull();
  expect(screen.getByText("Lucid")).toBeTruthy();
  fireEvent.click(screen.getByText("Wallpaper chat"));
  expect(select).toHaveBeenCalledWith("paired:can", "a");
});
