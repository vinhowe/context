<script lang="ts">
  // Structural outline row layout: depth indent + hairline ancestor rails + leading `w-3` gutter mark + flexible body.
  // Top-aligns (`items-start`) so multi-line entries, editors, and collapsed prose always keep
  // their gutter mark anchored to line 1's font baseline via `GutterMark`.
  import type { Snippet } from "svelte";
  import { INDENT } from "./indent";

  const {
    depth = 0,
    mark,
    children,
  }: {
    depth?: number;
    mark: Snippet;
    children: Snippet;
  } = $props();

  const rails = $derived(Array.from({ length: Math.max(0, depth) }, (_, i) => i));
</script>

<div
  class="relative flex min-w-0 flex-1 items-start gap-1"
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
    {@render children()}
  </div>
</div>
