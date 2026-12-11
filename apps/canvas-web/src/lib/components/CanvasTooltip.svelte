<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Tooltip } from "@context/ui";
  import type { Snippet } from "svelte";

  interface Props {
    label?: string | undefined;
    copyId?: string | undefined;
    shortcut?: string | undefined;
    side?: "top" | "bottom";
    align?: "center" | "start" | "end";
    disabled?: boolean;
    toggleOnClick?: boolean;
    tooltipClass?: string | undefined;
    content?: Snippet | undefined;
    children: Snippet;
  }

  const {
    label,
    copyId,
    shortcut,
    side = "top",
    align = "center",
    disabled = false,
    toggleOnClick = false,
    tooltipClass,
    content,
    children,
  }: Props = $props();
</script>

{#snippet copyLabel()}
  {#if copyId}<Copy id={copyId} />{/if}
{/snippet}

<Tooltip
  {label}
  labelContent={copyId ? copyLabel : undefined}
  {shortcut}
  {side}
  {align}
  {disabled}
  {toggleOnClick}
  {tooltipClass}
  {content}
>
  {@render children()}
</Tooltip>
