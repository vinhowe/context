<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, cn } from "@context/ui";
  import { copyPlain } from "../copy";
  import type { BrowserStore } from "./browser.svelte";
  import BrowserTabFavicon from "./BrowserTabFavicon.svelte";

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

  const extCount = $derived(store.snapshot.extensions.length);
</script>

<div class="mt-1 flex flex-col gap-1 border-t border-sidebar-border pt-1.5" data-browser-sidebar-tabs>
  {#each store.snapshot.tabs as tab (tab.id)}
    {@const selected = browserActive && store.snapshot.activeTabId === tab.id}
    <div
      class={cn(
        "group flex h-7 w-full items-center gap-1 rounded-control px-1.5 text-xs transition-colors",
        selected
          ? "bg-secondary font-medium text-secondary-foreground"
          : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
      )}
      role="presentation"
      oncontextmenu={(e) => {
        e.preventDefault();
        store.openTabMenu(tab.id);
      }}
      onauxclick={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          onCloseTab(tab.id);
        }
      }}
    >
      <button
        type="button"
        tabindex={-1}
        aria-current={selected ? "page" : undefined}
        class="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm px-0.5 text-left outline-none"
        onclick={() => onSelectTab(tab.id)}
      >
        {#if tab.loading}
          <Icon name="loader" class="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
        {:else if tab.favicon}
          <BrowserTabFavicon src={tab.favicon} />
        {:else}
          <Icon name="globe" class="size-3.5 shrink-0 text-muted-foreground" />
        {/if}
        <span class="truncate">
          {#if tab.title || tab.url}
            {tab.title || tab.url}
          {:else}
            <Copy id="browser.sidebar.untitled_tab" />
          {/if}
        </span>
      </button>
      {#if tab.audible || tab.muted}
        <Button
          variant="ghost"
          size="icon-xs"
          tabindex={-1}
          aria-label={copyPlain(tab.muted ? "browser.sidebar.unmute_tab" : "browser.sidebar.mute_tab")}
          onclick={(e: MouseEvent) => {
            e.stopPropagation();
            store.toggleMute(tab.id);
          }}
        >
          {#if tab.muted}
            <Icon name="volume-off" class="size-3" />
          {:else}
            <Icon name="volume" class="size-3" />
          {/if}
        </Button>
      {/if}
      <Button
        variant="ghost"
        size="icon-xs"
        tabindex={-1}
        aria-label={copyPlain("browser.sidebar.close_tab")}
        class={cn("opacity-0 transition-opacity group-hover:opacity-100", selected && "opacity-70")}
        onclick={(e: MouseEvent) => {
          e.stopPropagation();
          onCloseTab(tab.id);
        }}
      >
        <Icon name="x" class="size-3" />
      </Button>
    </div>
  {/each}

  <div class="flex items-center gap-1">
    <Button
      variant="ghost"
      size="sm"
      tabindex={-1}
      data-action="new-browser-tab"
      class="min-w-0 flex-1 justify-start text-muted-foreground"
      onclick={onNewTab}
    >
      <Icon name="plus" />
      <span class="truncate"><Copy id="browser.sidebar.new_tab" /></span>
    </Button>
    <Button
      variant={extensionsActive ? "secondary" : "ghost"}
      size={extCount > 0 ? "sm" : "icon-sm"}
      tabindex={-1}
      data-action="open-extensions"
      aria-current={extensionsActive ? "page" : undefined}
      aria-label={copyPlain("browser.sidebar.extensions")}
      class={cn("tabular-nums", !extensionsActive && "text-muted-foreground")}
      onclick={onOpenExtensions}
    >
      <Icon name="puzzle" />
      {#if extCount > 0}
        <span class="text-2xs text-muted-foreground">{extCount}</span>
      {/if}
    </Button>
  </div>
</div>
