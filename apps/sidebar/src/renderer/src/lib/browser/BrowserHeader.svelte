<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, Separator, cn } from "@context/ui";
  import { isScopedBrowserPartition, type BrowserTabSummary } from "$shared/browser-ipc";
  import type { OverlayRect } from "$shared/browser-overlay";
  import { onMount } from "svelte";
  import { copyPlain } from "../copy";
  import { useContextOverlayClient } from "../overlay/client";
  import type { BrowserStore } from "./browser.svelte";
  import BrowserAddressBar from "./BrowserAddressBar.svelte";
  import { extensionToolbar } from "./extension-toolbar.svelte";

  const {
    store,
    tab,
    visibleTabs,
    focused = true,
    showExtensions = true,
    sessionScope = null,
    onSelectTab,
    onOpenExtensions,
  }: {
    store: BrowserStore;
    tab?: BrowserTabSummary | null | undefined;
    visibleTabs?: readonly BrowserTabSummary[] | undefined;
    focused?: boolean | undefined;
    showExtensions?: boolean | undefined;
    sessionScope?: {
      readonly taskName: string;
      readonly scoped: boolean;
      readonly onToggle: () => void;
      readonly onClearData: () => Promise<boolean>;
    } | null;
    onSelectTab?: ((uid: string) => void) | undefined;
    onOpenExtensions: () => void;
  } = $props();

  const overlayClient = useContextOverlayClient();
  let downloadsAnchor = $state<HTMLSpanElement | null>(null);
  let extensionsAnchor = $state<HTMLSpanElement | null>(null);
  let sessionAnchor = $state<HTMLSpanElement | null>(null);
  let sessionMenuOpen = $state(false);
  let sessionCleared = $state(false);
  let sessionRect = $state<OverlayRect>({ x: 256, y: 40, width: 280, height: 0 });
  let draggingExtId = $state<string | null>(null);
  let extDropTarget = $state<{ readonly id: string; readonly position: "before" | "after" } | null>(null);
  let failedExtIcons = $state<Readonly<Record<string, boolean>>>({});
  let ownsSessionSlot = false;

  // invariant-ignore: no-unreasoned-effect -- projects the browser session popover onto Layer 2 (#overlay) above native browser pages
  $effect(() => {
    if (!overlayClient) return;
    if (!sessionMenuOpen || !sessionScope) {
      if (ownsSessionSlot) {
        ownsSessionSlot = false;
        overlayClient.setSlot("session-menu", null);
      }
      return;
    }
    ownsSessionSlot = true;
    overlayClient.setSlot("session-menu", {
      focus: true,
      bounds: { kind: "full" },
      surface: {
        kind: "session-menu",
        anchor: sessionRect,
        taskName: sessionScope.taskName,
        scoped: sessionScope.scoped,
        cleared: sessionCleared,
      },
    });
  });

  onMount(() => {
    const releaseToolbar = extensionToolbar.retain();
    const stopEvents = overlayClient?.onEvent("session-menu", (event) => {
      if (!ownsSessionSlot) return;
      if (event.type === "close") {
        sessionMenuOpen = false;
      } else if (event.type === "toggle") {
        sessionCleared = false;
        sessionScope?.onToggle();
      } else {
        void handleClearSessionData();
      }
    });
    return () => {
      releaseToolbar();
      stopEvents?.();
      if (ownsSessionSlot) {
        ownsSessionSlot = false;
        overlayClient?.setSlot("session-menu", null);
      }
    };
  });

  const active = $derived(tab !== undefined ? tab : store.activeTab);
  const tabFindOpen = $derived(store.findStateFor(active?.uid).open);
  const activeWebContentsId = $derived(active?.webContentsId ?? null);
  const tabIsScoped = $derived(isScopedBrowserPartition(active?.partition));
  const activeDownloads = $derived(store.activeDownloadCount);
  const totalDownloads = $derived(store.snapshot.downloads.length);
  const downloadBadge = $derived(activeDownloads > 0 ? activeDownloads : totalDownloads);
  const extLists = $derived(extensionToolbar.resolve(store.snapshot.extensions, activeWebContentsId));

  function handleExtDragStart(e: DragEvent, id: string): void {
    draggingExtId = id;
    e.dataTransfer?.setData("text/plain", id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  }

  function handleExtDragOver(e: DragEvent, targetId: string): void {
    if (!draggingExtId || draggingExtId === targetId) return;
    e.preventDefault();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const position: "before" | "after" = e.clientX < rect.left + rect.width / 2 ? "before" : "after";
    extDropTarget = { id: targetId, position };
  }

  function handleExtDrop(e: DragEvent, targetId: string): void {
    e.preventDefault();
    if (draggingExtId && draggingExtId !== targetId && extDropTarget?.id === targetId) {
      extensionToolbar.reorderPinned(draggingExtId, targetId, extDropTarget.position, extLists.allIds);
    }
    draggingExtId = null;
    extDropTarget = null;
  }

  function handleExtDragEnd(): void {
    draggingExtId = null;
    extDropTarget = null;
  }

  function rectOf(el: HTMLElement | null): OverlayRect {
    if (!el) return { x: 256, y: 12, width: 28, height: 28 };
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }

  function toggleSessionMenu(): void {
    if (!sessionMenuOpen && sessionAnchor) {
      const r = sessionAnchor.getBoundingClientRect();
      sessionRect = { x: Math.max(8, r.right - 280), y: r.bottom + 4, width: 280, height: 0 };
      sessionCleared = false;
    }
    sessionMenuOpen = !sessionMenuOpen;
  }

  async function handleClearSessionData(): Promise<void> {
    if (!sessionScope?.scoped) return;
    if (await sessionScope.onClearData()) sessionCleared = true;
  }

  function handleNavClick(e: MouseEvent, offset: -1 | 0 | 1, fallback: "back" | "forward" | "reload" | "stop"): void {
    if ((e.metaKey || e.ctrlKey) && fallback !== "stop") {
      void store.api.openNavOffset(offset);
      return;
    }
    void store.api.nav(fallback);
  }
</script>

<div class="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden select-none" data-key-scope="shell">
  <div class="flex shrink-0 items-center gap-0.5" data-no-drag>
    <Button
      variant="ghost"
      size="icon"
      tabindex={-1}
      disabled={!active?.canGoBack}
      aria-label={copyPlain("browser.header.back")}
      class="text-muted-foreground"
      onclick={(e: MouseEvent) => handleNavClick(e, -1, "back")}
      oncontextmenu={(e: MouseEvent) => {
        if (!active?.canGoBack) return;
        e.preventDefault();
        void store.api.openHistoryMenu("back");
      }}
    >
      <Icon name="arrow-left" />
    </Button>
    <Button
      variant="ghost"
      size="icon"
      tabindex={-1}
      disabled={!active?.canGoForward}
      aria-label={copyPlain("browser.header.forward")}
      class="hidden text-muted-foreground @[24rem]:inline-flex"
      onclick={(e: MouseEvent) => handleNavClick(e, 1, "forward")}
      oncontextmenu={(e: MouseEvent) => {
        if (!active?.canGoForward) return;
        e.preventDefault();
        void store.api.openHistoryMenu("forward");
      }}
    >
      <Icon name="arrow-right" />
    </Button>
    <Button
      variant="ghost"
      size="icon"
      tabindex={-1}
      aria-label={copyPlain(active?.loading ? "browser.header.stop" : "browser.header.reload")}
      class="text-muted-foreground"
      onclick={(e: MouseEvent) => handleNavClick(e, 0, active?.loading ? "stop" : "reload")}
    >
      {#if active?.loading}
        <Icon name="x" />
      {:else}
        <Icon name="rotate-cw" />
      {/if}
    </Button>
  </div>

  <BrowserAddressBar {store} {tab} {visibleTabs} {focused} {onSelectTab} />

  {#if sessionScope}
    <span bind:this={sessionAnchor} class="inline-flex shrink-0" data-no-drag>
      <Button
        variant={sessionScope.scoped || sessionMenuOpen ? "secondary" : "ghost"}
        size="sm"
        tabindex={-1}
        aria-expanded={sessionMenuOpen}
        aria-label={copyPlain("browser.session.toggle_label")}
        class={cn("h-6 gap-1 px-2 text-2xs", !sessionScope.scoped && !sessionMenuOpen && "text-muted-foreground")}
        onclick={toggleSessionMenu}
      >
        <Icon name="layers" class="size-3 shrink-0" />
        <span>
          <Copy id={sessionScope.scoped ? "browser.session.scoped_pill" : "browser.session.shared_pill"} />
        </span>
      </Button>
    </span>
  {/if}

  {#if active && active.zoom !== 100}
    <Button
      variant="outline"
      size="default"
      tabindex={-1}
      data-no-drag
      aria-label={copyPlain("browser.header.reset_zoom")}
      class="shrink-0 text-2xs text-muted-foreground tabular-nums"
      onclick={() => void store.api.zoom("reset")}
    >
      <span>{active.zoom}%</span>
    </Button>
  {/if}

  {#if showExtensions && !tabIsScoped && extLists.pinned.length > 0}
    <div class="hidden shrink-0 items-center gap-0.5 @[42rem]:flex" data-no-drag>
      {#each extLists.pinned as item (item.id)}
        {@const dropBefore = extDropTarget?.id === item.id && extDropTarget.position === "before"}
        {@const dropAfter = extDropTarget?.id === item.id && extDropTarget.position === "after"}
        <button
          type="button"
          tabindex={-1}
          draggable="true"
          aria-label={item.title || item.name}
          ondragstart={(e) => handleExtDragStart(e, item.id)}
          ondragover={(e) => handleExtDragOver(e, item.id)}
          ondrop={(e) => handleExtDrop(e, item.id)}
          ondragend={handleExtDragEnd}
          onclick={(e: MouseEvent) =>
            extensionToolbar.activate(item.id, activeWebContentsId, rectOf(e.currentTarget as HTMLElement), "click")}
          oncontextmenu={(e: MouseEvent) => {
            e.preventDefault();
            extensionToolbar.activate(
              item.id,
              activeWebContentsId,
              rectOf(e.currentTarget as HTMLElement),
              "contextmenu",
            );
          }}
          class={cn(
            "relative inline-flex size-6.5 shrink-0 items-center justify-center rounded-sm transition-colors outline-none hover:bg-accent",
            draggingExtId === item.id && "opacity-45",
          )}
        >
          {#if dropBefore}
            <span class="pointer-events-none absolute inset-y-1 left-0 w-0.5 rounded-full bg-ring"></span>
          {:else if dropAfter}
            <span class="pointer-events-none absolute inset-y-1 right-0 w-0.5 rounded-full bg-ring"></span>
          {/if}
          {#if !failedExtIcons[item.id]}
            <img
              src={item.iconUrl}
              alt=""
              draggable="false"
              class="size-4 rounded-xs object-contain"
              onerror={() => (failedExtIcons = { ...failedExtIcons, [item.id]: true })}
            />
          {:else}
            <span
              class="flex size-4 items-center justify-center rounded-xs bg-muted text-3xs font-semibold text-muted-foreground uppercase"
            >
              {item.name.slice(0, 1)}
            </span>
          {/if}
          {#if item.badgeText}
            <span
              class="pointer-events-none absolute right-0 bottom-0 max-w-full truncate rounded-xs px-0.5 text-3xs/none font-medium text-white"
              style:background-color={item.badgeColor}
            >
              {item.badgeText}
            </span>
          {/if}
        </button>
      {/each}
    </div>

    <Separator orientation="vertical" class="hidden @[42rem]:block" />
  {/if}

  <div class="flex shrink-0 items-center gap-0.5" data-no-drag>
    <Button
      variant={tabFindOpen ? "secondary" : "ghost"}
      size="icon"
      tabindex={-1}
      aria-pressed={tabFindOpen}
      aria-label={copyPlain("browser.header.find")}
      class={cn("hidden @[28rem]:inline-flex", !tabFindOpen && "text-muted-foreground")}
      onclick={() => store.toggleFind(undefined, active?.uid)}
    >
      <Icon name="search" />
    </Button>
    <span bind:this={downloadsAnchor} class="inline-flex shrink-0">
      <Button
        variant={store.overlay.kind === "downloads" ? "secondary" : "ghost"}
        size={downloadBadge > 0 ? "default" : "icon"}
        tabindex={-1}
        aria-expanded={store.overlay.kind === "downloads"}
        aria-label={copyPlain("browser.header.downloads")}
        class={cn("tabular-nums", store.overlay.kind !== "downloads" && "text-muted-foreground")}
        onclick={() => store.openOverlay("downloads", rectOf(downloadsAnchor))}
      >
        <Icon name="download" />
        {#if activeDownloads > 0}
          <span class="text-2xs font-medium text-foreground">{activeDownloads}</span>
        {:else if totalDownloads > 0}
          <span class="text-2xs text-muted-foreground">{totalDownloads}</span>
        {/if}
      </Button>
    </span>
    <span bind:this={extensionsAnchor} class="inline-flex shrink-0">
      <Button
        variant={store.overlay.kind === "extensions" ? "secondary" : "ghost"}
        size="icon"
        tabindex={-1}
        aria-expanded={store.overlay.kind === "extensions"}
        aria-label={copyPlain("browser.header.extensions")}
        class={cn(store.overlay.kind !== "extensions" && "text-muted-foreground")}
        onclick={() => {
          if (tabIsScoped || !showExtensions) onOpenExtensions();
          else store.openOverlay("extensions", rectOf(extensionsAnchor));
        }}
      >
        <Icon name="puzzle" />
      </Button>
    </span>
    <Button
      variant={active?.devtoolsOpen ? "secondary" : "ghost"}
      size="icon"
      tabindex={-1}
      aria-pressed={Boolean(active?.devtoolsOpen)}
      aria-label={copyPlain("browser.header.devtools")}
      class={cn(!active?.devtoolsOpen && "text-muted-foreground")}
      onclick={() => void store.api.devtools()}
    >
      <Icon name="code" />
    </Button>
  </div>
</div>
