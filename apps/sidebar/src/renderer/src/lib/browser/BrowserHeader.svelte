<script lang="ts">
  import { Button, Icon, Separator, cn } from "@context/ui";
  import { BROWSER_PARTITION, type BrowserTabSummary } from "$shared/browser-ipc";
  import type { OverlayRect } from "$shared/browser-overlay";
  import { copyPlain } from "../copy";
  import type { BrowserStore } from "./browser.svelte";
  import BrowserAddressBar from "./BrowserAddressBar.svelte";

  const {
    store,
    tab,
    showExtensions = true,
    onSelectTab,
    onOpenExtensions,
  }: {
    store: BrowserStore;
    tab?: BrowserTabSummary | null | undefined;
    showExtensions?: boolean | undefined;
    onSelectTab?: ((uid: string) => void) | undefined;
    onOpenExtensions: () => void;
  } = $props();

  let downloadsAnchor = $state<HTMLSpanElement | null>(null);

  const active = $derived(tab !== undefined ? tab : store.activeTab);
  const activeWebContentsId = $derived(active?.webContentsId ?? null);
  const activeDownloads = $derived(store.activeDownloadCount);
  const totalDownloads = $derived(store.snapshot.downloads.length);
  const downloadBadge = $derived(activeDownloads > 0 ? activeDownloads : totalDownloads);

  function rectOf(el: HTMLElement | null): OverlayRect {
    if (!el) return { x: 256, y: 12, width: 28, height: 28 };
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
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

  <BrowserAddressBar {store} {tab} {onSelectTab} />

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

  {#if showExtensions}
    <div class="hidden max-w-56 shrink-0 items-center gap-1 overflow-hidden @[42rem]:flex" data-no-drag>
      <browser-action-list
        class="ctx-browser-actions"
        partition={BROWSER_PARTITION}
        tab={activeWebContentsId !== null && activeWebContentsId > 0 ? activeWebContentsId : undefined}
        alignment="bottom right"
      ></browser-action-list>
    </div>

    <Separator orientation="vertical" class="hidden @[42rem]:block" />
  {/if}

  <div class="flex shrink-0 items-center gap-0.5" data-no-drag>
    <Button
      variant={store.findOpen ? "secondary" : "ghost"}
      size="icon"
      tabindex={-1}
      aria-pressed={store.findOpen}
      aria-label={copyPlain("browser.header.find")}
      class={cn("hidden @[28rem]:inline-flex", !store.findOpen && "text-muted-foreground")}
      onclick={() => store.toggleFind()}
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
    <Button
      variant="ghost"
      size="icon"
      tabindex={-1}
      aria-label={copyPlain("browser.header.extensions")}
      class="text-muted-foreground"
      onclick={onOpenExtensions}
    >
      <Icon name="puzzle" />
    </Button>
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
