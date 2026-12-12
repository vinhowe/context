<script lang="ts">
  // Structural outline row layout: depth indent + hairline ancestor rails + leading `w-3` gutter mark + flexible body.
  // Top-aligns (`items-start`) so multi-line entries, editors, and collapsed prose always keep
  // their gutter mark anchored to line 1's font baseline via `GutterMark`.
  // When `capsule` is provided (named nodes), a soft concentric capsule (`-ml-1 pl-1 pr-1.5`) encloses
  // both `mark` and `capsule` so the bullet axis (`x = 6px`) and text axis (`x = 16px`) stay locked
  // while giving the bullet balanced left breathing room; dissolves into the row highlight when `selected`.
  import type { Snippet } from "svelte";
  import { INDENT } from "./outline";

  const {
    depth = 0,
    selected = false,
    mark,
    capsule,
    trailing,
    children,
  }: {
    depth?: number;
    selected?: boolean;
    mark: Snippet;
    capsule?: Snippet;
    trailing?: Snippet;
    children?: Snippet;
  } = $props();

  const rails = $derived(Array.from({ length: Math.max(0, depth) }, (_, i) => i));
</script>

{#if capsule}
  <div
    class="relative flex min-w-0 flex-1 flex-col self-stretch"
    style:padding-left={depth ? `${depth * INDENT}px` : undefined}
  >
    {#each rails as g (g)}
      <span
        aria-hidden="true"
        class="surface-indent-rail pointer-events-none absolute -top-0.5 -bottom-0.5 w-px"
        style:left="{g * INDENT + 5.5}px"
      ></span>
    {/each}
    <div class="flex min-w-0 flex-wrap items-center gap-1.5">
      <span
        class="-ml-1 inline-flex min-w-0 max-w-full items-start gap-1 rounded-sm py-px pr-1.5 pl-1 transition-colors {selected
          ? ''
          : 'bg-foreground/6'}"
      >
        {@render mark()}
        <span class="min-w-0 flex-1">{@render capsule()}</span>
      </span>
      {@render trailing?.()}
    </div>
    {#if children}
      <div class="min-w-0 pl-4">
        {@render children()}
      </div>
    {/if}
  </div>
{:else}
  <div
    class="relative flex min-w-0 flex-1 items-start gap-1 self-stretch"
    style:padding-left={depth ? `${depth * INDENT}px` : undefined}
  >
    {#each rails as g (g)}
      <span
        aria-hidden="true"
        class="surface-indent-rail pointer-events-none absolute -top-0.5 -bottom-0.5 w-px"
        style:left="{g * INDENT + 5.5}px"
      ></span>
    {/each}
    {@render mark()}
    <div class="min-w-0 flex-1">
      {@render children?.()}
    </div>
  </div>
{/if}
