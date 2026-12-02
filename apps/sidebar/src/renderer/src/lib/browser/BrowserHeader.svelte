<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Badge, Button, Separator, cn } from "@context/ui";
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import ArrowRight from "@lucide/svelte/icons/arrow-right";
  import Code2 from "@lucide/svelte/icons/code-2";
  import Download from "@lucide/svelte/icons/download";
  import Lock from "@lucide/svelte/icons/lock";
  import Puzzle from "@lucide/svelte/icons/puzzle";
  import RotateCw from "@lucide/svelte/icons/rotate-cw";
  import Search from "@lucide/svelte/icons/search";
  import ShieldAlert from "@lucide/svelte/icons/shield-alert";
  import ShieldOff from "@lucide/svelte/icons/shield-off";
  import X from "@lucide/svelte/icons/x";
  import { BROWSER_PARTITION } from "$shared/browser-ipc";
  import type { OverlayRect } from "$shared/browser-overlay";
  import { copyPlain, draftPlaceholder } from "../copy";
  import type { BrowserStore } from "./browser.svelte";

  const {
    store,
    onOpenExtensions,
  }: {
    store: BrowserStore;
    onOpenExtensions: () => void;
  } = $props();

  let addressEl = $state<HTMLInputElement | null>(null);
  let siteInfoAnchor = $state<HTMLSpanElement | null>(null);
  let downloadsAnchor = $state<HTMLSpanElement | null>(null);
  let draftUrl = $state("");
  let editing = $state(false);
  let lastFocusSeq = 0;

  const active = $derived(store.activeTab);
  const activeTabId = $derived(store.snapshot.activeTabId);
  const activeDownloads = $derived(store.activeDownloadCount);
  const totalDownloads = $derived(store.snapshot.downloads.length);
  const downloadBadge = $derived(activeDownloads > 0 ? activeDownloads : totalDownloads);

  // invariant-ignore: no-unreasoned-effect -- reflects navigated tab URL into address input when user is not editing
  $effect(() => {
    const url = active?.url ?? "";
    if (!editing) draftUrl = url;
  });

  // invariant-ignore: no-unreasoned-effect -- focuses and selects address bar input in response to Cmd+L shortcut signal
  $effect(() => {
    const seq = store.focusAddressSeq;
    if (seq === lastFocusSeq) return;
    lastFocusSeq = seq;
    addressEl?.focus();
    addressEl?.select();
  });

  function rectOf(el: HTMLElement | null): OverlayRect {
    if (!el) return { x: 256, y: 12, width: 28, height: 28 };
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }

  function submitUrl(event: SubmitEvent): void {
    event.preventDefault();
    store.navigate(draftUrl);
    editing = false;
    addressEl?.blur();
  }
</script>

<div class="flex min-w-0 flex-1 items-center gap-1.5" data-embedded-surface>
  <div class="flex shrink-0 items-center gap-0.5" data-no-drag>
    <Button
      variant="ghost"
      size="icon"
      tabindex={-1}
      disabled={!active?.canGoBack}
      aria-label={copyPlain("browser.header.back")}
      class="text-muted-foreground"
      onclick={() => store.nav("back")}
      oncontextmenu={(e: MouseEvent) => {
        if (!active?.canGoBack) return;
        e.preventDefault();
        store.openHistoryMenu("back");
      }}
    >
      <ArrowLeft />
    </Button>
    <Button
      variant="ghost"
      size="icon"
      tabindex={-1}
      disabled={!active?.canGoForward}
      aria-label={copyPlain("browser.header.forward")}
      class="text-muted-foreground"
      onclick={() => store.nav("forward")}
      oncontextmenu={(e: MouseEvent) => {
        if (!active?.canGoForward) return;
        e.preventDefault();
        store.openHistoryMenu("forward");
      }}
    >
      <ArrowRight />
    </Button>
    <Button
      variant="ghost"
      size="icon"
      tabindex={-1}
      aria-label={copyPlain(active?.loading ? "browser.header.stop" : "browser.header.reload")}
      class="text-muted-foreground"
      onclick={() => store.nav(active?.loading ? "stop" : "reload")}
    >
      {#if active?.loading}
        <X />
      {:else}
        <RotateCw />
      {/if}
    </Button>
  </div>

  <form
    data-no-drag
    class="flex h-7 min-w-0 flex-1 items-center gap-0.5 rounded-control border border-border bg-muted/40 p-0.5 transition-colors focus-within:border-ring focus-within:bg-background focus-within:ring-2 focus-within:ring-ring/30 dark:bg-input/30"
    onsubmit={submitUrl}
  >
    <span bind:this={siteInfoAnchor} class="inline-flex shrink-0">
      <Button
        variant={store.overlay.kind === "site-info" ? "secondary" : "ghost"}
        size="icon-xs"
        tabindex={-1}
        aria-expanded={store.overlay.kind === "site-info"}
        aria-label={copyPlain("browser.header.site_info")}
        class="text-muted-foreground"
        onclick={() => store.openOverlay("site-info", rectOf(siteInfoAnchor))}
      >
        {#if active?.security === "cert-override"}
          <ShieldAlert class="size-3.5 text-destructive" />
        {:else if active?.security === "insecure"}
          <ShieldOff class="size-3.5 text-muted-foreground" />
        {:else}
          <Lock class="size-3" />
        {/if}
      </Button>
    </span>
    <input
      bind:this={addressEl}
      bind:value={draftUrl}
      type="text"
      spellcheck="false"
      autocomplete="off"
      aria-label={copyPlain("browser.header.address_label")}
      placeholder={copyPlain("browser.header.address_placeholder")}
      class={cn(
        "h-full min-w-0 flex-1 bg-transparent px-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground",
        draftPlaceholder("browser.header.address_placeholder"),
      )}
      onfocus={() => {
        editing = true;
        addressEl?.select();
      }}
      onblur={() => {
        editing = false;
        draftUrl = active?.url ?? "";
      }}
      onkeydown={(e) => {
        if (e.key === "Escape") {
          editing = false;
          draftUrl = active?.url ?? "";
          addressEl?.blur();
        }
      }}
    />
    {#if store.urlCopied}
      <Badge variant="secondary" class="mr-0.5">
        <Copy id="browser.header.copied" />
      </Badge>
    {/if}
  </form>

  {#if active && active.zoom !== 100}
    <Button
      variant="outline"
      size="default"
      tabindex={-1}
      data-no-drag
      aria-label={copyPlain("browser.header.reset_zoom")}
      class="text-2xs text-muted-foreground tabular-nums"
      onclick={() => store.zoom("reset")}
    >
      <span>{active.zoom}%</span>
    </Button>
  {/if}

  <div class="flex shrink-0 items-center gap-1" data-no-drag>
    <browser-action-list
      class="ctx-browser-actions"
      partition={BROWSER_PARTITION}
      tab={activeTabId !== null && activeTabId > 0 ? String(activeTabId) : undefined}
      alignment="bottom right"
    ></browser-action-list>
  </div>

  <Separator orientation="vertical" />

  <div class="flex shrink-0 items-center gap-0.5" data-no-drag>
    <Button
      variant={store.findOpen ? "secondary" : "ghost"}
      size="icon"
      tabindex={-1}
      aria-pressed={store.findOpen}
      aria-label={copyPlain("browser.header.find")}
      class={cn(!store.findOpen && "text-muted-foreground")}
      onclick={() => store.toggleFind()}
    >
      <Search />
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
        <Download />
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
      <Puzzle />
    </Button>
    <Button
      variant={active?.devtoolsOpen ? "secondary" : "ghost"}
      size="icon"
      tabindex={-1}
      aria-pressed={Boolean(active?.devtoolsOpen)}
      aria-label={copyPlain("browser.header.devtools")}
      class={cn(!active?.devtoolsOpen && "text-muted-foreground")}
      onclick={() => store.devtools()}
    >
      <Code2 />
    </Button>
  </div>
</div>
