import { describe, expect, it, vi } from "vitest";
import { handleAppActivate, type ActivateTargets } from "./activate.js";

function makeTargets(opts?: {
  agentsVisible?: boolean;
  agentsMinimized?: boolean;
  writingVisible?: boolean;
  writingMinimized?: boolean;
  popoutVisible?: boolean;
  sidebarFocused?: boolean;
}) {
  const showAgents = vi.fn();
  const focusWriting = vi.fn();
  const targets: ActivateTargets = {
    agents: {
      isVisible: () => opts?.agentsVisible ?? false,
      isMinimized: () => opts?.agentsMinimized ?? false,
      show: showAgents,
    },
    writing: {
      isVisible: () => opts?.writingVisible ?? false,
      isMinimized: () => opts?.writingMinimized ?? false,
      focus: focusWriting,
    },
    popouts: {
      hasVisible: () => opts?.popoutVisible ?? false,
    },
    sidebar: {
      hasKeyboard: () => opts?.sidebarFocused ?? false,
    },
  };
  return { targets, showAgents, focusWriting };
}

describe("handleAppActivate", () => {
  it("opens Agents when no companion window is visible (even though the sidebar strip is visible)", () => {
    const { targets, showAgents, focusWriting } = makeTargets();
    handleAppActivate(targets);
    expect(showAgents).toHaveBeenCalledTimes(1);
    expect(focusWriting).not.toHaveBeenCalled();
  });

  it("opens/restores Agents when Agents is minimized and no other companion window is shown", () => {
    const { targets, showAgents } = makeTargets({ agentsVisible: true, agentsMinimized: true });
    handleAppActivate(targets);
    expect(showAgents).toHaveBeenCalledTimes(1);
  });

  it("raises and focuses Agents when Agents is the only visible companion window", () => {
    const { targets, showAgents, focusWriting } = makeTargets({ agentsVisible: true, sidebarFocused: true });
    handleAppActivate(targets);
    expect(showAgents).toHaveBeenCalledTimes(1);
    expect(focusWriting).not.toHaveBeenCalled();
  });

  it("focuses Writing instead of opening Agents when only Writing is visible", () => {
    const { targets, showAgents, focusWriting } = makeTargets({ writingVisible: true });
    handleAppActivate(targets);
    expect(focusWriting).toHaveBeenCalledTimes(1);
    expect(showAgents).not.toHaveBeenCalled();
  });

  it("preserves z-order when both Agents and Writing are visible and sidebar is not focused", () => {
    const { targets, showAgents, focusWriting } = makeTargets({
      agentsVisible: true,
      writingVisible: true,
      sidebarFocused: false,
    });
    handleAppActivate(targets);
    expect(showAgents).not.toHaveBeenCalled();
    expect(focusWriting).not.toHaveBeenCalled();
  });

  it("moves focus off the sidebar to Agents when both Agents and Writing are visible and sidebar is focused", () => {
    const { targets, showAgents, focusWriting } = makeTargets({
      agentsVisible: true,
      writingVisible: true,
      sidebarFocused: true,
    });
    handleAppActivate(targets);
    expect(showAgents).toHaveBeenCalledTimes(1);
    expect(focusWriting).not.toHaveBeenCalled();
  });

  it("leaves a visible pop-out window alone when it is the only companion window", () => {
    const { targets, showAgents, focusWriting } = makeTargets({ popoutVisible: true });
    handleAppActivate(targets);
    expect(showAgents).not.toHaveBeenCalled();
    expect(focusWriting).not.toHaveBeenCalled();
  });
});
