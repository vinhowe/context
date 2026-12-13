import { describe, expect, it, vi } from "vitest";
import type { BrowserViewportLayout } from "$shared/browser-ipc";
import type { BrowserStore } from "./browser.svelte";
import { BrowserPaneSlotRegistry, type PaneSlotEntry } from "./pane-slots";

function makeEntry(tabUid: string, active = true): PaneSlotEntry {
  return {
    slot: {
      tabUid,
      x: 240,
      y: 40,
      rightInset: 0,
      bottomInset: 0,
      width: 960,
      height: 760,
      active,
    },
    pagesHidden: false,
    shellHasFocus: false,
  };
}

function makeRegistry() {
  const layouts: BrowserViewportLayout[] = [];
  const store = {
    api: {
      setLayout: vi.fn((layout: BrowserViewportLayout) => {
        layouts.push(layout);
      }),
    },
  } as unknown as BrowserStore;
  return { registry: new BrowserPaneSlotRegistry(store), layouts };
}

describe("BrowserPaneSlotRegistry", () => {
  it("publishes a mounted pane slot as soon as it becomes allowed after browser hydration", () => {
    const { registry, layouts } = makeRegistry();
    const entry = makeEntry("tab-1");

    // Pre-hydration cold boot: visibleBrowserPaneIds is empty while BrowserViewport mounts.
    registry.pruneToPanes(new Set());
    const unregister = registry.register("pane-1", () => entry);
    expect(layouts).toEqual([expect.objectContaining({ visible: false })]);

    // Hydration completes: "pane-1" enters visibleBrowserPaneIds without remounting BrowserViewport.
    registry.pruneToPanes(new Set(["pane-1"]));
    expect(layouts.at(-1)).toMatchObject({
      visible: true,
      slots: [expect.objectContaining({ tabUid: "tab-1", active: true })],
    });

    // Unmounting BrowserViewport cleans up both measurer and slot.
    unregister();
    expect(layouts.at(-1)).toMatchObject({ visible: false });

    // Re-allowing an already unmounted pane does not resurrect a ghost slot.
    registry.pruneToPanes(new Set(["pane-1"]));
    expect(layouts).toHaveLength(3);
  });

  it("evicts slots when disallowed and restores them if the same mounted pane becomes allowed again", () => {
    const { registry, layouts } = makeRegistry();
    const entry = makeEntry("tab-2");
    registry.pruneToPanes(new Set(["pane-2"]));
    const unregister = registry.register("pane-2", () => entry);
    expect(layouts.at(-1)).toMatchObject({ visible: true });

    registry.pruneToPanes(new Set());
    expect(layouts.at(-1)).toMatchObject({ visible: false });

    registry.pruneToPanes(new Set(["pane-2"]));
    expect(layouts.at(-1)).toMatchObject({
      visible: true,
      slots: [expect.objectContaining({ tabUid: "tab-2" })],
    });
    unregister();
  });
});
