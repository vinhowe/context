<script lang="ts">
  // A row's bullet, as an outliner's: every row has one, in the same column, so text lines up
  // whether or not it holds anything. A folded thread with something in it: the dot ringed. On a
  // thread, a click opens or folds it (as l and h do). The selected row's bullet is the mark that
  // it's selected (larger; the accent while the sidebar has the keyboard), as outliners do, rather
  // than a bar in the margin.
  import { tally } from "./tally";

  const {
    folded,
    mark,
    ontoggle,
  }: { folded: boolean; mark?: "focused" | "selected" | undefined; ontoggle?: () => void } = $props();
  const dotTone = $derived(
    mark === "focused"
      ? `size-[7px] bg-primary ${folded ? "ring-[3px] ring-primary/30" : ""}`
      : mark === "selected"
        ? `size-[7px] bg-foreground/60 ${folded ? "ring-[3px] ring-muted-foreground/30" : ""}`
        : `size-[5px] bg-muted-foreground/70 ${folded ? "ring-[3px] ring-muted-foreground/25" : ""}`,
  );
</script>

{#snippet dot()}
  <span class="rounded-full {dotTone}"></span>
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
