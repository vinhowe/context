<script lang="ts">
  import { Icon } from "@context/ui";
  // The writing window (main/writing.ts): its tabs down the left, as Obsidian's are, each an entry
  // (WritingTab.svelte): what it's called, the threads it's in, and a dot while it has typing not
  // saved yet. A click brings one to the front, its × closes it; the keys are main's (⌃⇥, ⌘1–9,
  // ⌘W, ⌘⇧T) and vim's (gt, gT). The window's buttons sit over the top of the tabs.
  import { onMount } from "svelte";
  import { Copy, DevOverlay, setCopyStore } from "@context/dev-review";
  import type { WriteTabs } from "$shared/ipc";
  import { titleOf } from "$shared/model";
  import { copyPlain, copyStore } from "../copy";
  import { createSidebarReviewTransport } from "../review";
  import { store } from "../store.svelte";
  import { track } from "../track";
  import { used } from "../usage";
  import WritingTab from "./WritingTab.svelte";

  const reviewTransport = createSidebarReviewTransport();
  setCopyStore(copyStore);

  let shown = $state<WriteTabs>({ tabs: [], active: null });
  /** Which tabs have typing not saved yet. */
  let dirty = $state<Record<string, boolean>>({});
  /** How each tab closes (it saves first; not state: nothing's drawn from it). */
  const closers: Record<string, () => Promise<void>> = {};

  const rows = $derived.by(() => {
    track(store.rev);
    return shown.tabs.map((id) => {
      const e = store.model.get(id);
      const threads = e ? [...e.filings.keys()].map((t) => titleOf(store.model.get(t))) : [];
      const title = e ? titleOf(e) : "";
      return { id, title, untitled: title === "", threads };
    });
  });

  $effect(() => {
    const active = rows.find((r) => r.id === shown.active);
    document.title = active
      ? active.untitled
        ? copyPlain("sidebar.writing.untitled")
        : active.title
      : copyPlain("sidebar.writing.window_title");
  });

  /** ⌘W from main, or a tab's ×: that tab saves and goes. */
  function close(id: string, via: string): void {
    used("write.tab-close", via);
    void closers[id]?.();
  }

  onMount(() => {
    void store.init();
    window.sidebar.onWritingTabs((t) => {
      shown = t;
      dirty = Object.fromEntries(Object.entries(dirty).filter(([id]) => t.tabs.includes(id)));
    });
    window.sidebar.onWritingCloseTab((id) => {
      close(id, "⌘W");
    });
  });
</script>

<div class="flex h-screen bg-background text-foreground">
  <nav class="flex w-56 shrink-0 flex-col border-r border-border bg-sidebar text-sidebar-foreground">
    <!-- Room for the window's buttons, and dragged from. -->
    <div class="drag h-10 shrink-0"></div>
    <div class="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
      {#each rows as r (r.id)}
        {@const front = r.id === shown.active}
        <div
          class="group flex items-start gap-1 rounded-md px-2 py-1 {front
            ? 'bg-accent text-foreground'
            : 'text-foreground/75 hover:bg-muted/60'}"
        >
          <button
            type="button"
            role="tab"
            tabindex={-1}
            aria-selected={front}
            class="flex min-w-0 flex-1 cursor-default items-start gap-1 text-left"
            onclick={() => {
              used("write.tab", "click");
              window.sidebar.writingTab({ entry: r.id });
            }}
          >
            <div class="min-w-0 flex-1">
              <div class="truncate text-[0.8125rem] leading-5">
                {#if r.untitled}<Copy id="sidebar.writing.untitled" />{:else}{r.title}{/if}
              </div>
              <div class="truncate text-[0.6875rem] leading-4 text-muted-foreground">
                {#if r.threads.length}{r.threads.join(", ")}{:else}<Copy id="sidebar.writing.no_thread" />{/if}
              </div>
            </div>
            {#if dirty[r.id]}<span
                class="mt-2 size-1.5 shrink-0 rounded-full bg-muted-foreground/70"
                title={copyPlain("sidebar.writing.dirty_title")}
              ></span>{/if}
          </button>
          <button
            type="button"
            class="mt-0.5 shrink-0 rounded-sm p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-muted hover:text-foreground"
            title={copyPlain("sidebar.writing.close_title")}
            onclick={() => close(r.id, "click")}
          >
            <Icon name="x" class="size-3" />
          </button>
        </div>
      {/each}
    </div>
  </nav>
  <div class="min-w-0 flex-1">
    {#each shown.tabs as id (id)}
      <WritingTab
        entry={id}
        active={id === shown.active}
        ondirty={(d: boolean) => {
          if (dirty[id] !== d) dirty = { ...dirty, [id]: d };
        }}
        onclose={(fn: () => Promise<void>) => {
          closers[id] = fn;
        }}
      />
    {/each}
  </div>
  <DevOverlay app="sidebar-writing" transport={reviewTransport} anchor="bottom-right" offset={{ x: 10, y: 10 }} />
</div>

<style>
  .drag {
    -webkit-app-region: drag;
    user-select: none;
  }
</style>
