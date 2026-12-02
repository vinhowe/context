<script lang="ts">
  import ArrowLeft from "@lucide/svelte/icons/arrow-left";
  import ArrowRight from "@lucide/svelte/icons/arrow-right";
  import Search from "@lucide/svelte/icons/search";

  import { Kbd, cn } from "@context/ui";
  import { copy, plain } from "../lib/copy";
  import { mruStore } from "../lib/mru.svelte";
  import { route } from "../lib/route.svelte";
  import SidebarToggleButton from "./SidebarToggleButton.svelte";
  import Text from "./Text.svelte";

  const {
    expandSearch = false,
    onExit,
  }: {
    expandSearch?: boolean | undefined;
    onExit?: (() => void) | undefined;
  } = $props();

  const backLabel = $derived(plain(copy("agents.header.back")));
  const forwardLabel = $derived(plain(copy("agents.header.forward")));
  const searchLabel = $derived(plain(copy("agents.header.search")));
  const exitLabel = $derived(plain(copy("agents.keys.exit")));
</script>

<div data-no-drag class={cn("flex items-center gap-1", expandSearch ? "min-w-0 flex-1" : "shrink-0")}>
  <div class="flex shrink-0 items-center gap-0.5">
    <SidebarToggleButton />
    {#if onExit}
      <button
        type="button"
        tabindex={-1}
        data-action="exit-agents"
        aria-label={exitLabel}
        onclick={onExit}
        class="inline-flex size-6 shrink-0 items-center justify-center rounded-control text-muted-foreground transition-colors outline-none hover:bg-accent/60 hover:text-foreground"
      >
        <ArrowLeft class="size-3.5" strokeWidth={1.75} />
      </button>
    {/if}
    <button
      type="button"
      tabindex={-1}
      data-action="nav-back"
      aria-label={backLabel}
      disabled={!route.canGoBack}
      onclick={() => route.goBack()}
      class="inline-flex size-6 shrink-0 items-center justify-center rounded-control text-muted-foreground transition-colors outline-none hover:bg-accent/60 hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
    >
      <ArrowLeft class="size-3.5" strokeWidth={1.75} />
    </button>
    <button
      type="button"
      tabindex={-1}
      data-action="nav-forward"
      aria-label={forwardLabel}
      disabled={!route.canGoForward}
      onclick={() => route.goForward()}
      class="inline-flex size-6 shrink-0 items-center justify-center rounded-control text-muted-foreground transition-colors outline-none hover:bg-accent/60 hover:text-foreground disabled:pointer-events-none disabled:opacity-35"
    >
      <ArrowRight class="size-3.5" strokeWidth={1.75} />
    </button>
  </div>
  <div class={cn("flex items-center", expandSearch ? "@container min-w-0 flex-1" : "shrink-0")}>
    <button
      type="button"
      tabindex={-1}
      data-action="open-search"
      aria-label={searchLabel}
      onclick={() => mruStore.openQuick()}
      class={cn(
        "ui-trim inline-flex h-6 min-w-6 items-center gap-1.5 rounded-control border border-border/75 bg-muted/40 px-1.5 text-2xs text-muted-foreground transition-colors outline-none hover:bg-accent/60 hover:text-foreground",
        expandSearch ? "w-full min-w-0 justify-between" : "shrink-0",
      )}
    >
      <span class="flex min-w-0 items-center gap-1">
        <Search class="size-3 shrink-0" strokeWidth={1.75} />
        <span class={cn("truncate", !expandSearch && "hidden @[30rem]:inline")}>
          <Text text={copy("agents.header.search")} />
        </span>
      </span>
      <Kbd class={cn("hidden", expandSearch ? "@[6.5rem]:inline-flex" : "@[44rem]:inline-flex")}>⌘K</Kbd>
    </button>
  </div>
</div>
