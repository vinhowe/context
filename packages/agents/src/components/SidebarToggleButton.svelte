<script lang="ts">
  import PanelLeftClose from "@lucide/svelte/icons/panel-left-close";
  import PanelLeftOpen from "@lucide/svelte/icons/panel-left-open";

  import { copy, plain } from "../lib/copy";
  import { layout } from "../lib/layout.svelte";
  import { cn } from "../lib/utils";

  const { class: className = "" }: { class?: string } = $props();

  const open = $derived(layout.sidebarVisible);
  const label = $derived(plain(copy(open ? "agents.sidebar.collapse" : "agents.sidebar.expand")));
</script>

<button
  type="button"
  class={cn(
    "inline-flex size-7 shrink-0 items-center justify-center rounded-control text-muted-foreground transition-colors outline-none hover:bg-accent/60 hover:text-foreground",
    className,
  )}
  tabindex={-1}
  data-no-drag
  data-action="toggle-sidebar"
  aria-label={label}
  aria-expanded={open}
  title={label}
  onclick={() => layout.toggleSidebar()}
>
  {#if open}
    <PanelLeftClose class="size-4" strokeWidth={1.75} />
  {:else}
    <PanelLeftOpen class="size-4" strokeWidth={1.75} />
  {/if}
</button>
