import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, vi } from "vitest";
import { buildAppMenuTemplate } from "./app-menu.js";

function flattenItems(items: readonly MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  const out: MenuItemConstructorOptions[] = [];
  for (const item of items) {
    out.push(item);
    if (Array.isArray(item.submenu)) out.push(...flattenItems(item.submenu));
  }
  return out;
}

describe("buildAppMenuTemplate", () => {
  it("never binds Electron's native close role anywhere in the menu", () => {
    for (const platform of ["darwin", "linux"] as const) {
      const items = flattenItems(
        buildAppMenuTemplate({ onCloseActive: vi.fn(), onReopenTab: vi.fn(), onCloseWindow: vi.fn(), platform }),
      );
      expect(items.some((i) => i.role === "close")).toBe(false);
    }
  });

  it("routes Cmd+W to onCloseActive, Cmd+Shift+T to onReopenTab, and Cmd+Shift+W to onCloseWindow", () => {
    const onCloseActive = vi.fn();
    const onReopenTab = vi.fn();
    const onCloseWindow = vi.fn();
    const items = flattenItems(buildAppMenuTemplate({ onCloseActive, onReopenTab, onCloseWindow, platform: "darwin" }));
    const closeTab = items.find((i) => i.accelerator === "CmdOrCtrl+W");
    const reopenTab = items.find((i) => i.accelerator === "CmdOrCtrl+Shift+T");
    const closeWin = items.find((i) => i.accelerator === "CmdOrCtrl+Shift+W");
    expect(closeTab?.label).toBe("Close Tab");
    expect(reopenTab?.label).toBe("Reopen Closed Tab");
    expect(closeWin?.label).toBe("Close Window");
    (closeTab?.click as (() => void) | undefined)?.();
    expect(onCloseActive).toHaveBeenCalledTimes(1);
    expect(onReopenTab).not.toHaveBeenCalled();
    expect(onCloseWindow).not.toHaveBeenCalled();
    (reopenTab?.click as (() => void) | undefined)?.();
    expect(onReopenTab).toHaveBeenCalledTimes(1);
    (closeWin?.click as (() => void) | undefined)?.();
    expect(onCloseWindow).toHaveBeenCalledTimes(1);
  });
});
