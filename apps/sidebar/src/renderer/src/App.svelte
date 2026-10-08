<script lang="ts">
  // The sidebar: where you are, the log as an outline, the entry box and the mode line, with the
  // finder, the ⌥Tab switcher and help over the log. State lives in lib/*.svelte.ts; this lays it
  // out and connects the window to main.
  import { onMount } from "svelte";
  import { onKeydown } from "$lib/bindings";
  import { cancelFinder, cyclePicker, pickerFor } from "$lib/pickers";
  import { connect } from "$lib/signals";
  import { store } from "$lib/store.svelte";
  import { track } from "$lib/track";
  import { ui } from "$lib/ui.svelte";
  import { followFocus, view } from "$lib/view.svelte";
  import { sawThread } from "$lib/viewed.svelte";
  import { shownTask } from "$lib/pedals";
  import Composer from "$lib/Composer.svelte";
  import Header from "$lib/Header.svelte";
  import Help from "$lib/Help.svelte";
  import ModeLine from "$lib/ModeLine.svelte";
  import Outline from "$lib/Outline.svelte";
  import Switcher from "$lib/Switcher.svelte";

  followFocus();
  onMount(connect);
  // The current task, around the screen (pedals.ts), each time it changes.
  let taskSaid = "null"; // main starts with none shown
  $effect(() => {
    track(store.rev);
    const shown = shownTask(store.model);
    const said = JSON.stringify(shown);
    if (said !== taskSaid) window.sidebar.showTask(shown);
    taskSaid = said;
  });
  // What ⌥Tab walks: each thread that comes on screen (viewed.svelte.ts).
  $effect.pre(() => {
    if (view.id) sawThread(view.id);
  });

  const picker = $derived.by(() => {
    track(store.rev);
    const o = ui.overlay;
    if (o?.kind === "cycle") return cyclePicker();
    return o?.kind === "switcher" ? pickerFor(o) : null;
  });
  const cycleIndex = $derived(ui.overlay?.kind === "cycle" ? ui.overlay.index : undefined);
</script>

<svelte:window onkeydown={onKeydown} />

<div
  bind:this={ui.root}
  tabindex="-1"
  style:padding-top={ui.inset ? `${String(ui.inset)}px` : undefined}
  class="relative flex h-screen flex-col bg-sidebar text-xs/relaxed text-sidebar-foreground outline-none select-none
    {ui.status?.side === 'left' ? 'border-r' : 'border-l'} border-sidebar-border"
>
  <Header />
  <Outline />
  <Composer />
  <ModeLine />

  <!-- overlays sit over the log -->
  {#if picker}
    <div class="absolute inset-x-1.5 top-9 bottom-7 z-10 flex flex-col">
      <Switcher
        {picker}
        cycle={cycleIndex}
        currentId={view.current?.id}
        now={ui.now}
        tags={view.dayTags}
        onclose={cancelFinder}
      />
    </div>
  {:else if ui.overlay?.kind === "help"}
    <div class="absolute inset-x-1.5 top-9 bottom-7 z-10">
      <Help />
    </div>
  {/if}
</div>
