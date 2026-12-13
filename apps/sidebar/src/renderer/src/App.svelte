<script lang="ts">
  import { sidebar } from "$lib/ipc";
  // The sidebar: where you are, the log as an outline, the entry box and the mode line, with the
  // finder, the ⌥Tab switcher and help over the log. State lives in lib/*.svelte.ts; this lays it
  // out and connects the window to main.
  import { onMount } from "svelte";
  import { DevOverlay, setCopyStore } from "@context/dev-review";
  import { onKeydown } from "$lib/bindings";
  import { copyStore } from "$lib/copy";
  import { createSidebarReviewTransport } from "$lib/review";
  import { connect } from "$lib/signals";
  import { ui } from "$lib/ui.svelte";
  import { view } from "$lib/view.svelte";
  import { sawThread } from "$lib/viewed.svelte";
  import Composer from "$lib/Composer.svelte";
  import ModeLine from "$lib/ModeLine.svelte";
  import Overlays from "$lib/Overlays.svelte";
  import Pane from "$lib/Pane.svelte";
  import StatsDashboard from "$lib/StatsDashboard.svelte";
  import { panes } from "$lib/panes.svelte";

  const reviewTransport = createSidebarReviewTransport();
  setCopyStore(copyStore);
  onMount(connect);
  // A private thread or active inline peek in any pane: the window is out of screenshots (main/ipc.ts),
  // and the page says so, so the tools that look at it (scripts/cdp.ts) refuse to.
  const secret = $derived(panes.list.some((p) => p.view.secret || p.outline.hasActivePeek));
  $effect(() => {
    sidebar.inPrivate(secret);
    if (secret) document.documentElement.dataset.private = "";
    else delete document.documentElement.dataset.private;
  });
  // Wide (gl): the window grows over the screen to hold the panes side by side, each the strip's
  // width (main/wm.ts widened); the strip's width is the window's while it isn't wide.
  let width = $state(window.innerWidth);
  let strip = $state(window.innerWidth);
  const wide = $derived(panes.wide && panes.list.length > 1);
  $effect(() => {
    if (!wide) strip = width;
  });
  $effect(() => {
    sidebar.setColumns(wide ? panes.list.length : 1);
  });
  // What ⌥Tab walks: each thread that comes on screen (viewed.svelte.ts).
  $effect.pre(() => {
    if (view.id) sawThread(view.id);
  });
</script>

<svelte:window onkeydown={onKeydown} bind:innerWidth={width} />

<div
  bind:this={ui.root}
  tabindex="-1"
  style:padding-top={ui.inset ? `${String(ui.inset)}px` : undefined}
  class="relative flex h-screen min-w-0 flex-col bg-background text-[13px]/[1.45] text-foreground outline-none select-none"
>
  <!-- The panes (panes.svelte.ts), the one with the keyboard among them: stacked in the strip, or
       wide (gl), side by side, each the strip's width, the window grown over the screen. -->
  <div class="relative flex min-h-0 flex-1 flex-col">
    <div
      class="flex min-h-0 flex-1 {wide ? 'flex-row' : 'flex-col'} {ui.status?.side === 'left'
        ? 'justify-start'
        : 'justify-end'}"
    >
      {#each panes.list as pane, i (pane)}
        <Pane {pane} last={i === panes.list.length - 1} width={wide ? strip : undefined} />
      {/each}
    </div>
    <div
      aria-hidden="true"
      class="fade-bottom-canvas pointer-events-none absolute inset-x-0 bottom-0 z-10 {ui.composerFocused
        ? 'h-40'
        : 'h-24'}"
    ></div>
    <div class="pointer-events-none absolute inset-x-2 bottom-2 z-20 flex flex-col gap-1.5">
      <ModeLine part="toast" />
      <Composer />
      <ModeLine part="rail" />
    </div>

    <!-- overlays sit over the log -->
    <Overlays />
  </div>

  <StatsDashboard />
  <DevOverlay app="sidebar" transport={reviewTransport} anchor="bottom-right" offset={{ x: 10, y: 72 }} />
  <!-- Has the keyboard: a frame round the whole window, so typing here is never a surprise. -->
  {#if ui.windowFocused}
    <div
      aria-hidden="true"
      class="pointer-events-none absolute inset-0 z-50 rounded-window ring-2 ring-primary ring-inset"
    ></div>
  {/if}
</div>
