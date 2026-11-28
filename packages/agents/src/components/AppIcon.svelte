<script lang="ts">
  import Bot from "@lucide/svelte/icons/bot";
  import Network from "@lucide/svelte/icons/network";
  import PanelLeft from "@lucide/svelte/icons/panel-left";
  import PenTool from "@lucide/svelte/icons/pen-tool";
  import Tablet from "@lucide/svelte/icons/tablet";

  import type { IssueAppId } from "../lib/issueApps";

  const { id, class: className = "size-3 shrink-0" }: { id: IssueAppId; class?: string | undefined } = $props();
</script>

{#if id === "agents"}
  <Bot class={className} />
{:else if id === "sidebar"}
  <PanelLeft class={className} />
{:else if id === "canvas"}
  <PenTool class={className} />
{:else if id === "canvas-ipad"}
  <Tablet class={className} />
{:else}
  <Network class={className} />
{/if}
