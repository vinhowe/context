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
  // Panes beside the one you're in (panes.svelte.ts) while the sidebar has the keyboard: the window
  // grows over the screen to hold them.
  const shown = $derived(ui.windowFocused && panes.list.length > 1);
  const left = $derived(shown ? panes.list.slice(0, panes.at) : []);
  const right = $derived(shown ? panes.list.slice(panes.at + 1) : []);
  $effect(() => {
    window.sidebar.setColumns(shown ? panes.list.length : 1);
  });
  // What ⌥Tab walks: each thread that comes on screen (viewed.svelte.ts).
  $effect.pre(() => {
    if (view.id) sawThread(view.id);
  });
</script>

<svelte:window onkeydown={onKeydown} />

<div class="flex h-screen">
  {#each left as p, i (i)}
    <PanePreview target={p.target} onenter={() => void movePane(i)} />
  {/each}
  <div
    bind:this={ui.root}
    tabindex="-1"
    style:padding-top={ui.inset ? `${String(ui.inset)}px` : undefined}
    class="relative flex h-screen min-w-0 flex-1 flex-col bg-sidebar text-xs/relaxed text-sidebar-foreground outline-none select-none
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
  {#each right as p, i (i)}
    <PanePreview target={p.target} onenter={() => void movePane(panes.at + 1 + i)} />
  {/each}
</div>
