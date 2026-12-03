<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Tooltip } from "@context/ui";
  import type { Snippet } from "svelte";

  interface Props {
    label?: string;
    copyId?: string;
    shortcut?: string;
    side?: "top" | "bottom";
    align?: "center" | "start" | "end";
    disabled?: boolean;
    children: Snippet;
  }

  const { label, copyId, shortcut, side = "top", align = "center", disabled = false, children }: Props = $props();
</script>

{#snippet copyLabel()}
  {#if copyId}<Copy id={copyId} />{/if}
{/snippet}

<Tooltip {label} labelContent={copyId ? copyLabel : undefined} {shortcut} {side} {align} {disabled}>
  {@render children()}
</Tooltip>
