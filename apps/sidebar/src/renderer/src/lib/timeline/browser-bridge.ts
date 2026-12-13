// Pure bridge between main-process browser events/commands and the workspace multiplexer stage.
import type { BrowserHostCommand, BrowserStateSnapshot, BrowserTabEvent } from "$shared/browser-ipc";
import type { BrowserStore } from "../browser/browser.svelte";
import type { BrowserPaneSlotRegistry } from "../browser/pane-slots";
import { visibleBrowserPaneIdsForLayout } from "./layout";
import type { PaneCommand } from "./multiplex-keys";
import type { TimelineStore } from "./store.svelte";
import { isTaskPrivate, taskHasTab, type LiveTabRef } from "./types";

export interface HostCommandDeps {
  readonly browserStore: BrowserStore;
  /** Returns the focused browser pane's tabUid when a browser pane is focused, else null. */
  readonly getFocusedBrowserTabUid?: () => string | null;
  readonly onOpenCommandBar: () => void;
  readonly onToggleSidebar: () => void;
  readonly onFocusSidebar?: () => void;
  readonly onCloseActive: () => void;
  readonly onReopenTab: () => void;
  readonly onPauseTask?: () => void;
  readonly onPaneCommand: (cmd: PaneCommand) => void;
}

export interface BrowserTabEventHandlerDeps {
  readonly timeline: TimelineStore;
  readonly slotRegistry: BrowserPaneSlotRegistry;
  readonly browserStore?: BrowserStore;
  readonly getLiveTabs?: () => readonly LiveTabRef[];
  readonly isStageActive: () => boolean;
  readonly ensureStage: () => void;
}

function dispatchMruKey(shiftKey: boolean): void {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", ctrlKey: true, shiftKey, bubbles: true }));
}

/** Synchronously detach any native browser view whose pane left the active layout (no wait for Svelte unmount). */
export function pruneSlotsForLayout(timeline: TimelineStore, slotRegistry: BrowserPaneSlotRegistry): void {
  slotRegistry.pruneToPanes(visibleBrowserPaneIdsForLayout(timeline.activeLayout));
}

/** VS Code-style Cmd+W: closes the active browser tab or focused split pane, never the whole window. */
export function closeActiveWorkspaceItem(
  timeline: TimelineStore,
  browserStore: BrowserStore,
  multiplexActive: boolean,
  slotRegistry?: BrowserPaneSlotRegistry,
): void {
  if (!multiplexActive) return;
  const focused = timeline.focusedPane;
  if (focused?.surface.kind === "browser") {
    browserStore.closeTab(focused.surface.tabUid);
    return;
  }
  if (timeline.isMultiPane) {
    timeline.closeFocusedPane();
    if (slotRegistry) pruneSlotsForLayout(timeline, slotRegistry);
  }
}

export function createHostCommandRouter(deps: HostCommandDeps): Readonly<Record<BrowserHostCommand, () => void>> {
  const { browserStore, onPaneCommand } = deps;
  const withFocusedBrowser = (fn: (tabUid: string | null) => void) => () => {
    if (deps.getFocusedBrowserTabUid) {
      const tabUid = deps.getFocusedBrowserTabUid();
      if (!tabUid) return;
      fn(tabUid);
      return;
    }
    fn(null);
  };
  return {
    "open-command-bar": deps.onOpenCommandBar,
    "toggle-sidebar": deps.onToggleSidebar,
    "focus-sidebar": () => (deps.onFocusSidebar ? deps.onFocusSidebar() : onPaneCommand("focus-sidebar")),
    "focus-address": () => browserStore.focusAddress(),
    "toggle-find": withFocusedBrowser((uid) => browserStore.toggleFind(true, uid)),
    "find-next": withFocusedBrowser((uid) => browserStore.findStep(true, uid)),
    "find-prev": withFocusedBrowser((uid) => browserStore.findStep(false, uid)),
    "find-use-selection": withFocusedBrowser((uid) => void browserStore.useSelectionForFind(uid)),
    "url-copied": () => browserStore.markUrlCopied(),
    "open-downloads": () =>
      browserStore.openOverlay("downloads", { x: window.innerWidth - 120, y: 12, width: 28, height: 28 }),
    "mru-next": () => dispatchMruKey(false),
    "mru-prev": () => dispatchMruKey(true),
    "toggle-pin": () => undefined,
    "close-active": deps.onCloseActive,
    "reopen-tab": deps.onReopenTab,
    "pane-split-right": () => onPaneCommand("pane-split-right"),
    "pane-split-down": () => onPaneCommand("pane-split-down"),
    "pane-close": () => onPaneCommand("pane-close"),
    "pane-toggle-zoom": () => onPaneCommand("pane-toggle-zoom"),
    "pane-focus-left": () => onPaneCommand("pane-focus-left"),
    "pane-focus-right": () => onPaneCommand("pane-focus-right"),
    "pane-focus-up": () => onPaneCommand("pane-focus-up"),
    "pane-focus-down": () => onPaneCommand("pane-focus-down"),
    "pane-focus-prev": () => onPaneCommand("pane-focus-prev"),
    "pane-focus-next": () => onPaneCommand("pane-focus-next"),
    "pause-task": () => deps.onPauseTask?.(),
  };
}

function shouldSeedUnassignedPicker(timeline: TimelineStore, hydratedUid: string | null): hydratedUid is string {
  if (!hydratedUid || timeline.state.activeTaskId) return false;
  return !timeline.state.tasks.some((t) => taskHasTab(t, hydratedUid));
}

/** Reconcile persisted workspace layout against the browser snapshot once on initial hydration. */
export function reconcileHydratedBrowserState(
  timeline: TimelineStore,
  browserStore: BrowserStore,
  snapshot: BrowserStateSnapshot,
): void {
  timeline.syncLiveTabs(snapshot.tabs);
  const hydratedUid = snapshot.activeTabUid;
  const focused = timeline.focusedPane;
  const surface = focused?.surface;
  if (surface?.kind === "browser") {
    const ownedByInactivePrivate = timeline.state.tasks.some(
      (t) => isTaskPrivate(t) && t.id !== timeline.state.activeTaskId && taskHasTab(t, surface.tabUid),
    );
    if (ownedByInactivePrivate && focused) {
      timeline.replacePaneSurface(focused.id, { kind: "picker" });
      return;
    }
    const persisted = snapshot.tabs.find((t) => t.uid === surface.tabUid);
    if (persisted && persisted.uid !== hydratedUid) browserStore.selectTab(persisted.uid);
    return;
  }
  if (surface?.kind === "picker" && shouldSeedUnassignedPicker(timeline, hydratedUid)) {
    timeline.syncBrowserActiveTab(hydratedUid);
  }
}

/** Apply a discrete main-originated browser tab event directly to the workspace stage (respecting workspace isolation). */
export function handleBrowserTabEvent(event: BrowserTabEvent, deps: BrowserTabEventHandlerDeps): void {
  if (event.kind === "created") {
    if (!event.active) return;
    if (deps.getLiveTabs) deps.timeline.syncLiveTabs(deps.getLiveTabs());
    if (!deps.timeline.isTabAllowedInActiveWorkspace(event.uid)) return;
    deps.ensureStage();
    deps.timeline.openSurface({ kind: "browser", tabUid: event.uid });
    return;
  }
  if (event.kind === "activated") {
    if (deps.isStageActive()) deps.timeline.syncBrowserActiveTab(event.uid);
    return;
  }
  deps.timeline.handleBrowserTabClosed(event.uid, event.nextUid);
  pruneSlotsForLayout(deps.timeline, deps.slotRegistry);
  const focused = deps.timeline.focusedPane?.surface;
  if (focused?.kind === "browser" && deps.browserStore && focused.tabUid !== event.nextUid) {
    deps.browserStore.selectTab(focused.tabUid);
  }
}
