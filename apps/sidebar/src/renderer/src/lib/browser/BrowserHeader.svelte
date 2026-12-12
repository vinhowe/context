<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, FloatingSurface, Icon, Separator, cn } from "@context/ui";
  import { BROWSER_PARTITION, isScopedBrowserPartition, type BrowserTabSummary } from "$shared/browser-ipc";
  import type { OverlayRect } from "$shared/browser-overlay";
  import { copyPlain } from "../copy";
  import type { BrowserStore } from "./browser.svelte";
  import BrowserAddressBar from "./BrowserAddressBar.svelte";

  const {
    store,
    tab,
    visibleTabs,
    showExtensions = true,
    sessionScope = null,
    onSelectTab,
    onOpenExtensions,
  }: {
    store: BrowserStore;
    tab?: BrowserTabSummary | null | undefined;
    visibleTabs?: readonly BrowserTabSummary[] | undefined;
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

  let downloadsAnchor = $state<HTMLSpanElement | null>(null);
  let sessionAnchor = $state<HTMLSpanElement | null>(null);
  let sessionMenuOpen = $state(false);
  let sessionCleared = $state(false);
  let sessionRect = $state<OverlayRect>({ x: 256, y: 40, width: 280, height: 0 });

  const active = $derived(tab !== undefined ? tab : store.activeTab);
  const activeWebContentsId = $derived(active?.webContentsId ?? null);
  const tabIsScoped = $derived(isScopedBrowserPartition(active?.partition));
  const activeDownloads = $derived(store.activeDownloadCount);
  const totalDownloads = $derived(store.snapshot.downloads.length);
  const downloadBadge = $derived(activeDownloads > 0 ? activeDownloads : totalDownloads);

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

  <BrowserAddressBar {store} {tab} {visibleTabs} {onSelectTab} />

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

  {#if showExtensions && !tabIsScoped}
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

{#if sessionMenuOpen && sessionScope}
  <div
    class="fixed inset-0 z-50"
    role="presentation"
    data-modal-dialog="true"
    onpointerdown={() => (sessionMenuOpen = false)}
    onkeydown={(e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        sessionMenuOpen = false;
      }
    }}
  >
    <FloatingSurface
      kind="popover"
      class="fixed flex w-72 flex-col gap-1 p-1.5 select-none"
      style={`left: ${Math.round(sessionRect.x)}px; top: ${Math.round(sessionRect.y)}px;`}
      onpointerdown={(e: PointerEvent) => e.stopPropagation()}
    >
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={sessionScope.scoped}
        class="flex w-full items-start gap-2 rounded-control px-2 py-1.5 text-left transition-colors hover:bg-muted/70"
        onclick={() => {
          sessionCleared = false;
          sessionScope.onToggle();
        }}
      >
        <span
          aria-hidden="true"
          class={cn(
            "mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded-sm border transition-colors",
            sessionScope.scoped
              ? "border-foreground bg-foreground text-background"
              : "border-foreground/30 bg-transparent",
          )}
        >
          {#if sessionScope.scoped}
            <Icon name="check" class="size-2.5" strokeWidth={2.75} />
          {/if}
        </span>
        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="text-xs font-medium text-foreground">
            <Copy id="browser.session.toggle_label" />
          </span>
          <span class="text-2xs text-muted-foreground">
            <Copy
              id={sessionScope.scoped ? "browser.session.toggle_desc_scoped" : "browser.session.toggle_desc_shared"}
              params={{ name: sessionScope.taskName }}
            />
          </span>
        </span>
      </button>
      <Separator class="my-0.5" />
      <button
        type="button"
        disabled={!sessionScope.scoped}
        class="flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-xs font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
        onclick={() => void handleClearSessionData()}
      >
        <Icon name="trash" class="size-3 shrink-0" />
        <span class="truncate">
          <Copy id="browser.session.clear_data" params={{ name: sessionScope.taskName }} />
        </span>
      </button>
      {#if sessionCleared}
        <p class="px-2 pb-1 text-2xs text-muted-foreground">
          <Copy id="browser.session.cleared" />
        </p>
      {/if}
    </FloatingSurface>
  </div>
{/if}
