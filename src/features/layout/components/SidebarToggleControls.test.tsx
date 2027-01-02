// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useSidebarToggles } from "../hooks/useSidebarToggles";
import { TitlebarSidebarToggle } from "./SidebarToggleControls";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("keeps the same title bar button through consecutive toggles", () => {
  function Test() {
    const sidebar = useSidebarToggles({ isCompact: false });
    return (
      <TitlebarSidebarToggle
        isCompact={false}
        sidebarCollapsed={sidebar.sidebarCollapsed}
        rightPanelCollapsed={sidebar.rightPanelCollapsed}
        onCollapseSidebar={sidebar.collapseSidebar}
        onExpandSidebar={sidebar.expandSidebar}
        onCollapseRightPanel={sidebar.collapseRightPanel}
        onExpandRightPanel={sidebar.expandRightPanel}
      />
    );
  }

  localStorage.setItem("codexmonitor.sidebarCollapsed", "true");
  render(<Test />);
  const toggle = screen.getByRole("button", { name: "Show threads sidebar" });
  const statesBeforeToggle: Array<string | null> = [];
  const capture = () => statesBeforeToggle.push(toggle.getAttribute("aria-expanded"));
  window.addEventListener("codexmonitor:sidebar-will-toggle", capture);
  try {
    toggle.focus();
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Hide threads sidebar" })).toBe(toggle);
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute("data-tooltip")).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "Show threads sidebar" })).toBe(toggle);
    expect(statesBeforeToggle).toEqual(["false", "true"]);
    expect(localStorage.getItem("codexmonitor.sidebarCollapsed")).toBe("true");
    fireEvent.pointerLeave(toggle);
    expect(toggle.getAttribute("data-tooltip")).toBe("Show threads sidebar");
  } finally {
    window.removeEventListener("codexmonitor:sidebar-will-toggle", capture);
  }
});
