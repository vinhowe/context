<script lang="ts">
  import PanelLeft from "@lucide/svelte/icons/panel-left";

  import { cn } from "@context/ui";
  import { copy, plain } from "../lib/copy";
  import { layout } from "../lib/layout.svelte";

  const { class: className = "" }: { class?: string } = $props();

  const open = $derived(layout.sidebarVisible);
  const label = $derived(plain(copy(open ? "agents.sidebar.collapse" : "agents.sidebar.expand")));
</script>

<button
  type="button"
  class={cn(
    "inline-flex size-6 shrink-0 items-center justify-center rounded-control text-muted-foreground transition-colors outline-none hover:bg-accent/60 hover:text-foreground",
    className,
  )}
  tabindex={-1}
  data-no-drag
  data-action="toggle-sidebar"
  aria-label={label}
  aria-expanded={open}
  onclick={() => layout.toggleSidebar()}
>
  <PanelLeft class="size-3.5" strokeWidth={1.75} />
</button>
