<script lang="ts">
  import { Icon } from "@context/ui";

  import type { IssueAppId } from "../lib/issueApps";

  const { id, class: className = "size-3 shrink-0" }: { id: IssueAppId; class?: string | undefined } = $props();
</script>

{#if id === "agents"}
  <Icon name="bot" class={className} />
{:else if id === "sidebar"}
  <Icon name="panel-left" class={className} />
{:else if id === "canvas"}
  <Icon name="pen" class={className} />
{:else if id === "canvas-ipad"}
  <Icon name="tablet" class={className} />
{:else}
  <Icon name="network" class={className} />
{/if}
