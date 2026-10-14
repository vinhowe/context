<script lang="ts">
  // One pane of Context's side panel, from the sidebar's own parts (apps/sidebar: App.svelte lays
  // out the same ones): the place's name, its log (Outline), and in the pane you write in, the entry
  // box (Composer). The mode line (in ui.bare, just the mode, messages, keys and sync) shows only
  // while the pane has the keyboard, or has something to say. No header, finder, switcher or help:
  // a pane is held in one place, and there's nowhere else for them to take you.
  import { onMount } from "svelte";
  import { onKeydown } from "$lib/bindings";
  import { connect } from "$lib/signals";
  import { ui } from "$lib/ui.svelte";
  import Composer from "$lib/Composer.svelte";
  import ModeLine from "$lib/ModeLine.svelte";
  import Outline from "$lib/Outline.svelte";

  const { name, writes }: { name: string; writes: boolean } = $props();

  onMount(connect);
</script>

<svelte:window onkeydown={onKeydown} />

<div
  bind:this={ui.root}
  tabindex="-1"
  class="relative flex h-screen flex-col bg-sidebar text-xs/relaxed text-sidebar-foreground outline-none select-none"
>
  <div class="shrink-0 px-2 pt-1.5 pb-1 text-sm font-semibold">{name}</div>
  <Outline />
  {#if writes}<Composer />{/if}
  {#if ui.windowFocused || ui.message !== null || ui.overlay?.kind === "command"}<ModeLine />{/if}
</div>
