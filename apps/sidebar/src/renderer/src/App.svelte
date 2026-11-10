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
  import Composer from "$lib/Composer.svelte";
  import FilterBar from "$lib/FilterBar.svelte";
  import Header from "$lib/Header.svelte";
  import ModeLine from "$lib/ModeLine.svelte";
  import Outline from "$lib/Outline.svelte";
  import ThreadNotes from "$lib/ThreadNotes.svelte";
  import Overlays from "$lib/Overlays.svelte";
  import PanePreview from "$lib/PanePreview.svelte";
  import { movePane, panes } from "$lib/panes.svelte";
  import { drawn, fits } from "$lib/panecolumns";

  followFocus();
  onMount(connect);
  // The tasks, at the bottom of the screen (taskstrip.svelte.ts).
  showTasks();
  labelTasks();
  // In a private thread, nothing of the screen is kept (main/holds.ts), and the page says so, so
  // the tools that look at it (scripts/cdp.ts) refuse to.
  $effect(() => {
    window.sidebar.inPrivate(view.secret);
    if (view.secret) document.documentElement.dataset.private = "";
    else delete document.documentElement.dataset.private;
  });
  // Panes beside the one you're in (panes.svelte.ts): the window grows over the screen to hold them,
  // each the strip's width, drawn as they come into view (panecolumns.ts).
  let width = $state(window.innerWidth);
  let strip = $state(window.innerWidth);
  const many = $derived(panes.list.length > 1);
  $effect(() => {
    if (!many) strip = width;
  });
  $effect(() => {
    window.sidebar.setColumns(many ? panes.list.length : 1);
  });
  const range = $derived(
    many ? drawn(panes.list.length, panes.at, fits(width, strip), ui.status?.side ?? "right") : null,
  );
  // The panes drawn before the one you're in, and after it, each with its place.
  const left = $derived(range ? panes.list.slice(range[0], panes.at).map((p, i) => ({ p, i: range[0] + i })) : []);
  const right = $derived(
    range ? panes.list.slice(panes.at + 1, range[1] + 1).map((p, i) => ({ p, i: panes.at + 1 + i })) : [],
  );
  // What ⌥Tab walks: each thread that comes on screen (viewed.svelte.ts).
  $effect.pre(() => {
    if (view.id) sawThread(view.id);
  });
</script>

<svelte:window onkeydown={onKeydown} bind:innerWidth={width} />

<div class="flex h-screen overflow-hidden {ui.status?.side === 'left' ? 'justify-start' : 'justify-end'}">
  {#each left as { p, i } (i)}
    <PanePreview target={p.target} width={strip} onenter={() => void movePane(i)} />
  {/each}
  <div
    bind:this={ui.root}
    tabindex="-1"
    style:padding-top={ui.inset ? `${String(ui.inset)}px` : undefined}
    style:width={many ? `${String(strip)}px` : undefined}
    class="relative flex h-screen min-w-0 shrink-0 {many
      ? ''
      : 'flex-1'} flex-col bg-sidebar text-xs/relaxed text-sidebar-foreground outline-none select-none
    {ui.status?.side === 'left' ? 'border-r' : 'border-l'} border-sidebar-border"
  >
    <Header />
    <ThreadNotes />
    <FilterBar />
    <Outline />
    <Composer />
    <ModeLine />

    <!-- overlays sit over the log -->
    <Overlays />
    <!-- Has the keyboard: a frame round the whole window, so typing here is never a surprise. -->
    {#if ui.windowFocused && !ui.bare}
      <div aria-hidden="true" class="pointer-events-none absolute inset-0 z-50 ring-2 ring-primary ring-inset"></div>
    {/if}
  </div>
  {#each right as { p, i } (i)}
    <PanePreview target={p.target} width={strip} onenter={() => void movePane(i)} />
  {/each}
</div>
