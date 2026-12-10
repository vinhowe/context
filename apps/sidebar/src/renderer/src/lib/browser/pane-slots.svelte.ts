// Aggregates bounding rects from one or more mounted BrowserViewport panes into a single
// deduplicated `browser:layout` IPC command so side-by-side Chrome panes stay flicker-free.
import { SvelteMap } from "svelte/reactivity";
import type { BrowserPaneSlot, BrowserViewportLayout } from "$shared/browser-ipc";
import type { BrowserStore } from "./browser.svelte";

export interface PaneSlotEntry {
  readonly slot: BrowserPaneSlot;
  readonly shellOnTop: boolean;
}

const HIDDEN_LAYOUT: BrowserViewportLayout = {
  x: 0,
  y: 0,
  rightInset: 0,
  bottomInset: 0,
  width: 0,
  height: 0,
  visible: false,
  shellOnTop: false,
};

function slotKey(s: BrowserPaneSlot): string {
  return `${s.tabId}:${Math.round(s.x)}:${Math.round(s.y)}:${Math.round(s.rightInset)}:${Math.round(s.bottomInset)}:${Math.round(s.width)}:${Math.round(s.height)}:${s.devtoolsWidth ?? 0}:${s.active}`;
}

export class BrowserPaneSlotRegistry {
  private readonly entries = new SvelteMap<string, PaneSlotEntry>();
  private lastKey = "";
  private suppressed = false;

  constructor(private readonly store: BrowserStore) {}

  setSuppressed(suppressed: boolean): void {
    if (this.suppressed === suppressed) return;
    this.suppressed = suppressed;
    this.flush();
  }

  update(paneId: string, entry: PaneSlotEntry | null): void {
    if (entry) this.entries.set(paneId, entry);
    else this.entries.delete(paneId);
    this.flush();
  }

  clear(): void {
    if (this.entries.size === 0) return;
    this.entries.clear();
    this.flush();
  }

  private flush(): void {
    if (this.suppressed || this.entries.size === 0) {
      if (this.lastKey !== "hidden") {
        this.lastKey = "hidden";
        this.store.setLayout(HIDDEN_LAYOUT);
      }
      return;
    }
    const list = [...this.entries.values()];
    const slots = list.map((e) => e.slot);
    const shellOnTop = list.some((e) => e.shellOnTop);
    const primary = slots.find((s) => s.active) ?? slots[0];
    if (!primary) return;
    const key = `${shellOnTop}|${slots.map(slotKey).join(";")}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.store.setLayout({
      x: primary.x,
      y: primary.y,
      rightInset: primary.rightInset,
      bottomInset: primary.bottomInset,
      width: primary.width,
      height: primary.height,
      visible: true,
      shellOnTop,
      devtoolsWidth: primary.devtoolsWidth,
      slots,
    });
  }
}
