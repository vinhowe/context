<script lang="ts">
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
  let prevBlocking = false;

  const HIDDEN_LAYOUT = { x: 0, y: 0, rightInset: 0, bottomInset: 0, width: 0, height: 0, visible: false } as const;
  const BACKDROP_WAIT_MS = 35;

  function syncBounds(): void {
    const visible = active && !overlayBlocking && store.snapshot.activeTabId !== null;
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
    });
  }

  const layoutKey = $derived(`${active}:${overlayBlocking}:${store.findOpen}:${store.snapshot.activeTabId ?? ""}`);

  $effect(() => {
    if (!layoutKey) return;
    if (!active) store.closeOverlay();
    if (active && overlayBlocking && !prevBlocking) {
      prevBlocking = true;
      store.closeOverlay();
      let hidden = false;
      const hideNow = () => {
        if (hidden) return;
        hidden = true;
        window.clearTimeout(timer);
        syncBounds();
      };
      const timer = window.setTimeout(hideNow, BACKDROP_WAIT_MS);
      void store.captureBackdrop().finally(hideNow);
      return () => window.clearTimeout(timer);
    }
    if (!overlayBlocking) store.clearBackdrop();
    const raf = requestAnimationFrame(syncBounds);
    prevBlocking = overlayBlocking;
    return () => cancelAnimationFrame(raf);
  });

  $effect(() => {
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
    if (!store.findOpen) return;
    const raf = requestAnimationFrame(() => {
      findInputEl?.focus();
      findInputEl?.select();
    });
    return () => cancelAnimationFrame(raf);
  });

  function handleShortcut(event: KeyboardEvent): void {
    if (!active || overlayBlocking) return;
    handleBrowserShortcut(event, { store, onReopenTab, onCloseActiveTab });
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

  <div bind:this={viewportEl} class="relative min-h-0 flex-1 overflow-hidden bg-background">
    {#if overlayBlocking && store.backdrop}
      <img src={store.backdrop} alt="" class="pointer-events-none size-full object-cover object-top" />
    {:else if store.snapshot.activeTabId === null}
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
