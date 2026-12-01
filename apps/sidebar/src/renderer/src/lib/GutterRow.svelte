<script lang="ts">
  // Structural outline row layout: depth indent + leading `w-3` gutter mark + flexible body.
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
</script>

<div class="flex min-w-0 flex-1 items-start gap-1" style:padding-left={depth ? `${depth * INDENT}px` : undefined}>
  {@render mark()}
  <div class="min-w-0 flex-1">
    {@render children()}
  </div>
</div>
