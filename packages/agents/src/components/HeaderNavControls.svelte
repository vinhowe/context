<script lang="ts">
  import { Icon } from "@context/ui";
  import { copy, plain } from "../lib/copy";
  import { mruStore } from "../lib/mru.svelte";
  import { route } from "../lib/route.svelte";
  import SidebarToggleButton from "./SidebarToggleButton.svelte";

  const {
    onExit,
  }: {
    onExit?: (() => void) | undefined;
  } = $props();

  const backLabel = $derived(plain(copy("agents.header.back")));
  const forwardLabel = $derived(plain(copy("agents.header.forward")));
  const searchLabel = $derived(plain(copy("agents.header.search")));
  const exitLabel = $derived(plain(copy("agents.keys.exit")));
</script>

<div data-no-drag class="flex shrink-0 items-center gap-0.5">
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
      <Icon name="arrow-left" class="size-3.5" strokeWidth={1.75} />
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
    <Icon name="arrow-left" class="size-3.5" strokeWidth={1.75} />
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
    <Icon name="arrow-right" class="size-3.5" strokeWidth={1.75} />
  </button>
  <button
    type="button"
    tabindex={-1}
    data-action="open-search"
    aria-label={searchLabel}
    onclick={() => mruStore.openQuick()}
    class="inline-flex size-6 shrink-0 items-center justify-center rounded-control text-muted-foreground transition-colors outline-none hover:bg-accent/60 hover:text-foreground"
  >
    <Icon name="search" class="size-3.5" strokeWidth={1.75} />
  </button>
</div>
