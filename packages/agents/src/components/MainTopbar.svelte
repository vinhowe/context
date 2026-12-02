<script lang="ts">
  import type { Snippet } from "svelte";

  import { layout } from "../lib/layout.svelte";
  import { cn } from "@context/ui";
  import ConnectionDot from "./ConnectionDot.svelte";
  import SidebarToggleButton from "./SidebarToggleButton.svelte";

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
    <SidebarToggleButton class="shrink-0" />
  {/if}
  {#if !layout.sidebarVisible}
    <ConnectionDot />
  {/if}
  {@render children?.()}
</header>
