// Single authoritative aggregator for browser pane bounds and z-order:
// collects measured rects from mounted BrowserViewport panes, prunes orphaned pane IDs,
// and emits one deduplicated `browser:layout` IPC payload per frame.
// Plain Maps (not SvelteMap): internal imperative IPC state must never trigger Svelte effect loops.
import type { BrowserPaneSlot, BrowserViewportLayout } from "$shared/browser-ipc";
import type { BrowserStore } from "./browser.svelte";

export interface PaneSlotEntry {
  readonly slot: BrowserPaneSlot;
  readonly pagesHidden: boolean;
  readonly shellHasFocus: boolean;
}

const HIDDEN_LAYOUT: BrowserViewportLayout = {
  x: 0,
  y: 0,
  rightInset: 0,
  bottomInset: 0,
  width: 0,
  height: 0,
  visible: false,
  pagesHidden: false,
  shellHasFocus: false,
};

function slotKey(s: BrowserPaneSlot): string {
  return `${s.tabUid}:${Math.round(s.x)}:${Math.round(s.y)}:${Math.round(s.rightInset)}:${Math.round(s.bottomInset)}:${Math.round(s.width)}:${Math.round(s.height)}:${s.devtoolsWidth ?? 0}:${s.active}`;
}

export class BrowserPaneSlotRegistry {
  private readonly entries = new Map<string, PaneSlotEntry>();
  private readonly measurers = new Map<string, () => PaneSlotEntry | null>();
  private allowedPaneIds: ReadonlySet<string> | null = null;
  private lastKey = "";
  private suppressed = false;

  constructor(private readonly store: BrowserStore) {}

  setSuppressed(suppressed: boolean): void {
    if (this.suppressed === suppressed) return;
    this.suppressed = suppressed;
    this.flush();
  }

  register(paneId: string, measure: () => PaneSlotEntry | null): () => void {
    this.measurers.set(paneId, measure);
    this.applyMeasurement(paneId, measure);
    this.flush();
    return () => {
      if (this.measurers.get(paneId) === measure) this.measurers.delete(paneId);
      if (this.entries.delete(paneId)) this.flush();
    };
  }

  update(paneId: string, entry: PaneSlotEntry | null): void {
    if (entry && this.isAllowed(paneId)) this.entries.set(paneId, entry);
    else this.entries.delete(paneId);
    this.flush();
  }

  /**
   * Sync allowed visible pane IDs: evict any slot outside `validPaneIds`, and re-measure any
   * already-mounted pane that just became allowed (e.g. cold boot directly onto a tab once
   * `browserStore` hydrates). Mounted measurers stay owned by `register()`'s cleanup lifecycle.
   */
  pruneToPanes(validPaneIds: ReadonlySet<string>): void {
    this.allowedPaneIds = validPaneIds;
    let changed = false;
    for (const id of [...this.entries.keys()]) {
      if (!validPaneIds.has(id)) {
        this.entries.delete(id);
        changed = true;
      }
    }
    for (const [id, measure] of this.measurers) {
      if (!validPaneIds.has(id) || this.entries.has(id)) continue;
      this.applyMeasurement(id, measure);
      if (this.entries.has(id)) changed = true;
    }
    if (changed) this.flush();
  }

  /** Re-read DOM bounds from every registered pane (catches position-only shifts like sidebar/split changes). */
  remeasureAll(): void {
    for (const [paneId, measure] of this.measurers) {
      this.applyMeasurement(paneId, measure);
    }
    this.flush();
  }

  clear(): void {
    this.allowedPaneIds = null;
    this.measurers.clear();
    if (this.entries.size === 0) {
      if (this.lastKey !== "hidden") {
        this.lastKey = "hidden";
        this.store.api.setLayout(HIDDEN_LAYOUT);
      }
      return;
    }
    this.entries.clear();
    this.flush();
  }

  private isAllowed(paneId: string): boolean {
    return this.allowedPaneIds === null || this.allowedPaneIds.has(paneId);
  }

  private applyMeasurement(paneId: string, measure: () => PaneSlotEntry | null): void {
    if (!this.isAllowed(paneId)) {
      this.entries.delete(paneId);
      return;
    }
    const entry = measure();
    if (entry) this.entries.set(paneId, entry);
    else this.entries.delete(paneId);
  }

  private flush(): void {
    if (this.suppressed || this.entries.size === 0) {
      if (this.lastKey !== "hidden") {
        this.lastKey = "hidden";
        this.store.api.setLayout(HIDDEN_LAYOUT);
      }
      return;
    }
    const list = [...this.entries.values()];
    const slots = list.map((e) => e.slot);
    const pagesHidden = list.some((e) => e.pagesHidden);
    const shellHasFocus = list.some((e) => e.shellHasFocus);
    const primary = slots.find((s) => s.active) ?? slots[0];
    if (!primary) return;
    const key = `${pagesHidden}|${shellHasFocus}|${slots.map(slotKey).join(";")}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.store.api.setLayout({
      x: primary.x,
      y: primary.y,
      rightInset: primary.rightInset,
      bottomInset: primary.bottomInset,
      width: primary.width,
      height: primary.height,
      visible: true,
      pagesHidden,
      shellHasFocus,
      devtoolsWidth: primary.devtoolsWidth,
      slots,
    });
  }
}
