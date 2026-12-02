<script lang="ts">
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import ArrowRight from "@lucide/svelte/icons/arrow-right";
  import Code2 from "@lucide/svelte/icons/code-2";
  import Download from "@lucide/svelte/icons/download";
  import Puzzle from "@lucide/svelte/icons/puzzle";
  import RotateCw from "@lucide/svelte/icons/rotate-cw";
  import Search from "@lucide/svelte/icons/search";
  import X from "@lucide/svelte/icons/x";
  import { BROWSER_PARTITION } from "$shared/browser-ipc";
  import type { BrowserStore } from "./browser.svelte";

  const {
    store,
    onOpenExtensions,
  }: {
    store: BrowserStore;
    onOpenExtensions: () => void;
  } = $props();

  let addressEl = $state<HTMLInputElement | null>(null);
  let draftUrl = $state("");
  let editing = $state(false);
  let lastFocusSeq = 0;

  const active = $derived(store.activeTab);
  const activeTabId = $derived(store.snapshot.activeTabId);
  const errorCount = $derived(store.extensionErrorCount);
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
      title="Back"
      aria-label="Back"
      class="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-35"
      onclick={() => store.nav("back")}
    >
      <ArrowLeft class="size-3.5" />
    </button>
    <button
      type="button"
      tabindex={-1}
      disabled={!active?.canGoForward}
      title="Forward"
      aria-label="Forward"
      class="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-35"
      onclick={() => store.nav("forward")}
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

  <form class="min-w-0 flex-1" onsubmit={submitUrl}>
    <input
      bind:this={addressEl}
      bind:value={draftUrl}
      type="text"
      spellcheck="false"
      autocomplete="off"
      placeholder="Enter URL or search"
      class="h-7 w-full rounded-md border border-border bg-muted/50 px-2.5 text-xs text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring focus:bg-background"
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
      tab={activeTabId !== null ? String(activeTabId) : undefined}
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
      type="button"
      tabindex={-1}
      title="Downloads (⌘J)"
      aria-label="Downloads"
      class="flex h-7 items-center gap-1 rounded-md px-1.5 text-xs transition-colors {store.downloadsOpen
        ? 'bg-secondary text-secondary-foreground'
        : 'text-muted-foreground hover:bg-accent hover:text-foreground'}"
      onclick={() => store.toggleDownloads()}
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
      class="flex h-7 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      onclick={onOpenExtensions}
    >
      <Puzzle class="size-3.5" />
      {#if errorCount > 0}
        <span class="rounded bg-destructive/15 px-1 font-mono text-2xs text-destructive">{errorCount}</span>
      {/if}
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
