<script lang="ts">
  import PanelLeftClose from "@lucide/svelte/icons/panel-left-close";
  import PanelLeftOpen from "@lucide/svelte/icons/panel-left-open";

  import { Button } from "../lib/components/ui/button";
  import { copy, plain } from "../lib/copy";
  import { layout } from "../lib/layout.svelte";

  const { class: className = "" }: { class?: string } = $props();

  const open = $derived(layout.sidebarVisible);
  const label = $derived(plain(copy(open ? "agents.sidebar.collapse" : "agents.sidebar.expand")));
</script>

<Button
  variant="ghost"
  size="icon-xs"
  class={className}
  tabindex={-1}
  data-no-drag
  data-action="toggle-sidebar"
  aria-label={label}
  aria-expanded={open}
  title={label}
  onclick={() => layout.toggleSidebar()}
>
  {#if open}
    <PanelLeftClose />
  {:else}
    <PanelLeftOpen />
  {/if}
</Button>
