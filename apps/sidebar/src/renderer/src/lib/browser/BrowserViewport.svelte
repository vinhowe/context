<script lang="ts">
  import { Copy } from "@context/dev-review";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ChevronUp from "@lucide/svelte/icons/chevron-up";
  import X from "@lucide/svelte/icons/x";
  import { onResize } from "../resize";
  import type { BrowserStore } from "./browser.svelte";
  import { handleBrowserShortcut } from "./shortcuts";

  const {
    store,
    active,
    overlayBlocking,
    onNewTab,
    onReopenTab,
    onCloseActiveTab,
  }: {
    store: BrowserStore;
    active: boolean;
    overlayBlocking: boolean;
    onNewTab: () => void;
    onReopenTab: () => void;
    onCloseActiveTab: () => void;
  } = $props();

  let viewportEl = $state<HTMLDivElement | null>(null);
  let findInputEl = $state<HTMLInputElement | null>(null);

  const HIDDEN_LAYOUT = {
    x: 0,
    y: 0,
    rightInset: 0,
    bottomInset: 0,
    width: 0,
    height: 0,
    visible: false,
    shellOnTop: false,
  } as const;

  const shellOnTop = $derived(overlayBlocking || store.overlay.kind !== "none");

  function syncBounds(): void {
    const visible = active && store.snapshot.activeTabId !== null;
    if (!visible || !viewportEl) {
      store.setLayout(HIDDEN_LAYOUT);
      return;
    }
    const r = viewportEl.getBoundingClientRect();
    store.setLayout({
      x: r.left,
      y: r.top,
      rightInset: Math.max(0, window.innerWidth - r.right),
      bottomInset: Math.max(0, window.innerHeight - r.bottom),
      width: r.width,
      height: r.height,
      visible: r.width > 0 && r.height > 0,
      shellOnTop,
    });
  }

  const layoutKey = $derived(
    `${active}:${shellOnTop}:${store.findOpen}:${Boolean(store.activeTab?.crashed)}:${store.snapshot.activeTabId ?? ""}`,
  );

  // invariant-ignore: no-unreasoned-effect -- syncs BaseWindow child WebContentsView bounds and z-order on overlay/route changes
  $effect(() => {
    if (!layoutKey) return;
    if (!active || overlayBlocking) store.closeOverlay();
    syncBounds();
    const raf = requestAnimationFrame(syncBounds);
    return () => cancelAnimationFrame(raf);
  });

  $effect(() => {
    // Track viewport container geometry changes (sidebar toggle, window resize, find bar) to keep WebContentsView aligned.
    const el = viewportEl;
    if (!el) return;
    const stopResize = onResize(el, syncBounds);
    window.addEventListener("resize", syncBounds);
    return () => {
      stopResize();
      window.removeEventListener("resize", syncBounds);
      store.setLayout(HIDDEN_LAYOUT);
    };
  });

  $effect(() => {
    // Focus and select the find-in-page input whenever the find bar opens.
    if (!store.findOpen) return;
    const raf = requestAnimationFrame(() => {
      findInputEl?.focus();
      findInputEl?.select();
    });
    return () => cancelAnimationFrame(raf);
  });

  function handleShortcut(event: KeyboardEvent): void {
    if (!active || shellOnTop) return;
    handleBrowserShortcut(event, { store, onReopenTab, onCloseActiveTab });
  }
</script>

<svelte:window onkeydown={handleShortcut} />

<div class="flex min-h-0 flex-1 flex-col" data-embedded-surface>
  {#if store.activeTab?.crashed}
    <div class="flex items-center justify-between gap-2 border-b border-border bg-background px-3 py-1.5 text-xs">
      <span class="text-muted-foreground"><Copy id="browser.tab.crashed" /></span>
      <button
        type="button"
        class="h-6 rounded-md border border-border px-2.5 text-xs text-foreground hover:bg-accent"
        onclick={() => store.nav("reload")}
      >
        <Copy id="browser.tab.reload" />
      </button>
    </div>
  {/if}
  {#if store.findOpen}
    <div class="flex items-center gap-2 border-b border-border bg-background px-3 py-1.5">
      <input
        bind:this={findInputEl}
        value={store.findQuery}
        type="text"
        placeholder="Find in page"
        class="h-7 w-64 rounded-md border border-border bg-muted/40 px-2.5 text-xs text-foreground outline-none focus:border-ring focus:bg-background"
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

  <div
    bind:this={viewportEl}
    class="relative min-h-0 flex-1 overflow-hidden {store.snapshot.activeTabId === null
      ? 'bg-background'
      : 'bg-transparent'}"
  >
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
