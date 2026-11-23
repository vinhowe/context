<script lang="ts">
  // A row's bullet, as an outliner's: every row has one, in the same column, so text lines up
  // whether or not it holds anything. A folded thread with something in it: the dot ringed. On a
  // thread, a click opens or folds it (as l and h do).
  import { tally } from "./tally";

  const { folded, ontoggle }: { folded: boolean; ontoggle?: () => void } = $props();
</script>

{#snippet dot()}
  <span class="size-[5px] rounded-full bg-muted-foreground/70 {folded ? 'ring-[3px] ring-muted-foreground/25' : ''}"
  ></span>
{/snippet}

{#if ontoggle}
  <button
    class="flex h-lh w-3 shrink-0 items-center justify-center self-start"
    title="l / h to open and fold"
    use:tally={"fold.toggle"}
    onclick={(e) => {
      e.stopPropagation();
      ontoggle();
    }}>{@render dot()}</button
  >
{:else}
  <span class="flex h-lh w-3 shrink-0 items-center justify-center self-start">{@render dot()}</span>
{/if}
