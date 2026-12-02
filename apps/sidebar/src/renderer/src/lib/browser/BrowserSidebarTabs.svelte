<script lang="ts">
  import Globe from "@lucide/svelte/icons/globe";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import Plus from "@lucide/svelte/icons/plus";
  import Puzzle from "@lucide/svelte/icons/puzzle";
  import X from "@lucide/svelte/icons/x";
  import type { BrowserStore } from "./browser.svelte";

  const {
    store,
    browserActive,
    extensionsActive,
    onSelectTab,
    onNewTab,
    onCloseTab,
    onOpenExtensions,
  }: {
    store: BrowserStore;
    browserActive: boolean;
    extensionsActive: boolean;
    onSelectTab: (id: number) => void;
    onNewTab: () => void;
    onCloseTab: (id: number) => void;
    onOpenExtensions: () => void;
  } = $props();

  const errorCount = $derived(store.extensionErrorCount);
  const extCount = $derived(store.snapshot.extensions.length);
</script>

<div class="mt-1 flex flex-col gap-1 border-t border-border pt-1.5" data-browser-sidebar-tabs>
  {#each store.snapshot.tabs as tab (tab.id)}
    {@const selected = browserActive && store.snapshot.activeTabId === tab.id}
    <div
      class="group flex h-8 w-full items-center gap-1.5 rounded-md px-2 text-xs transition-colors {selected
        ? 'bg-secondary text-secondary-foreground'
        : 'text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'}"
    >
      <button
        type="button"
        tabindex={-1}
        class="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        title={tab.url || tab.title}
        onclick={() => onSelectTab(tab.id)}
      >
        {#if tab.loading}
          <LoaderCircle class="size-3.5 shrink-0 animate-spin text-muted-foreground" />
        {:else if tab.favicon}
          <img src={tab.favicon} alt="" class="size-3.5 shrink-0 rounded-xs object-contain" />
        {:else}
          <Globe class="size-3.5 shrink-0 text-muted-foreground" />
        {/if}
        <span class="truncate">{tab.title || tab.url || "New tab"}</span>
      </button>
      <button
        type="button"
        tabindex={-1}
        aria-label="Close tab"
        title="Close tab"
        class="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 hover:bg-accent hover:text-foreground {selected
          ? 'opacity-70'
          : ''}"
        onclick={(e) => {
          e.stopPropagation();
          onCloseTab(tab.id);
        }}
      >
        <X class="size-3" />
      </button>
    </div>
  {/each}

  <div class="flex items-center gap-1">
    <button
      type="button"
      tabindex={-1}
      data-action="new-browser-tab"
      class="flex h-8 flex-1 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
      onclick={onNewTab}
    >
      <Plus class="size-3.5 shrink-0" />
      <span class="truncate">New browser tab</span>
    </button>
    <button
      type="button"
      tabindex={-1}
      data-action="open-extensions"
      title="Extensions & Debug"
      class="flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs transition-colors {extensionsActive
        ? 'bg-secondary text-secondary-foreground'
        : 'text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'}"
      onclick={onOpenExtensions}
    >
      <Puzzle class="size-3.5 shrink-0" />
      {#if errorCount > 0}
        <span class="rounded bg-destructive/15 px-1 font-mono text-2xs text-destructive">{errorCount}</span>
      {:else if extCount > 0}
        <span class="font-mono text-2xs text-muted-foreground">{extCount}</span>
      {/if}
    </button>
  </div>
</div>
