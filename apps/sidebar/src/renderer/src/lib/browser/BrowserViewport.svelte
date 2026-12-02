<script lang="ts">
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ChevronUp from "@lucide/svelte/icons/chevron-up";
  import FolderOpen from "@lucide/svelte/icons/folder-open";
  import Pause from "@lucide/svelte/icons/pause";
  import Play from "@lucide/svelte/icons/play";
  import Trash2 from "@lucide/svelte/icons/trash-2";
  import X from "@lucide/svelte/icons/x";
  import type { BrowserDownloadSummary } from "$shared/browser-ipc";
  import type { BrowserStore } from "./browser.svelte";
  import { handleBrowserShortcut } from "./shortcuts";

  const {
    store,
    active,
    overlayBlocking,
    onNewTab,
    onCloseActiveTab,
  }: {
    store: BrowserStore;
    active: boolean;
    overlayBlocking: boolean;
    onNewTab: () => void;
    onCloseActiveTab: () => void;
  } = $props();

  let viewportEl = $state<HTMLDivElement | null>(null);
  let findInputEl = $state<HTMLInputElement | null>(null);

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function downloadPct(dl: BrowserDownloadSummary): number {
    if (dl.totalBytes <= 0) return dl.status === "completed" ? 100 : 40;
    return Math.min(100, Math.round((dl.receivedBytes / dl.totalBytes) * 100));
  }

  function syncBounds(): void {
    const visible = active && !overlayBlocking && store.snapshot.activeTabId !== null;
    if (!visible || !viewportEl) {
      store.setLayout({ x: 0, y: 0, width: 0, height: 0, visible: false });
      return;
    }
    const r = viewportEl.getBoundingClientRect();
    store.setLayout({ x: r.left, y: r.top, width: r.width, height: r.height, visible: r.width > 0 && r.height > 0 });
  }

  const layoutKey = $derived(
    `${active}:${overlayBlocking}:${store.findOpen}:${store.downloadsOpen}:${store.snapshot.activeTabId ?? ""}:${store.snapshot.downloads.length}`,
  );

  $effect(() => {
    if (!layoutKey) return;
    const raf = requestAnimationFrame(syncBounds);
    return () => cancelAnimationFrame(raf);
  });

  $effect(() => {
    const el = viewportEl;
    if (!el) return;
    const observer = new ResizeObserver(() => syncBounds());
    observer.observe(el);
    window.addEventListener("resize", syncBounds);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", syncBounds);
      store.setLayout({ x: 0, y: 0, width: 0, height: 0, visible: false });
    };
  });

  $effect(() => {
    if (!store.findOpen) return;
    const raf = requestAnimationFrame(() => {
      findInputEl?.focus();
      findInputEl?.select();
    });
    return () => cancelAnimationFrame(raf);
  });

  function handleShortcut(event: KeyboardEvent): void {
    if (!active || overlayBlocking) return;
    handleBrowserShortcut(event, { store, onNewTab, onCloseActiveTab });
  }
</script>

<svelte:window onkeydown={handleShortcut} />

<div class="flex min-h-0 flex-1 flex-col" data-embedded-surface>
  {#if store.findOpen}
    <div class="flex items-center gap-2 border-b border-border bg-muted/30 px-3 py-1.5">
      <input
        bind:this={findInputEl}
        value={store.findQuery}
        type="text"
        placeholder="Find in page"
        class="h-7 w-64 rounded-md border border-border bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
        oninput={(e) => store.runFind(e.currentTarget.value, true, false)}
        onkeydown={(e) => {
          if (e.key === "Escape") store.toggleFind(false);
          if (e.key === "Enter") store.runFind(store.findQuery, !e.shiftKey, true);
        }}
      />
      <span class="font-mono text-2xs text-muted-foreground">
        {store.findResult.activeMatchOrdinal} / {store.findResult.matches}
      </span>
      <button
        type="button"
        title="Previous match"
        class="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
        onclick={() => store.runFind(store.findQuery, false, true)}
      >
        <ChevronUp class="size-3.5" />
      </button>
      <button
        type="button"
        title="Next match"
        class="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
        onclick={() => store.runFind(store.findQuery, true, true)}
      >
        <ChevronDown class="size-3.5" />
      </button>
      <button
        type="button"
        title="Close find bar"
        class="ml-auto flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
        onclick={() => store.toggleFind(false)}
      >
        <X class="size-3.5" />
      </button>
    </div>
  {/if}

  {#if store.downloadsOpen}
    <div class="flex flex-col gap-1.5 border-b border-border bg-muted/20 px-3 py-2">
      <div class="flex items-center justify-between">
        <span class="text-xs font-medium text-foreground">Downloads</span>
        <div class="flex items-center gap-1.5">
          <button
            type="button"
            class="flex h-6 items-center gap-1 rounded-sm px-2 text-2xs text-muted-foreground hover:bg-accent hover:text-foreground"
            onclick={() => store.clearDownloads()}
          >
            <Trash2 class="size-3" />
            <span>Clear finished</span>
          </button>
          <button
            type="button"
            title="Close downloads"
            class="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
            onclick={() => store.toggleDownloads(false)}
          >
            <X class="size-3.5" />
          </button>
        </div>
      </div>
      {#if store.snapshot.downloads.length === 0}
        <p class="text-xs text-muted-foreground">No downloads yet.</p>
      {:else}
        <div class="flex max-h-36 flex-col gap-1 overflow-y-auto">
          {#each store.snapshot.downloads as dl (dl.id)}
            <div class="flex items-center gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs">
              <span class="min-w-0 flex-1 truncate text-foreground">{dl.filename}</span>
              {#if dl.status === "progressing" || dl.status === "paused"}
                <div class="h-1.5 w-24 overflow-hidden rounded-full bg-muted">
                  <div class="h-full bg-foreground" style={`width: ${downloadPct(dl)}%`}></div>
                </div>
              {/if}
              <span class="shrink-0 font-mono text-2xs text-muted-foreground">
                {dl.status === "progressing" ? `${downloadPct(dl)}%` : dl.status}, {formatBytes(dl.receivedBytes)}
              </span>
              {#if dl.status === "progressing"}
                <button
                  type="button"
                  title="Pause"
                  class="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                  onclick={() => store.downloadAction(dl.id, "pause")}
                >
                  <Pause class="size-3" />
                </button>
                <button
                  type="button"
                  title="Cancel"
                  class="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                  onclick={() => store.downloadAction(dl.id, "cancel")}
                >
                  <X class="size-3" />
                </button>
              {:else if dl.status === "paused"}
                <button
                  type="button"
                  title="Resume"
                  class="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                  onclick={() => store.downloadAction(dl.id, "resume")}
                >
                  <Play class="size-3" />
                </button>
                <button
                  type="button"
                  title="Cancel"
                  class="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                  onclick={() => store.downloadAction(dl.id, "cancel")}
                >
                  <X class="size-3" />
                </button>
              {:else if dl.status === "completed"}
                <button
                  type="button"
                  class="h-6 rounded-sm px-2 text-2xs text-foreground hover:bg-accent"
                  onclick={() => store.downloadAction(dl.id, "open")}
                >
                  Open
                </button>
                <button
                  type="button"
                  title="Reveal in Finder"
                  class="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
                  onclick={() => store.downloadAction(dl.id, "reveal")}
                >
                  <FolderOpen class="size-3" />
                </button>
              {/if}
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}

  <div bind:this={viewportEl} class="min-h-0 flex-1 bg-background">
    {#if store.snapshot.activeTabId === null}
      <div class="grid h-full place-items-center text-xs text-muted-foreground">
        <button
          type="button"
          class="rounded-md border border-border px-3 py-1.5 text-foreground hover:bg-accent"
          onclick={onNewTab}
        >
          Open a browser tab
        </button>
      </div>
    {/if}
  </div>
</div>
