<script lang="ts">
  // The sidebar: where you are, the log as an outline, the entry box and the mode line, with the
  // finder, the ⌥Tab switcher and help over the log. State lives in lib/*.svelte.ts; this lays it
  // out and connects the window to main.
  import { onMount } from "svelte";
  import { onKeydown } from "$lib/bindings";
  import { connect } from "$lib/signals";
  import { ui } from "$lib/ui.svelte";
  import { followFocus, view } from "$lib/view.svelte";
  import { sawThread } from "$lib/viewed.svelte";
  import { showTasks } from "$lib/taskstrip.svelte";
  import { labelTasks } from "$lib/tasklabels.svelte";
  import { timeTracking } from "$shared/timetracking";
  import Composer from "$lib/Composer.svelte";
  import ModeLine from "$lib/ModeLine.svelte";
  import Overlays from "$lib/Overlays.svelte";
  import Pane from "$lib/Pane.svelte";
  import { panes } from "$lib/panes.svelte";

  followFocus();
  onMount(connect);
  // The tasks, at the bottom of the screen (taskstrip.svelte.ts).
  // (Tasks, only with time tracking on: timetracking.ts.)
  if (timeTracking()) {
    showTasks();
    labelTasks();
  }
  // A private thread in any pane: nothing of the screen is kept (main/holds.ts), and the page says
  // so, so the tools that look at it (scripts/cdp.ts) refuse to.
  const secret = $derived(panes.list.some((p) => p.view.secret));
  $effect(() => {
    window.sidebar.inPrivate(secret);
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
    window.sidebar.setColumns(wide ? panes.list.length : 1);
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
  class="relative flex h-screen min-w-0 flex-col bg-sidebar text-xs/relaxed text-sidebar-foreground outline-none select-none
  {ui.status?.side === 'left' ? 'border-r' : 'border-l'} border-sidebar-border"
>
  <!-- The panes (panes.svelte.ts), the one with the keyboard among them: stacked in the strip, or
       wide (gl), side by side, each the strip's width, the window grown over the screen. -->
  <div
    class="flex min-h-0 flex-1 {wide ? 'flex-row' : 'flex-col'} {ui.status?.side === 'left'
      ? 'justify-start'
      : 'justify-end'}"
  >
    {#each panes.list as pane, i (pane)}
      <Pane {pane} last={i === panes.list.length - 1} width={wide ? strip : undefined} />
    {/each}
  </div>
  <Composer />
  <ModeLine />

  <!-- overlays sit over the log -->
  <Overlays />
  <!-- Has the keyboard: a frame round the whole window, so typing here is never a surprise. -->
  {#if ui.windowFocused && !ui.bare}
    <div aria-hidden="true" class="pointer-events-none absolute inset-0 z-50 ring-2 ring-primary ring-inset"></div>
  {/if}
</div>
