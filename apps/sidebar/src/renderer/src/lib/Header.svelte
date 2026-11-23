<script lang="ts">
  // Where you are: in a thread, the threads it's in first (as an outliner's path; `_` goes up),
  // then its name, small, if it has one (a day's, week's or month's is its period's, not to be
  // edited, so drawn quiet: docs/outliner.md), and how today sees it; its text, below, is what
  // it's about (ThreadNotes.svelte). Or at Today, the day's thread, or its name until it's made
  // (docs/day-threads.md), or the pins, threads or log view. Then focus tracking, the thread
  // you're still in while looking elsewhere, and the ⌥Tab stack behind you. Names wrap.
  import { titleOf } from "$shared/model";
  import { timeTracking } from "$shared/timetracking";
  import { pinCount } from "./pinview";
  import { bufferName } from "$shared/buffers";
  import { dayTitle } from "./plantext";
  import { hasKeys, panes, thisPane } from "./panes.svelte";
  import { tally } from "./tally";
  import { switchTo, toggleTracking } from "./view.svelte";
  import Keys from "./Keys.svelte";
  import PinnedStrip from "./PinnedStrip.svelte";
  import SectionChips from "./SectionChips.svelte";
  import Timer from "@lucide/svelte/icons/timer";
  import TimerOff from "@lucide/svelte/icons/timer-off";
  import CircleDashed from "@lucide/svelte/icons/circle-dashed";
  import CircleDot from "@lucide/svelte/icons/circle-dot";
  import { planningOf, toggleOpen } from "./openkeys";
  import { store } from "./store.svelte";
  import { track } from "./track";
  import EyeOff from "@lucide/svelte/icons/eye-off";
  import ArrowUpDown from "@lucide/svelte/icons/arrow-up-down";

  const pane = thisPane();
  const { view, outline } = pane;
  /** Several panes: what's the same in each (focus tracking, the ⌥Tab stack) isn't said in each,
   *  and a pane without the keyboard has its name dimmed. */
  const many = $derived(panes.list.length > 1);
  const here = $derived(hasKeys(pane));

  const threadCount = $derived(view.topThreads.length);
  /** The thread on screen: for planning or kept out (read again at each change to the log). */
  const planning = $derived.by(() => {
    track(store.rev);
    // (A day's, week's or month's thread isn't something to plan.)
    const c = view.current;
    return c && !store.model.buffers.has(c.id) ? planningOf(c) : undefined;
  });
  /** Its name: one said, a period's (quiet), or none (its text says what it is). */
  const name = $derived.by(() => {
    track(store.rev);
    const c = view.current;
    return c?.title ? { text: c.title, derived: store.model.buffers.has(c.id) } : null;
  });
  /** The thread on screen is in your order (threadorder.ts), not as written. */
  const ordered = $derived.by(() => {
    track(store.rev);
    return !!view.current && !!store.model.orders.of(view.current.id);
  });
</script>

<header class="shrink-0 px-2 pt-1.5 pb-1">
  {#if view.parents.length}
    <div class="mb-0.5 flex min-w-0 flex-wrap items-center gap-1 text-[0.625rem] text-muted-foreground">
      <span class="shrink-0 text-muted-foreground/70">in</span>
      {#each view.parents as p (p.id)}
        <button
          class="min-w-0 truncate rounded-sm bg-muted/60 px-1 hover:bg-muted hover:text-foreground"
          use:tally={"click.parent"}
          onclick={() => switchTo(p.id)}>{p.title}</button
        >
      {/each}
      <Keys keys="_" class="h-3.5 shrink-0" />
    </div>
  {/if}
  <div class="flex items-start gap-1.5">
    {#if view.head}
      <h1
        class="line-clamp-2 min-w-0 flex-1 text-xs font-semibold break-words {(many && !here) || name?.derived
          ? 'text-muted-foreground'
          : 'text-foreground'}"
      >
        {name?.text ?? ""}
      </h1>
      {#if view.head.state === "resolved"}
        <span class="mt-0.5 text-[0.625rem] text-muted-foreground"
          >{view.head.outcome === "done" ? "finished" : "let go"}</span
        >
      {/if}
      {#if planning}
        {@const out = planning === "out"}
        <button
          class="mt-0.5 flex shrink-0 items-center gap-0.5 rounded-sm px-1 text-[0.625rem] whitespace-nowrap {out
            ? 'bg-muted text-muted-foreground hover:text-foreground'
            : 'bg-sky-500/10 text-sky-700 hover:bg-sky-500/20 dark:bg-sky-500/20 dark:text-sky-300'}"
          title={out ? "Kept out of planning: + puts it back" : "Can be suggested for planning: + keeps it out"}
          onclick={() => void toggleOpen()}
          >{#if out}<CircleDashed class="size-3" />not for planning{:else}<CircleDot class="size-3" />for planning{/if}</button
        >
      {/if}
      {#if view.secret}
        <span
          class="mt-0.5 flex shrink-0 items-center gap-0.5 rounded-sm bg-muted px-1 text-[0.625rem] text-muted-foreground"
          title="Out of sight from everywhere else, and no window history kept while you're here (:private to change)"
          ><EyeOff class="size-3" />private</span
        >
      {/if}
      {#if ordered}
        <span
          class="mt-0.5 flex shrink-0 items-center gap-0.5 rounded-sm bg-muted px-1 text-[0.625rem] whitespace-nowrap text-muted-foreground"
          title="In your order (J K move an entry), not as written: :bytime puts it back"
          ><ArrowUpDown class="size-3" />your order</span
        >
      {/if}
      {#if view.chip}
        <span
          class="mt-0.5 flex shrink-0 items-center gap-0.5 rounded-sm bg-muted px-1 text-[0.625rem] whitespace-nowrap tabular-nums {view
            .chip.warn
            ? 'text-amber-600 dark:text-amber-400'
            : 'text-muted-foreground'}">{view.chip.text}</span
        >
      {/if}
      <span class="mt-0.5 rounded-sm bg-muted px-1 text-[0.625rem] tabular-nums text-muted-foreground" title="entries"
        >{outline.topCount}</span
      >
    {:else if view.pins}
      <h1 class="flex-1 text-sm font-semibold text-muted-foreground">Pins</h1>
      <span class="mt-0.5 text-[0.625rem] text-muted-foreground/70">{pinCount(view.pinGroups)}</span>
    {:else if view.threadsView}
      <h1 class="flex-1 text-sm font-semibold text-muted-foreground">Threads</h1>
      <span class="mt-0.5 text-[0.625rem] text-muted-foreground/70"
        >{threadCount} thread{threadCount === 1 ? "" : "s"}{view.unfiledCount
          ? `, ${view.unfiledCount} in no thread`
          : ""}</span
      >
    {:else if view.over === "log"}
      <h1 class="flex-1 text-sm font-semibold text-muted-foreground">Log</h1>
      <span class="mt-0.5 text-[0.625rem] text-muted-foreground/70">{dayTitle(view.date, view.today)}</span>
    {:else}
      <!-- (The day's, week's or month's thread, not made yet: its name, and the first thing written makes it.) -->
      <h1
        class="line-clamp-2 min-w-0 flex-1 text-sm font-semibold break-words {many && !here
          ? 'text-muted-foreground'
          : 'text-foreground'}"
      >
        {bufferName(view.span, view.date)}
      </h1>
    {/if}
    {#if !many && timeTracking()}<button
        class="mt-px shrink-0 rounded-sm p-0.5 {view.tracking
          ? 'bg-emerald-500/10 text-emerald-600 dark:bg-emerald-500/20 dark:text-emerald-400'
          : 'text-muted-foreground hover:bg-muted'}"
        title={view.tracking
          ? "Focus tracking on (T to turn off)"
          : "Focus tracking off (T to turn on, t to record by hand)"}
        use:tally={"focus.tracking"}
        onclick={() => void toggleTracking()}
        >{#if view.tracking}<Timer class="size-3.5" />{:else}<TimerOff class="size-3.5" />{/if}</button
      >{/if}
  </div>
  {#if view.over}<SectionChips />{/if}
  {#if timeTracking() && !many && !view.tracking && view.focused && view.focused.id !== view.current?.id}
    {@const focused = view.focused}
    <div class="mt-0.5 flex min-w-0 items-center gap-1 text-[0.625rem] text-muted-foreground">
      <span class="shrink-0 text-muted-foreground/70">still in</span>
      <button
        class="min-w-0 truncate rounded-sm bg-muted/60 px-1 hover:bg-muted hover:text-foreground"
        use:tally={"click.still-in"}
        onclick={() => switchTo(focused.id)}>{titleOf(focused)}</button
      >
      <span class="flex shrink-0 items-center gap-1 text-muted-foreground/70"
        ><Keys keys="t" class="h-3.5" />here instead</span
      >
    </div>
  {/if}
  {#if !many && view.behind.length}
    <div
      class="mt-1 flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground"
      title="Option-Tab: hold Option and tap Tab to walk this stack. Control-6: back to the previous thread. Space: find."
    >
      <Keys keys="⌥⇥" />
      {#each view.behind as t, i (t.id)}
        <button
          class="max-w-full truncate rounded-sm px-1 hover:bg-muted hover:text-foreground {i === 0
            ? 'bg-muted text-foreground/80'
            : 'bg-muted/50'}"
          use:tally={"click.stack"}
          onclick={() => switchTo(t.id)}>{t.title}</button
        >
      {/each}
    </div>
  {/if}
</header>

<PinnedStrip />
