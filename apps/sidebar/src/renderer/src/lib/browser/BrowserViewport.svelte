<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { Copy } from "@context/dev-review";
  import { Button, Icon, cn } from "@context/ui";
  import { clampDevToolsWidth, DEVTOOLS_DIVIDER_PX } from "$shared/browser-ipc";
  import { computePaddedOverlayRect } from "$shared/context-overlay";
  import { copyPlain } from "../copy";
  import { useContextOverlayClient } from "../overlay/client";
  import { onResize } from "../resize";
  import type { BrowserStore } from "./browser.svelte";
  import type { BrowserPaneSlotRegistry, PaneSlotEntry } from "./pane-slots";
  import { isEditableShellElement, observeShellOverlays } from "./shell-overlay";
  import { handleBrowserShortcut } from "./shortcuts";

  const DEVTOOLS_WIDTH_STORAGE_KEY = "context-browser:devtools-width";

  function readSavedDevToolsWidth(): number {
    try {
      const raw = localStorage.getItem(DEVTOOLS_WIDTH_STORAGE_KEY);
      const parsed = raw ? Number(raw) : 0;
      return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
    } catch {
      return 0;
    }
  }

  function saveDevToolsWidth(width: number): void {
    try {
      localStorage.setItem(DEVTOOLS_WIDTH_STORAGE_KEY, String(Math.round(width)));
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }

  const {
    store,
    active,
    overlayBlocking,
    tabUid,
    paneId,
    slotRegistry,
    onNewTab,
  }: {
    store: BrowserStore;
    active: boolean;
    overlayBlocking: boolean;
    tabUid?: string | null | undefined;
    paneId?: string | undefined;
    slotRegistry?: BrowserPaneSlotRegistry | undefined;
    onNewTab: () => void;
  } = $props();

  const overlayClient = useContextOverlayClient();

  let viewportEl = $state<HTMLDivElement | null>(null);
  let viewportWidth = $state(0);
  let viewportRect = $state<{ left: number; top: number; right: number; width: number } | null>(null);
  let devtoolsWidth = $state(readSavedDevToolsWidth());
  let draggingDivider = $state(false);
  let domOverlayOpen = $state(false);
  let shellHasFocus = $state(false);
  let lastSentLayoutKey = "";
  let blurredAtFocusSeq = $state(0);
  let ownsFindSlot = false;
  const findHasFocus = $derived(blurredAtFocusSeq !== store.focusFindSeq);

  const HIDDEN_LAYOUT = {
    x: 0,
    y: 0,
    rightInset: 0,
    bottomInset: 0,
    width: 0,
    height: 0,
    visible: false,
    pagesHidden: false,
    shellHasFocus: false,
  } as const;

  const effectiveTabUid = $derived(tabUid !== undefined ? tabUid : store.snapshot.activeTabUid);
  const effectiveTab = $derived(
    effectiveTabUid !== null ? (store.snapshot.tabs.find((t) => t.uid === effectiveTabUid) ?? null) : null,
  );
  const tabBooting = $derived(!store.hydrated || Boolean(effectiveTab?.unloaded));
  const bootingLabel = $derived(
    effectiveTab ? (effectiveTab.title.length > 0 ? effectiveTab.title : effectiveTab.url) : "",
  );
  const inSlotMode = $derived(Boolean(slotRegistry && paneId));
  const paneVisible = $derived((inSlotMode || active) && effectiveTabUid !== null);
  const devtoolsOpen = $derived(Boolean(active && effectiveTab?.devtoolsOpen));
  const clampedDevToolsWidth = $derived(
    devtoolsOpen ? clampDevToolsWidth(viewportWidth, devtoolsWidth || undefined) : 0,
  );
  // Only rare shell-owned fallback modals (Help, TaskLinkPicker, DevFeedbackDrawer) hide Layer 1 pages.
  const pagesHidden = $derived(overlayBlocking || domOverlayOpen);

  function buildSlotEntry(r: DOMRect, uid: string): PaneSlotEntry {
    return {
      slot: {
        tabUid: uid,
        x: r.left,
        y: r.top,
        rightInset: Math.max(0, window.innerWidth - r.right),
        bottomInset: Math.max(0, window.innerHeight - r.bottom),
        width: r.width,
        height: r.height,
        devtoolsWidth: devtoolsWidth > 0 ? devtoolsWidth : undefined,
        active,
      },
      pagesHidden,
      shellHasFocus,
    };
  }

  function recordViewportRect(r: DOMRect): void {
    if (viewportWidth !== r.width) viewportWidth = r.width;
    const left = Math.round(r.left);
    const top = Math.round(r.top);
    const right = Math.round(r.right);
    const width = Math.round(r.width);
    if (
      viewportRect?.left !== left ||
      viewportRect.top !== top ||
      viewportRect.right !== right ||
      viewportRect.width !== width
    ) {
      viewportRect = { left, top, right, width };
    }
  }

  function measureSlotEntry(): PaneSlotEntry | null {
    if (!paneVisible || !viewportEl?.isConnected || effectiveTabUid === null) return null;
    const r = viewportEl.getBoundingClientRect();
    recordViewportRect(r);
    return r.width > 0 && r.height > 0 ? buildSlotEntry(r, effectiveTabUid) : null;
  }

  function sendLayout(next: {
    x: number;
    y: number;
    rightInset: number;
    bottomInset: number;
    width: number;
    height: number;
    visible: boolean;
    pagesHidden: boolean;
    shellHasFocus: boolean;
    devtoolsWidth?: number;
  }): void {
    if (slotRegistry && paneId) {
      if (!next.visible || effectiveTabUid === null) {
        slotRegistry.update(paneId, null);
        return;
      }
      slotRegistry.update(paneId, {
        slot: {
          tabUid: effectiveTabUid,
          x: next.x,
          y: next.y,
          rightInset: next.rightInset,
          bottomInset: next.bottomInset,
          width: next.width,
          height: next.height,
          devtoolsWidth: next.devtoolsWidth,
          active,
        },
        pagesHidden: next.pagesHidden,
        shellHasFocus: next.shellHasFocus,
      });
      return;
    }
    const key = `${Math.round(next.x)}:${Math.round(next.y)}:${Math.round(next.rightInset)}:${Math.round(next.bottomInset)}:${Math.round(next.width)}:${Math.round(next.height)}:${next.visible}:${next.pagesHidden}:${next.shellHasFocus}:${next.devtoolsWidth ?? 0}`;
    if (key === lastSentLayoutKey) return;
    lastSentLayoutKey = key;
    store.api.setLayout(next);
  }

  function syncBounds(): void {
    if (slotRegistry && paneId) {
      slotRegistry.update(paneId, measureSlotEntry());
      return;
    }
    if (!paneVisible || !viewportEl) {
      sendLayout(HIDDEN_LAYOUT);
      return;
    }
    const r = viewportEl.getBoundingClientRect();
    recordViewportRect(r);
    sendLayout({
      x: r.left,
      y: r.top,
      rightInset: Math.max(0, window.innerWidth - r.right),
      bottomInset: Math.max(0, window.innerHeight - r.bottom),
      width: r.width,
      height: r.height,
      visible: r.width > 0 && r.height > 0,
      pagesHidden,
      shellHasFocus,
      devtoolsWidth: devtoolsWidth > 0 ? devtoolsWidth : undefined,
    });
  }

  function startDividerDrag(event: PointerEvent): void {
    if (event.button !== 0 || !viewportEl) return;
    event.preventDefault();
    const target = event.currentTarget as HTMLElement;
    target.setPointerCapture(event.pointerId);
    draggingDivider = true;
  }

  function moveDividerDrag(event: PointerEvent): void {
    if (!draggingDivider || !viewportEl) return;
    const r = viewportEl.getBoundingClientRect();
    viewportWidth = r.width;
    const next = clampDevToolsWidth(r.width, r.right - event.clientX - DEVTOOLS_DIVIDER_PX / 2);
    if (next > 0 && next !== devtoolsWidth) devtoolsWidth = next;
  }

  function endDividerDrag(event: PointerEvent): void {
    if (!draggingDivider) return;
    const target = event.currentTarget as HTMLElement;
    if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
    draggingDivider = false;
    if (devtoolsWidth > 0) saveDevToolsWidth(devtoolsWidth);
  }

  const layoutKey = $derived(
    `${paneVisible}:${active}:${pagesHidden}:${shellHasFocus}:${Boolean(effectiveTab?.crashed)}:${devtoolsOpen}:${devtoolsWidth}:${effectiveTabUid ?? ""}`,
  );

  // invariant-ignore: no-unreasoned-effect -- watches DOM overlay attributes and shell text focus so native browser views yield z-order without stealing focus from shell inputs
  $effect(() => {
    if (!paneVisible) {
      domOverlayOpen = false;
      shellHasFocus = false;
      return;
    }
    return observeShellOverlays(({ overlayOpen, inputFocused }) => {
      domOverlayOpen = overlayOpen;
      shellHasFocus = inputFocused;
    });
  });

  // invariant-ignore: no-unreasoned-effect -- syncs BaseWindow child WebContentsView bounds and z-order on overlay/route/split changes
  $effect(() => {
    if (!layoutKey) return;
    untrack(() => {
      if (active && overlayBlocking && store.overlay.kind !== "chrome-import" && store.overlay.kind !== "history") {
        void store.api.closeOverlay();
      }
      syncBounds();
    });
    const raf = requestAnimationFrame(syncBounds);
    return () => cancelAnimationFrame(raf);
  });

  // invariant-ignore: no-unreasoned-effect -- binds this paneId to the central slot registry and unregisters the exact registered paneId on change/unmount
  $effect(() => {
    const registry = slotRegistry;
    const currentPaneId = paneId;
    if (!registry || !currentPaneId) return;
    return untrack(() => registry.register(currentPaneId, measureSlotEntry));
  });

  // invariant-ignore: no-unreasoned-effect -- tracks viewport resize geometry to keep BaseWindow child WebContentsView aligned
  $effect(() => {
    const el = viewportEl;
    if (!el) return;
    const stopResize = onResize(el, syncBounds);
    window.addEventListener("resize", syncBounds);
    return () => {
      stopResize();
      window.removeEventListener("resize", syncBounds);
      if (!slotRegistry) sendLayout(HIDDEN_LAYOUT);
    };
  });

  const findState = $derived(store.findStateFor(effectiveTabUid));

  // invariant-ignore: no-unreasoned-effect -- projects the active browser pane's floating Find pill onto Layer 2 (#overlay) without resizing the browser WebContentsView
  $effect(() => {
    if (!overlayClient) return;
    const rect = viewportRect;
    if (!active || !paneVisible || pagesHidden || !findState.open || !rect || rect.width <= 0) {
      if (ownsFindSlot) {
        ownsFindSlot = false;
        overlayClient.setSlot("find", null);
      }
      return;
    }
    const pillWidth = Math.min(340, Math.max(200, rect.width - 24));
    const cardX = Math.max(8, rect.right - 12 - pillWidth);
    const cardY = Math.max(4, rect.top + 10);
    const { bounds, padLeft, padTop } = computePaddedOverlayRect({
      x: cardX,
      y: cardY,
      width: pillWidth,
      height: 42,
    });
    const surface = {
      kind: "find" as const,
      query: findState.query,
      activeMatchOrdinal: findState.result.activeMatchOrdinal,
      matches: findState.result.matches,
      focusSeq: store.focusFindSeq,
      padLeft,
      padTop,
      width: pillWidth,
    };
    ownsFindSlot = true;
    overlayClient.setSlot("find", findHasFocus ? { focus: true, bounds, surface } : { focus: false, bounds, surface });
  });

  onMount(() => {
    const stopFindEvents = overlayClient?.onEvent("find", (event) => {
      if (!ownsFindSlot) return;
      if (event.type === "query") store.runFind(event.text, true, false, effectiveTabUid);
      else if (event.type === "step") store.runFind(findState.query, event.forward, true, effectiveTabUid);
      else if (event.type === "close") store.toggleFind(false, effectiveTabUid);
      else blurredAtFocusSeq = store.focusFindSeq;
    });
    return () => {
      stopFindEvents?.();
      if (ownsFindSlot) {
        ownsFindSlot = false;
        overlayClient?.setSlot("find", null);
      }
    };
  });

  export function focus(): void {
    const activeEl = document.activeElement;
    const wasEditable = isEditableShellElement(activeEl);
    if (activeEl instanceof HTMLElement && activeEl !== document.body) {
      activeEl.blur();
    }
    const uid = effectiveTabUid;
    if (uid === null) return;
    if (wasEditable) {
      // Wait for observeShellOverlays' microtask + Svelte's layout flush to clear shellHasFocus across
      // all mounted BrowserViewports before asking main to focus this Chromium WebContentsView.
      queueMicrotask(() => {
        void tick().then(() => {
          if (effectiveTabUid === uid && active) store.selectTab(uid);
        });
      });
      return;
    }
    store.selectTab(uid);
  }

  function handleShortcut(event: KeyboardEvent): void {
    if (!active || pagesHidden || store.overlay.kind !== "none") return;
    handleBrowserShortcut(event, { store, tabUid: effectiveTabUid });
  }
</script>

<svelte:window onkeydown={handleShortcut} />

<div class="flex min-h-0 flex-1 flex-col" data-key-scope="shell">
  {#if effectiveTab?.crashed}
    <div
      role="alert"
      class="flex items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5 text-xs"
    >
      <div class="flex min-w-0 items-center gap-2 text-muted-foreground">
        <Icon name="alert-triangle" class="size-3.5 shrink-0 text-destructive" />
        <span class="truncate"><Copy id="browser.tab.crashed" /></span>
      </div>
      <Button
        variant="outline"
        size="sm"
        onclick={() => {
          if (effectiveTabUid !== null) store.selectTab(effectiveTabUid);
          void store.api.nav("reload");
        }}
      >
        <Icon name="rotate-cw" />
        <Copy id="browser.tab.reload" />
      </Button>
    </div>
  {/if}

  <div bind:this={viewportEl} class="relative min-h-0 flex-1 overflow-hidden bg-background">
    {#if devtoolsOpen && clampedDevToolsWidth > 0}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={copyPlain("browser.devtools.resize")}
        class="group absolute inset-y-0 z-10 flex cursor-col-resize items-stretch justify-center bg-background select-none"
        style={`right: ${clampedDevToolsWidth}px; width: ${DEVTOOLS_DIVIDER_PX}px;`}
        onpointerdown={startDividerDrag}
        onpointermove={moveDividerDrag}
        onpointerup={endDividerDrag}
        onpointercancel={endDividerDrag}
      >
        <div
          class={cn("h-full w-px transition-colors", draggingDivider ? "bg-ring" : "bg-border group-hover:bg-ring")}
        ></div>
      </div>
    {/if}
    {#if tabBooting}
      <div class="grid h-full place-items-center p-6">
        <div class="flex max-w-sm flex-col items-center gap-2 text-center">
          <Icon name="loader" class="size-4 animate-spin text-muted-foreground motion-reduce:animate-none" />
          {#if bootingLabel}
            <p class="max-w-full truncate text-xs text-muted-foreground">{bootingLabel}</p>
          {/if}
        </div>
      </div>
    {:else if effectiveTabUid === null}
      <div class="grid h-full place-items-center p-6">
        <div class="flex flex-col items-center gap-2.5 text-center">
          <Icon name="globe" class="size-5 text-muted-foreground" />
          <p class="text-xs text-muted-foreground">
            <Copy id="browser.viewport.empty_title" />
          </p>
          <div class="flex items-center gap-2">
            <Button variant="outline" size="default" onclick={onNewTab}>
              <Icon name="plus" />
              <Copy id="browser.viewport.open_tab" />
            </Button>
            <Button variant="ghost" size="default" onclick={() => void store.api.openChromeImport()}>
              <Icon name="download" />
              <Copy id="browser.chrome_import.open" />
            </Button>
          </div>
        </div>
      </div>
    {/if}
  </div>
</div>
