<script lang="ts">
  // Out-of-flow hover action strip for outline-style sidebar rows.
  // Positioned absolutely over the right edge of a `relative` row so revealing
  // actions on hover can never alter row height, baseline alignment, or <GutterRow> width.
  import type { Snippet } from "svelte";
  import { cn } from "@context/ui";

  const {
    group = "default",
    selected = false,
    children,
  }: {
    /** Tailwind group name on the parent row (`group`, `group/row`, or `group/split`). */
    group?: "default" | "row" | "split";
    /** Matches the row's selection tint so the right-edge fade blends cleanly. */
    selected?: boolean;
    children: Snippet;
  } = $props();

  const revealClass = $derived(
    group === "row" ? "group-hover/row:flex" : group === "split" ? "group-hover/split:flex" : "group-hover:flex",
  );
</script>

<span
  data-row-action
  class={cn(
    "absolute top-0.5 right-0.5 z-10 hidden h-5 items-center rounded-r-control bg-linear-to-l to-transparent pr-0.5 pl-3",
    selected ? "from-sidebar-accent via-sidebar-accent/95" : "from-sidebar via-sidebar/95",
    revealClass,
  )}
>
  {@render children()}
</span>
