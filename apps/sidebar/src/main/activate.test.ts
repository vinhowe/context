import { describe, expect, it, vi } from "vitest";
import { handleAppActivate, type ActivateTargets } from "./activate.js";

function makeTargets(opts?: {
  contextVisible?: boolean;
  contextMinimized?: boolean;
  writingVisible?: boolean;
  writingMinimized?: boolean;
  popoutVisible?: boolean;
  sidebarFocused?: boolean;
}) {
  const showContext = vi.fn();
  const focusWriting = vi.fn();
  const targets: ActivateTargets = {
    context: {
      isVisible: () => opts?.contextVisible ?? false,
      isMinimized: () => opts?.contextMinimized ?? false,
      show: showContext,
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
  return { targets, showContext, focusWriting };
}

describe("handleAppActivate", () => {
  it("opens the primary Context window when no app window is visible (even though the sidebar strip is visible)", () => {
    const { targets, showContext, focusWriting } = makeTargets();
    handleAppActivate(targets);
    expect(showContext).toHaveBeenCalledTimes(1);
    expect(focusWriting).not.toHaveBeenCalled();
  });

  it("opens/restores the primary Context window when minimized and no other app window is shown", () => {
    const { targets, showContext } = makeTargets({ contextVisible: true, contextMinimized: true });
    handleAppActivate(targets);
    expect(showContext).toHaveBeenCalledTimes(1);
  });

  it("raises and focuses Context when Context is the only visible app window", () => {
    const { targets, showContext, focusWriting } = makeTargets({ contextVisible: true, sidebarFocused: true });
    handleAppActivate(targets);
    expect(showContext).toHaveBeenCalledTimes(1);
    expect(focusWriting).not.toHaveBeenCalled();
  });

  it("focuses Writing instead of opening Context when only Writing is visible", () => {
    const { targets, showContext, focusWriting } = makeTargets({ writingVisible: true });
    handleAppActivate(targets);
    expect(focusWriting).toHaveBeenCalledTimes(1);
    expect(showContext).not.toHaveBeenCalled();
  });

  it("preserves z-order when both Context and Writing are visible and sidebar is not focused", () => {
    const { targets, showContext, focusWriting } = makeTargets({
      contextVisible: true,
      writingVisible: true,
      sidebarFocused: false,
    });
    handleAppActivate(targets);
    expect(showContext).not.toHaveBeenCalled();
    expect(focusWriting).not.toHaveBeenCalled();
  });

  it("moves focus off the sidebar to Context when both Context and Writing are visible and sidebar is focused", () => {
    const { targets, showContext, focusWriting } = makeTargets({
      contextVisible: true,
      writingVisible: true,
      sidebarFocused: true,
    });
    handleAppActivate(targets);
    expect(showContext).toHaveBeenCalledTimes(1);
    expect(focusWriting).not.toHaveBeenCalled();
  });

  it("leaves a visible pop-out window alone when it is the only app window", () => {
    const { targets, showContext, focusWriting } = makeTargets({ popoutVisible: true });
    handleAppActivate(targets);
    expect(showContext).not.toHaveBeenCalled();
    expect(focusWriting).not.toHaveBeenCalled();
  });
});
