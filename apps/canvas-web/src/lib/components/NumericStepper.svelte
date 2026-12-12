<script lang="ts">
  import ToolbarIconButton from "#lib/components/ToolbarIconButton.svelte";
  import { formatMixedNumber } from "#lib/selection-style";
  import type { MixedValue } from "#lib/wasm/types";
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";

  interface Props {
    decrementCopyId?: string;
    decrementLabel?: string;
    incrementCopyId?: string;
    incrementLabel?: string;
    value?: MixedValue<number>;
    valueProps?: HTMLAttributes<HTMLSpanElement>;
    onDecrement: () => void;
    onIncrement: () => void;
    children?: Snippet;
  }

  const {
    decrementCopyId,
    decrementLabel,
    incrementCopyId,
    incrementLabel,
    value,
    valueProps,
    onDecrement,
    onIncrement,
    children,
  }: Props = $props();
</script>

<ToolbarIconButton icon="minus" copyId={decrementCopyId} label={decrementLabel} onclick={onDecrement} />
{#if children}
  {@render children()}
{:else}
  <span
    {...valueProps}
    data-mixed={value === null ? "" : undefined}
    class="ui-trim inline-flex h-7 min-w-7 shrink-0 items-center justify-center px-1 text-xs tabular-nums text-muted-foreground"
  >
    <span>{formatMixedNumber(value ?? null)}</span>
  </span>
{/if}
<ToolbarIconButton icon="plus" copyId={incrementCopyId} label={incrementLabel} onclick={onIncrement} />
