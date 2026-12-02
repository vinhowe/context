<script lang="ts">
  import type { Snippet } from "svelte";

  import { cn } from "@context/ui";
  import { layout } from "../lib/layout.svelte";
  import HeaderNavControls from "./HeaderNavControls.svelte";

  const {
    class: className = "",
    leadingPadding,
    trailingPadding,
    children,
  }: {
    class?: string;
    leadingPadding?: string;
    trailingPadding?: string;
    children?: Snippet;
  } = $props();
</script>

<header
  class={cn(
    "drag-region flex h-(--topbar-height) shrink-0 items-center gap-2 border-b bg-background",
    trailingPadding ?? "pr-3 sm:pr-4",
    layout.mainHasLeadingChrome ? "topbar-leading-inset" : (leadingPadding ?? "pl-3 sm:pl-4"),
    className,
  )}
>
  {#if layout.mainHasLeadingChrome}
    <HeaderNavControls />
    {#if children}
      <span class="h-3.5 w-px shrink-0 bg-border/80" aria-hidden="true"></span>
    {/if}
  {/if}
  {@render children?.()}
</header>
