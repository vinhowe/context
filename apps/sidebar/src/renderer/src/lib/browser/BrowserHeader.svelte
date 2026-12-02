<script lang="ts">
  import { Copy } from "@context/dev-review";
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
  import type { BrowserStore } from "./browser.svelte";

  const {
    store,
    onOpenExtensions,
  }: {
    store: BrowserStore;
    onOpenExtensions: () => void;
  } = $props();

  let addressEl = $state<HTMLInputElement | null>(null);
  let siteInfoBtn = $state<HTMLButtonElement | null>(null);
  let downloadsBtn = $state<HTMLButtonElement | null>(null);
  let draftUrl = $state("");
  let editing = $state(false);
  let lastFocusSeq = 0;

  const active = $derived(store.activeTab);
  const activeTabId = $derived(store.snapshot.activeTabId);
  const activeDownloads = $derived(store.activeDownloadCount);
  const totalDownloads = $derived(store.snapshot.downloads.length);

  $effect(() => {
    const url = active?.url ?? "";
    if (!editing) draftUrl = url;
  });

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
  <div class="flex shrink-0 items-center gap-0.5">
    <button
      type="button"
      tabindex={-1}
      disabled={!active?.canGoBack}
      title="Back (right-click for history)"
      aria-label="Back"
      class="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-35"
      onclick={() => store.nav("back")}
      oncontextmenu={(e) => {
        if (!active?.canGoBack) return;
        e.preventDefault();
        store.openHistoryMenu("back");
      }}
    >
      <ArrowLeft class="size-3.5" />
    </button>
    <button
      type="button"
      tabindex={-1}
      disabled={!active?.canGoForward}
      title="Forward (right-click for history)"
      aria-label="Forward"
      class="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-35"
      onclick={() => store.nav("forward")}
      oncontextmenu={(e) => {
        if (!active?.canGoForward) return;
        e.preventDefault();
        store.openHistoryMenu("forward");
      }}
    >
      <ArrowRight class="size-3.5" />
    </button>
    <button
      type="button"
      tabindex={-1}
      title={active?.loading ? "Stop" : "Reload"}
      aria-label={active?.loading ? "Stop" : "Reload"}
      class="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      onclick={() => store.nav(active?.loading ? "stop" : "reload")}
    >
      {#if active?.loading}
        <X class="size-3.5" />
      {:else}
        <RotateCw class="size-3.5" />
      {/if}
    </button>
  </div>

  <form
    class="flex h-7 min-w-0 flex-1 items-center rounded-md border border-border bg-muted/50 focus-within:border-ring focus-within:bg-background"
    onsubmit={submitUrl}
  >
    <button
      bind:this={siteInfoBtn}
      type="button"
      tabindex={-1}
      title="Site information and permissions"
      aria-label="Site information and permissions"
      class="flex size-6 shrink-0 items-center justify-center rounded-sm pl-1 text-muted-foreground hover:text-foreground"
      onclick={() => store.openOverlay("site-info", rectOf(siteInfoBtn))}
    >
      {#if active?.security === "cert-override"}
        <ShieldAlert class="size-3.5 text-destructive" />
      {:else if active?.security === "insecure"}
        <ShieldOff class="size-3.5 text-muted-foreground" />
      {:else}
        <Lock class="size-3" />
      {/if}
    </button>
    <input
      bind:this={addressEl}
      bind:value={draftUrl}
      type="text"
      spellcheck="false"
      autocomplete="off"
      placeholder="Enter URL or search"
      class="h-full min-w-0 flex-1 bg-transparent px-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground"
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
      <span class="mr-1.5 shrink-0 rounded-sm bg-secondary px-1.5 py-0.5 text-2xs font-medium text-foreground">
        <Copy id="browser.header.copied" />
      </span>
    {/if}
  </form>

  {#if active && active.zoom !== 100}
    <button
      type="button"
      tabindex={-1}
      title="Reset zoom"
      class="h-7 shrink-0 rounded-md border border-border px-2 text-2xs text-muted-foreground hover:bg-accent hover:text-foreground"
      onclick={() => store.zoom("reset")}
    >
      {active.zoom}%
    </button>
  {/if}

  <div class="flex shrink-0 items-center gap-1" data-no-drag>
    <browser-action-list
      class="ctx-browser-actions"
      partition={BROWSER_PARTITION}
      tab={activeTabId !== null && activeTabId > 0 ? String(activeTabId) : undefined}
      alignment="bottom right"
    ></browser-action-list>
  </div>

  <div class="flex shrink-0 items-center gap-0.5 border-l border-border pl-1.5">
    <button
      type="button"
      tabindex={-1}
      title="Find in page (⌘F)"
      aria-label="Find in page"
      class="flex size-7 items-center justify-center rounded-md transition-colors {store.findOpen
        ? 'bg-secondary text-secondary-foreground'
        : 'text-muted-foreground hover:bg-accent hover:text-foreground'}"
      onclick={() => store.toggleFind()}
    >
      <Search class="size-3.5" />
    </button>
    <button
      bind:this={downloadsBtn}
      type="button"
      tabindex={-1}
      title="Downloads (⌘J)"
      aria-label="Downloads"
      class="flex h-7 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      onclick={() => store.openOverlay("downloads", rectOf(downloadsBtn))}
    >
      <Download class="size-3.5" />
      {#if activeDownloads > 0}
        <span class="font-mono text-2xs text-foreground">{activeDownloads}</span>
      {:else if totalDownloads > 0}
        <span class="font-mono text-2xs text-muted-foreground">{totalDownloads}</span>
      {/if}
    </button>
    <button
      type="button"
      tabindex={-1}
      title="Extensions & Debug"
      aria-label="Extensions and Debug"
      class="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      onclick={onOpenExtensions}
    >
      <Puzzle class="size-3.5" />
    </button>
    <button
      type="button"
      tabindex={-1}
      title="Tab DevTools (⌘⌥I)"
      aria-label="Tab DevTools"
      class="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      onclick={() => store.devtools()}
    >
      <Code2 class="size-3.5" />
    </button>
  </div>
</div>
