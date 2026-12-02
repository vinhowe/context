<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, cn } from "@context/ui";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ChevronUp from "@lucide/svelte/icons/chevron-up";
  import Globe from "@lucide/svelte/icons/globe";
  import Plus from "@lucide/svelte/icons/plus";
  import RotateCw from "@lucide/svelte/icons/rotate-cw";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import X from "@lucide/svelte/icons/x";
  import { copyPlain, draftPlaceholder } from "../copy";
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

  // invariant-ignore: no-unreasoned-effect -- tracks viewport resize geometry to keep BaseWindow child WebContentsView aligned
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

  // invariant-ignore: no-unreasoned-effect -- focuses and selects find input whenever the find bar opens
  $effect(() => {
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
    <div
      role="alert"
      class="flex items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5 text-xs"
    >
      <div class="flex min-w-0 items-center gap-2 text-muted-foreground">
        <TriangleAlert class="size-3.5 shrink-0 text-destructive" />
        <span class="truncate"><Copy id="browser.tab.crashed" /></span>
      </div>
      <Button variant="outline" size="sm" onclick={() => store.nav("reload")}>
        <RotateCw />
        <Copy id="browser.tab.reload" />
      </Button>
    </div>
  {/if}
  {#if store.findOpen}
    <div class="flex items-center gap-1.5 border-b border-border bg-surface px-3 py-1.5">
      <input
        bind:this={findInputEl}
        value={store.findQuery}
        type="text"
        aria-label={copyPlain("browser.find.placeholder")}
        placeholder={copyPlain("browser.find.placeholder")}
        class={cn(
          "h-7 w-64 rounded-control border border-border bg-muted/40 px-2.5 text-xs text-foreground transition-colors outline-none placeholder:text-muted-foreground focus:border-ring focus:bg-background focus:ring-2 focus:ring-ring/30 dark:bg-input/30",
          draftPlaceholder("browser.find.placeholder"),
        )}
        oninput={(e) => store.runFind(e.currentTarget.value, true, false)}
        onkeydown={(e) => {
          if (e.key === "Escape") store.toggleFind(false);
          if (e.key === "Enter") store.runFind(store.findQuery, !e.shiftKey, true);
        }}
      />
      <span class="min-w-10 text-center text-2xs text-muted-foreground tabular-nums">
        {store.findResult.activeMatchOrdinal} / {store.findResult.matches}
      </span>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={copyPlain("browser.find.previous")}
        class="text-muted-foreground"
        onclick={() => store.runFind(store.findQuery, false, true)}
      >
        <ChevronUp class="size-3.5" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={copyPlain("browser.find.next")}
        class="text-muted-foreground"
        onclick={() => store.runFind(store.findQuery, true, true)}
      >
        <ChevronDown class="size-3.5" />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={copyPlain("browser.find.close")}
        class="ml-auto text-muted-foreground"
        onclick={() => store.toggleFind(false)}
      >
        <X class="size-3.5" />
      </Button>
    </div>
  {/if}

  <div
    bind:this={viewportEl}
    class={cn(
      "relative min-h-0 flex-1 overflow-hidden",
      store.snapshot.activeTabId === null ? "bg-background" : "bg-transparent",
    )}
  >
    {#if store.snapshot.activeTabId === null}
      <div class="grid h-full place-items-center p-6">
        <div class="flex flex-col items-center gap-2.5 text-center">
          <Globe class="size-5 text-muted-foreground" />
          <p class="text-xs text-muted-foreground">
            <Copy id="browser.viewport.empty_title" />
          </p>
          <Button variant="outline" size="default" onclick={onNewTab}>
            <Plus />
            <Copy id="browser.viewport.open_tab" />
          </Button>
        </div>
      </div>
    {/if}
  </div>
</div>
