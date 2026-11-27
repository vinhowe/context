<script lang="ts">
  // One pane of Context's side panel, from the sidebar's own parts (apps/sidebar: App.svelte lays
  // out the same ones): the place's name, its log (Outline), and in the pane you write in, the entry
  // box (Composer), with the / filter and what opens over the log (the finder for m, F, # and the
  // rest; help) as in the sidebar. The mode line (in ui.bare, just the mode, messages, keys and
  // sync) shows only while the pane has the keyboard, or has something to say. No header: its
  // chips go places a pane can't. With several threads by the pane's name, which is it (Choose).
  import { onMount } from "svelte";
  import { setCopyStore } from "@context/dev-review";
  import { onKeydown } from "$lib/bindings";
  import { copyStore } from "$lib/copy";
  import { connect } from "$lib/signals";
  import { ui } from "$lib/ui.svelte";
  import Composer from "$lib/Composer.svelte";
  import FilterBar from "$lib/FilterBar.svelte";
  import ModeLine from "$lib/ModeLine.svelte";
  import Outline from "$lib/Outline.svelte";
  import Overlays from "$lib/Overlays.svelte";
  import { afterKeys, crossed, takeKeyboard } from "./cross";
  import { place } from "./place.svelte";
  import Choose from "./Choose.svelte";
  import { chooseKey } from "./choose.svelte";

  const { name, writes }: { name: string; writes: boolean } = $props();

  setCopyStore(copyStore);
  onMount(connect);
  takeKeyboard();

  /** The pane's keys, but for j and k off its ends (and gg, G after), which go on to its neighbours. */
  function onkeydown(e: KeyboardEvent): void {
    if (chooseKey(e) || crossed(e)) {
      e.preventDefault();
      return;
    }
    const pending = ui.pending;
    onKeydown(e);
    afterKeys(e, pending);
  }
</script>

<svelte:window {onkeydown} />

<div
  bind:this={ui.root}
  tabindex="-1"
  class="relative flex h-screen flex-col bg-sidebar text-xs/relaxed text-sidebar-foreground outline-none select-none"
>
  <div class="shrink-0 px-2 pt-1.5 pb-1 text-sm font-semibold">{name}</div>
  {#if place.choices.length}
    <Choose />
  {:else if place.missing}
    <div class="min-h-0 flex-1 border-t border-border px-2 py-2 text-muted-foreground">Nothing in it yet</div>
  {:else}
    <FilterBar />
    <Outline />
  {/if}
  {#if writes}<Composer />{/if}
  {#if ui.windowFocused || ui.message !== null || ui.overlay?.kind === "command"}<ModeLine />{/if}
  <Overlays />
</div>
