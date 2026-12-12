<script lang="ts">
  import { Button, Icon, Tooltip, cn } from "@context/ui";

  import { nav } from "../keys/nav.svelte";
  import type { Text as Shown } from "../lib/copy";
  import { isRequestCursor, requestCursorRing, type RequestOptionPill } from "../lib/requestCards";
  import Text from "./Text.svelte";

  const {
    label,
    items,
    disabled = false,
  }: { label?: Shown; items: readonly RequestOptionPill[]; disabled?: boolean } = $props();
</script>

{#snippet pillButton(item: RequestOptionPill)}
  {@const isDisabled = disabled || Boolean(item.disabled)}
  <Button
    size="sm"
    variant={item.selected ? "secondary" : "outline"}
    class={cn(item.selected && "border-foreground/40", requestCursorRing(item.entryId))}
    data-cursor={isRequestCursor(item.entryId)}
    tabindex={-1}
    disabled={isDisabled}
    onpointerdown={() => !isDisabled && nav.point("requests", item.entryId)}
    onclick={item.onSelect}
  >
    {#if item.selected}<Icon name="check" />{/if}
    {#if typeof item.label === "string"}{item.label}{:else}<Text text={item.label} />{/if}
  </Button>
{/snippet}

{#snippet pillRow()}
  <div class="flex flex-wrap gap-1.5">
    {#each items as item (item.key)}
      {#if item.tooltip !== undefined}
        <Tooltip label={item.tooltip} disabled={!item.tooltip} side="top">{@render pillButton(item)}</Tooltip>
      {:else}
        {@render pillButton(item)}
      {/if}
    {/each}
  </div>
{/snippet}

{#if label}
  <div class="flex flex-col gap-1">
    <span class="text-3xs font-medium tracking-wider text-muted-foreground uppercase"><Text text={label} /></span>
    {@render pillRow()}
  </div>
{:else}
  {@render pillRow()}
{/if}
